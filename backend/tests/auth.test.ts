import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import bcrypt from "bcryptjs";
import { makeApp, loginAdmin, auth, login } from "./helpers.js";

let app: FastifyInstance;

beforeAll(async () => {
  app = await makeApp();
});
afterAll(async () => { await app.close(); });

describe("authentication", () => {
  it("rejects unknown email with generic credentials error", async () => {
    const res = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "nobody@test.local", password: "whatever" } });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("INVALID_CREDENTIALS");
  });

  it("rejects wrong password", async () => {
    const res = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "admin@test.local", password: "WrongPass1" } });
    expect(res.statusCode).toBe(401);
  });

  it("logs in the seeded admin and returns a token + user", async () => {
    const result = await loginAdmin(app);
    expect(result.accessToken).toBeTruthy();
    expect(result.user.email).toBe("admin@test.local");
    expect(result.user.roles.some((r) => r.code === "SUPER_ADMIN")).toBe(true);
  });

  it("returns 401 without token on protected routes", async () => {
    const res = await app.inject({ method: "GET", url: "/api/users" });
    expect(res.statusCode).toBe(401);
  });

  it("me returns the authenticated profile with permissions", async () => {
    const result = await loginAdmin(app);
    const res = await app.inject({ method: "GET", url: "/api/auth/me", headers: auth(result.accessToken) });
    expect(res.statusCode).toBe(200);
    const me = res.json();
    expect(me.permissions).toContain("users.create");
    expect(me.permissions).toContain("settings.manage");
  });

  it("lockout triggers after maxFailedLogins", async () => {
    // dedicated user so we don't lock the shared admin
    const admin = await loginAdmin(app);
    const email = `locktest-${Date.now()}@test.local`;
    const temp = "TempPass1A" + Math.random().toString(36).slice(2, 8);
    // NOTE: use the ADMIN role (not SUPER_ADMIN) so this locked account
    // cannot legitimize demoting the last active Super Administrator
    // (see users.test.ts "prevents demoting/deleting the last SUPER_ADMIN").
    await app.prisma.user.create({
      data: {
        tenantId: (await app.prisma.tenant.findFirstOrThrow({ where: { isDefault: true } })).id,
        email,
        fullName: "Lock Test",
        passwordHash: await bcrypt.hash(temp, 10),
        roles: { create: [{ roleId: (await app.prisma.role.findFirst({ where: { code: "ADMIN" } }))!.id }] },
      },
    });
    for (let i = 0; i < 5; i++) {
      await app.inject({ method: "POST", url: "/api/auth/login", payload: { email, password: "BadPass1A" } });
    }
    const locked = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email, password: temp } });
    expect(locked.statusCode).toBe(423);
    expect(locked.json().error.code).toBe("ACCOUNT_LOCKED");
  });

  it("refresh rotates the cookie and issues a new access token", async () => {
    const result = await loginAdmin(app);
    expect(result.refreshCookie).toBeTruthy();
    const res1 = await app.inject({ method: "POST", url: "/api/auth/refresh", headers: { cookie: result.refreshCookie! } });
    expect(res1.statusCode).toBe(200);
    const raw1 = res1.headers["set-cookie"] as string | string[];
    const newCookie = (Array.isArray(raw1) ? raw1 : [raw1]).find((c) => c.trim().startsWith("oos_refresh="))!.split(";")[0];
    // old cookie is revoked by rotation
    const res2 = await app.inject({ method: "POST", url: "/api/auth/refresh", headers: { cookie: result.refreshCookie! } });
    expect(res2.statusCode).toBe(401);
    // new cookie works
    const res3 = await app.inject({ method: "POST", url: "/api/auth/refresh", headers: { cookie: newCookie! } });
    expect(res3.statusCode).toBe(200);
  });

  it("logout revokes the session", async () => {
    const result = await loginAdmin(app);
    const out = await app.inject({ method: "POST", url: "/api/auth/logout", headers: { cookie: result.refreshCookie! } });
    expect(out.statusCode).toBe(200);
    const again = await app.inject({ method: "POST", url: "/api/auth/refresh", headers: { cookie: result.refreshCookie! } });
    expect(again.statusCode).toBe(401);
  });

  it("change-password enforces policy and forces mustChangePassword=false", async () => {
    const admin = await loginAdmin(app);
    // create dedicated user with known password
    const email = `pwd-${Date.now()}@test.local`;
    const create = await app.inject({
      method: "POST",
      url: "/api/users",
      headers: auth(admin.accessToken),
      payload: { fullName: "Pwd Test", email, roleCodes: ["ADMIN"] },
    });
    expect(create.statusCode).toBe(201);
    const tempPassword = create.json().tempPassword as string;
    expect(tempPassword).toBeTruthy();

    const user = await login(app, email, tempPassword);
    expect(user.user.mustChangePassword).toBe(true);

    const me = await app.inject({ method: "GET", url: "/api/auth/me", headers: auth(user.accessToken) });
    expect(me.json().mustChangePassword).toBe(true);

    // weak password rejected
    const weak = await app.inject({
      method: "POST",
      url: "/api/auth/change-password",
      headers: auth(user.accessToken),
      payload: { currentPassword: tempPassword, newPassword: "short" },
    });
    expect(weak.statusCode).toBe(400);
    expect(weak.json().error.code).toBe("VALIDATION_ERROR");

    // wrong current password rejected
    const wrong = await app.inject({
      method: "POST",
      url: "/api/auth/change-password",
      headers: auth(user.accessToken),
      payload: { currentPassword: "Nope123A", newPassword: "NewStrong1A" },
    });
    expect(wrong.statusCode).toBe(400);

    // valid change accepted
    const ok = await app.inject({
      method: "POST",
      url: "/api/auth/change-password",
      headers: auth(user.accessToken),
      payload: { currentPassword: tempPassword, newPassword: "NewStrong1A" },
    });
    expect(ok.statusCode).toBe(200);

    const relogin = await login(app, email, "NewStrong1A");
    expect(relogin.user.mustChangePassword).toBe(false);
  });
});
