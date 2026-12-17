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

describe("RBAC (permission-based authorization)", () => {
  it("forbids ADMIN (no settings.manage) from updating settings", async () => {
    const u = await createUserWithRoles(app, admin.accessToken, { fullName: "Admin Role", email: `rbac-adm-${Date.now()}@test.local`, roleCodes: ["ADMIN"] });
    const adm = await login(app, u.email, u.tempPassword!);
    const res = await app.inject({
      method: "PUT",
      url: "/api/settings/company",
      headers: auth(adm.accessToken),
      payload: { companyName: "Hacked" },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("FORBIDDEN");
  });

  it("allows ADMIN to read settings but not manage", async () => {
    const u = await createUserWithRoles(app, admin.accessToken, { fullName: "Admin Role2", email: `rbac-adm2-${Date.now()}@test.local`, roleCodes: ["ADMIN"] });
    const adm = await login(app, u.email, u.tempPassword!);
    const res = await app.inject({ method: "GET", url: "/api/settings", headers: auth(adm.accessToken) });
    expect(res.statusCode).toBe(200);
    expect(res.json().company).toBeTruthy();
  });

  it("forbids a user with no roles from protected routes", async () => {
    // create user with minimal custom role without users.read
    const role = await app.inject({
      method: "POST",
      url: "/api/roles",
      headers: auth(admin.accessToken),
      payload: { code: `NOROLE_${Date.now()}`, name: "No access", permissionCodes: ["dashboard.view"] },
    });
    expect(role.statusCode).toBe(201);
    const u = await createUserWithRoles(app, admin.accessToken, {
      fullName: "No Access",
      email: `rbac-none-${Date.now()}@test.local`,
      roleCodes: [role.json().code],
    });
    const usr = await login(app, u.email, u.tempPassword!);
    const res = await app.inject({ method: "GET", url: "/api/users", headers: auth(usr.accessToken) });
    expect(res.statusCode).toBe(403);
  });

  it("SUPER_ADMIN can manage settings", async () => {
    const res = await app.inject({
      method: "PUT",
      url: "/api/settings/branding",
      headers: auth(admin.accessToken),
      payload: { primaryColor: "#0f766e" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().primaryColor).toBe("#0f766e");
  });
});
