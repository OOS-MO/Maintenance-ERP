import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeApp, loginAdmin, auth, createUserWithRoles } from "./helpers.js";

let app: FastifyInstance;
let admin: Awaited<ReturnType<typeof loginAdmin>>;

beforeAll(async () => {
  app = await makeApp();
  admin = await loginAdmin(app);
});
afterAll(async () => { await app.close(); });

describe("audit trail", () => {
  it("records user creations with actor attribution", async () => {
    const u = await createUserWithRoles(app, admin.accessToken, { fullName: "Audited User", email: `aud-${Date.now()}@test.local`, roleCodes: ["ADMIN"] });
    const row = await app.prisma.auditLog.findFirstOrThrow({
      where: { entityType: "User", entityId: u.id, action: "USER_CREATED" },
      orderBy: { createdAt: "desc" },
    });
    expect(row.userId).toBe(admin.user.id);
    expect(row.ip).toBeTruthy();
    expect((row.after as Record<string, unknown>).email).toBe(u.email);
  });

  it("records successful and failed logins", async () => {
    await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "ghost@test.local", password: "nope" } });
    const fail = await app.prisma.auditLog.findFirst({ where: { action: "LOGIN_FAILED" }, orderBy: { createdAt: "desc" } });
    expect(fail).toBeTruthy();
    expect((fail!.after as Record<string, unknown>).reason).toBe("unknown_user");

    await makeApp(); // no-op to keep module graph warm
    const success = await app.prisma.auditLog.findFirst({ where: { action: "LOGIN_SUCCESS" }, orderBy: { createdAt: "desc" } });
    expect(success).toBeTruthy();
  });

  it("list endpoint supports module + action filters and pagination", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/audit?module=users&action=USER_CREATED&page=1&limit=5",
      headers: auth(admin.accessToken),
    });
    expect(res.statusCode).toBe(200);
    const page = res.json();
    expect(page.total).toBeGreaterThan(0);
    for (const item of page.items) {
      expect(item.module).toBe("users");
      expect(item.action).toBe("USER_CREATED");
    }
  });

  it("list endpoint is protected by audit.read permission", async () => {
    const noAuditRole = await app.inject({
      method: "POST",
      url: "/api/roles",
      headers: auth(admin.accessToken),
      payload: { code: `NOAUDIT_${Date.now()}`, name: "No audit", permissionCodes: ["dashboard.view"] },
    });
    const u = await createUserWithRoles(app, admin.accessToken, {
      fullName: "No Audit",
      email: `noaud-${Date.now()}@test.local`,
      roleCodes: [noAuditRole.json().code],
    });
    const { login } = await import("./helpers.js");
    const usr = await login(app, u.email, u.tempPassword!);
    const res = await app.inject({ method: "GET", url: "/api/audit", headers: auth(usr.accessToken) });
    expect(res.statusCode).toBe(403);
  });
});
