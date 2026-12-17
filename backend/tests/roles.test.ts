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

describe("roles & permissions management", () => {
  it("lists the permission catalog", async () => {
    const res = await app.inject({ method: "GET", url: "/api/roles/permissions", headers: auth(admin.accessToken) });
    expect(res.statusCode).toBe(200);
    const perms = res.json();
    expect(perms.length).toBeGreaterThan(10);
    expect(perms.some((p: { code: string }) => p.code === "users.create")).toBe(true);
  });

  it("creates a role with permissions", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/roles",
      headers: auth(admin.accessToken),
      payload: { code: `VIEWER_${Date.now()}`, name: "Viewer", permissionCodes: ["dashboard.view", "audit.read"] },
    });
    expect(res.statusCode).toBe(201);
    const list = await app.inject({ method: "GET", url: "/api/roles", headers: auth(admin.accessToken) });
    const created = list.json().items.find((r: { code: string }) => r.code === res.json().code);
    expect(created.permissions).toEqual(["audit.read", "dashboard.view"]);
  });

  it("rejects invalid role code format", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/roles",
      headers: auth(admin.accessToken),
      payload: { code: "bad code", name: "Bad", permissionCodes: [] },
    });
    expect(res.statusCode).toBe(400);
  });

  it("rejects duplicate role code", async () => {
    const code = `DUP_${Date.now()}`;
    await app.inject({ method: "POST", url: "/api/roles", headers: auth(admin.accessToken), payload: { code, name: "One", permissionCodes: [] } });
    const res = await app.inject({ method: "POST", url: "/api/roles", headers: auth(admin.accessToken), payload: { code, name: "Two", permissionCodes: [] } });
    expect(res.statusCode).toBe(409);
  });

  it("update role permissions takes effect immediately for its users", async () => {
    const code = `LIVE_${Date.now()}`;
    await app.inject({ method: "POST", url: "/api/roles", headers: auth(admin.accessToken), payload: { code, name: "Live", permissionCodes: ["dashboard.view"] } });
    const u = await createUserWithRoles(app, admin.accessToken, { fullName: "Live User", email: `live-${Date.now()}@test.local`, roleCodes: [code] });
    const usr = await login(app, u.email, u.tempPassword!);

    // no users.read yet
    const before = await app.inject({ method: "GET", url: "/api/users", headers: auth(usr.accessToken) });
    expect(before.statusCode).toBe(403);

    // grant users.read via role update
    const list = await app.inject({ method: "GET", url: "/api/roles", headers: auth(admin.accessToken) });
    const role = list.json().items.find((r: { code: string }) => r.code === code);
    const upd = await app.inject({
      method: "PATCH",
      url: `/api/roles/${role.id}`,
      headers: auth(admin.accessToken),
      payload: { permissionCodes: ["dashboard.view", "users.read"] },
    });
    expect(upd.statusCode).toBe(200);

    // new token resolution picks up the new permission (cache invalidated)
    const me = await app.inject({ method: "GET", url: "/api/auth/me", headers: auth(usr.accessToken) });
    expect(me.json().permissions).toContain("users.read");
    const after = await app.inject({ method: "GET", url: "/api/users", headers: auth(usr.accessToken) });
    expect(after.statusCode).toBe(200);
  });

  it("protects the SUPER_ADMIN system role", async () => {
    const list = await app.inject({ method: "GET", url: "/api/roles", headers: auth(admin.accessToken) });
    const superRole = list.json().items.find((r: { code: string }) => r.code === "SUPER_ADMIN");
    const upd = await app.inject({
      method: "PATCH",
      url: `/api/roles/${superRole.id}`,
      headers: auth(admin.accessToken),
      payload: { name: "Hacked" },
    });
    expect(upd.statusCode).toBe(403);
    expect(upd.json().error.code).toBe("SYSTEM_ROLE_PROTECTED");

    const del = await app.inject({ method: "DELETE", url: `/api/roles/${superRole.id}`, headers: auth(admin.accessToken) });
    expect(del.statusCode).toBe(403);
  });

  it("refuses to delete a role still assigned to users", async () => {
    const code = `INUSE_${Date.now()}`;
    await app.inject({ method: "POST", url: "/api/roles", headers: auth(admin.accessToken), payload: { code, name: "In use", permissionCodes: [] } });
    await createUserWithRoles(app, admin.accessToken, { fullName: "In Use", email: `inuse-${Date.now()}@test.local`, roleCodes: [code] });
    const list = await app.inject({ method: "GET", url: "/api/roles", headers: auth(admin.accessToken) });
    const role = list.json().items.find((r: { code: string }) => r.code === code);
    const res = await app.inject({ method: "DELETE", url: `/api/roles/${role.id}`, headers: auth(admin.accessToken) });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("ROLE_IN_USE");
  });
});
