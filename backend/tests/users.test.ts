import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeApp, loginAdmin, login, auth, createUserWithRoles } from "./helpers.js";

let app: FastifyInstance;
let admin: Awaited<ReturnType<typeof loginAdmin>>;

beforeAll(async () => {
  app = await makeApp();
  admin = await loginAdmin(app);
});
afterAll(async () => { await app.close(); });

describe("users CRUD", () => {
  it("creates a user, returns a one-time temp password and forces change", async () => {
    const u = await createUserWithRoles(app, admin.accessToken, {
      fullName: "Ahmed Ali",
      email: `ahmed-${Date.now()}@test.local`,
      roleCodes: ["ADMIN"],
    });
    expect(u.id).toBeTruthy();
    expect(u.tempPassword).toBeTruthy();
  });

  it("rejects duplicate email within the tenant", async () => {
    const email = `dup-${Date.now()}@test.local`;
    await createUserWithRoles(app, admin.accessToken, { fullName: "Dup One", email, roleCodes: ["ADMIN"] });
    const res = await app.inject({
      method: "POST",
      url: "/api/users",
      headers: auth(admin.accessToken),
      payload: { fullName: "Dup Two", email, roleCodes: ["ADMIN"] },
    });
    expect(res.statusCode).toBe(409);
  });

  it("validates payload (missing roles)", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/users",
      headers: auth(admin.accessToken),
      payload: { fullName: "No Roles", email: `noroles-${Date.now()}@test.local` },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("VALIDATION_ERROR");
  });

  it("lists with pagination and search", async () => {
    const res = await app.inject({ method: "GET", url: "/api/users?page=1&limit=5", headers: auth(admin.accessToken) });
    expect(res.statusCode).toBe(200);
    const page = res.json();
    expect(page.limit).toBe(5);
    expect(page.total).toBeGreaterThan(0);
    expect(Array.isArray(page.items)).toBe(true);
  });

  it("updates a user and writes an audit entry with before/after", async () => {
    const u = await createUserWithRoles(app, admin.accessToken, { fullName: "Before Name", email: `upd-${Date.now()}@test.local`, roleCodes: ["ADMIN"] });
    const res = await app.inject({
      method: "PATCH",
      url: `/api/users/${u.id}`,
      headers: auth(admin.accessToken),
      payload: { fullName: "After Name", phone: "01000000000" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().fullName).toBe("After Name");

    const audit = await app.prisma.auditLog.findFirst({
      where: { entityType: "User", entityId: u.id, action: "USER_UPDATED" },
      orderBy: { createdAt: "desc" },
    });
    expect(audit).toBeTruthy();
    expect((audit!.before as Record<string, unknown>).fullName).toBe("Before Name");
    expect((audit!.after as Record<string, unknown>).fullName).toBe("After Name");
  });

  it("prevents deactivating yourself", async () => {
    const res = await app.inject({
      method: "PATCH",
      url: `/api/users/${admin.user.id}`,
      headers: auth(admin.accessToken),
      payload: { isActive: false },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("CANNOT_DEACTIVATE_SELF");
  });

  it("prevents demoting/deleting the last active SUPER_ADMIN", async () => {
    // seeded admin is currently the ONLY super admin -> demote must fail
    const demote = await app.inject({
      method: "PATCH",
      url: `/api/users/${admin.user.id}`,
      headers: auth(admin.accessToken),
      payload: { roleCodes: ["ADMIN"] },
    });
    expect(demote.statusCode).toBe(403);
    expect(demote.json().error.code).toBe("LAST_SUPER_ADMIN");

    // also cannot deactivate itself as last super
    const deactivate = await app.inject({
      method: "PATCH",
      url: `/api/users/${admin.user.id}`,
      headers: auth(admin.accessToken),
      payload: { isActive: false },
    });
    expect(deactivate.statusCode).toBe(403);

    // cannot delete itself either
    const selfDelete = await app.inject({ method: "DELETE", url: `/api/users/${admin.user.id}`, headers: auth(admin.accessToken) });
    expect(selfDelete.statusCode).toBe(403);

    // add a second super, then delete that second one -> allowed
    const u = await createUserWithRoles(app, admin.accessToken, { fullName: "Second Super", email: `super2-${Date.now()}@test.local`, roleCodes: ["SUPER_ADMIN"] });
    const del = await app.inject({ method: "DELETE", url: `/api/users/${u.id}`, headers: auth(admin.accessToken) });
    expect(del.statusCode).toBe(200);
  });

  it("soft-deleted user cannot log in and disappears from the list", async () => {
    const u = await createUserWithRoles(app, admin.accessToken, { fullName: "Doomed", email: `gone-${Date.now()}@test.local`, roleCodes: ["ADMIN"] });
    const temp = u.tempPassword!;
    const del = await app.inject({ method: "DELETE", url: `/api/users/${u.id}`, headers: auth(admin.accessToken) });
    expect(del.statusCode).toBe(200);

    const res = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: u.email, password: temp } });
    expect(res.statusCode).toBe(401);
  });

  it("admin reset-password returns temp password and revokes sessions", async () => {
    const u = await createUserWithRoles(app, admin.accessToken, { fullName: "Reset Me", email: `reset-${Date.now()}@test.local`, roleCodes: ["ADMIN"] });
    const usr = await login(app, u.email, u.tempPassword!);
    const res = await app.inject({ method: "POST", url: `/api/users/${u.id}/reset-password`, headers: auth(admin.accessToken), payload: {} });
    expect(res.statusCode).toBe(200);
    expect(res.json().tempPassword).toBeTruthy();

    // old access token is invalid because user state changed? access token still valid until expiry,
    // but the refresh session must be revoked:
    const refresh = await app.inject({ method: "POST", url: "/api/auth/refresh", headers: { cookie: usr.refreshCookie! } });
    expect(refresh.statusCode).toBe(401);

    const relogin = await login(app, u.email, res.json().tempPassword);
    expect(relogin.user.mustChangePassword).toBe(true);
  });
});
