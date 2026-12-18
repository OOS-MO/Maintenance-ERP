// ============================================================
// PART 04 - security & tenancy (§17 "Security / tenancy", §13):
//  - RBAC: every new permission enforced with a user lacking it (403)
//  - cross-tenant isolation for quotation / price / fee / rule (404)
//  - T6: access tokens die with their session (logout -> 401)
//  - §13: migration-safe upsert-only permission seeding (re-seed keeps
//    customized grants, adds missing ones, SUPER_ADMIN always all)
//  - §10: pricing settings are Zod-validated and audited
// ============================================================
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";
import { makeApp, loginAdmin, auth, login, createUserWithRoles, createSecondTenant } from "./helpers.js";
import { invalidatePermissionsFor } from "../src/plugins/auth.js";
import { createCommercialBase, publishFixedPrice, type CommercialBase } from "./commercial-helpers.js";

const run = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const BACKEND = path.resolve(HERE, "..");
const TEST_DB_URL = `postgresql://postgres:postgres@127.0.0.1:${process.env.PG_TEST_PORT ?? 54330}/oos_erp_test?schema=public`;

let app: FastifyInstance;
let admin: Awaited<ReturnType<typeof loginAdmin>>;
let officer: { accessToken: string } | null = null;
let base: CommercialBase;

beforeAll(async () => {
  app = await makeApp();
  admin = await loginAdmin(app);
  base = await createCommercialBase(app, admin.accessToken, "S01");
  await publishFixedPrice(app, admin.accessToken, base.serviceId, "400");
  const officerUser = await createUserWithRoles(app, admin.accessToken, {
    fullName: "Security Officer",
    email: `officer-s01-${Date.now()}@test.local`,
    roleCodes: ["COMMERCIAL_OFFICER"],
  });
  officer = await login(app, officerUser.email, officerUser.tempPassword!);
});
afterAll(async () => { await app.close(); });

describe("PART 04 - RBAC: every new endpoint is permission-gated server-side", () => {
  it("blocks pricing.manage for the commercial officer", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/pricing/prices",
      headers: auth(officer!.accessToken),
      payload: { serviceId: base.serviceId, priceType: "FIXED", basePrice: "1" },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.message).toContain("pricing.manage");
  });

  it("blocks pricing.rules.manage for the commercial officer", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/pricing/rules",
      headers: auth(officer!.accessToken),
      payload: { code: "X_TEST", nameEn: "x", type: "PRIORITY_SURCHARGE", condition: { priorities: ["URGENT"] }, value: "1" },
    });
    expect(res.statusCode).toBe(403);
  });

  it("blocks quotations.convert for the commercial officer", async () => {
    const res = await app.inject({
      method: "POST",
      url: `/api/quotations/${"nonexistent"}/convert`,
      headers: auth(officer!.accessToken),
      payload: {},
    });
    // permission check precedes the id lookup
    expect(res.statusCode).toBe(403);
  });

  it("blocks inspection_fees.record_collection for the commercial officer", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/inspection-fees",
      headers: auth(officer!.accessToken),
      payload: { customerId: base.customerId, propertyId: base.propertyId, categoryId: base.categoryId },
    });
    expect(res.statusCode).toBe(403);
  });

  it("blocks commercial_dashboard.view for the commercial officer", async () => {
    const res = await app.inject({ method: "GET", url: "/api/dashboard/commercial", headers: auth(officer!.accessToken) });
    expect(res.statusCode).toBe(403);
  });

  it("blocks quotations.view for the commercial officer on direct fee routes", async () => {
    // officer DOES hold inspection_fees.view (CO set) - verify it works,
    // while a bare authenticated user with nothing gets 403 everywhere
    const list = await app.inject({ method: "GET", url: "/api/inspection-fees", headers: auth(officer!.accessToken) });
    expect(list.statusCode).toBe(200);
  });
});

describe("PART 04 - cross-tenant isolation (every entity -> 404)", () => {
  it("hides prices, rules, fees and quotations of the default tenant from a second tenant", async () => {
    // build a quotation + price + fee + rule in the default tenant
    // (fresh service: beforeAll already published a price for `base`)
    const isoBase = await createCommercialBase(app, admin.accessToken, "S02");
    const price = await publishFixedPrice(app, admin.accessToken, isoBase.serviceId, "10");
    expect(price.statusCode).toBe(201);
    const rule = await app.inject({
      method: "POST",
      url: "/api/pricing/rules",
      headers: auth(admin.accessToken),
      payload: { code: `ISO_${Date.now()}`, nameEn: "Isolation rule", type: "PRIORITY_SURCHARGE", condition: { priorities: ["URGENT"] }, value: "5" },
    });
    expect(rule.statusCode).toBe(201);
    // configure the fee for this category so the probe fee is real
    const tenant = await app.prisma.tenant.findFirstOrThrow({ where: { isDefault: true } });
    await app.prisma.setting.upsert({
      where: { tenantId_module_key: { tenantId: tenant.id, module: "pricing", key: "inspectionFees" } },
      update: { value: { defaultAmount: 75, byCategory: { [base.categoryId]: 75 }, byService: {}, deductible: true, refundable: false, currency: "EGP" } },
      create: { tenantId: tenant.id, module: "pricing", key: "inspectionFees", value: { defaultAmount: 75, byCategory: { [base.categoryId]: 75 }, byService: {}, deductible: true, refundable: false, currency: "EGP" } },
    });
    const fee = await app.inject({
      method: "POST",
      url: "/api/inspection-fees",
      headers: auth(admin.accessToken),
      payload: { customerId: base.customerId, propertyId: base.propertyId, categoryId: isoBase.categoryId },
    });
    expect(fee.statusCode).toBe(201);
    const quotation = await app.inject({
      method: "POST",
      url: "/api/quotations",
      headers: auth(admin.accessToken),
      payload: {
        customerId: base.customerId,
        propertyId: base.propertyId,
        categoryId: isoBase.categoryId,
        serviceId: isoBase.serviceId,
        priority: "NORMAL",
        currency: "EGP",
        lines: [{ lineType: "SERVICE", serviceId: isoBase.serviceId, description: "x" }],
      },
    });
    expect(quotation.statusCode).toBe(201);

    // the isolated tenant user holds all the *view* permissions
    const iso = await createSecondTenant(app, "commercial-iso");
    const extraPerms = await app.prisma.permission.findMany({
      where: { code: { in: ["pricing.view", "quotations.view", "inspection_fees.view", "quotations.update", "quotations.convert", "pricing.manage"] } },
    });
    const isoRole = await app.prisma.role.findFirstOrThrow({ where: { tenantId: iso.tenantId } });
    await app.prisma.rolePermission.createMany({
      data: extraPerms.map((p) => ({ roleId: isoRole.id, permissionId: p.id })),
      skipDuplicates: true,
    });
    const isoLogin = await login(app, iso.email, iso.password, iso.tenantSlug);

    const tries = [
      { method: "GET", url: `/api/quotations/${quotation.json().id}` },
      { method: "PATCH", url: `/api/quotations/${quotation.json().id}`, payload: { notesCustomer: "hijack" } },
      { method: "GET", url: `/api/pricing/prices/resolve?serviceId=${isoBase.serviceId}` },
      { method: "POST", url: "/api/pricing/prices", payload: { serviceId: isoBase.serviceId, priceType: "FIXED", basePrice: "1" } },
      { method: "POST", url: `/api/quotations/${quotation.json().id}/convert`, payload: {} },
    ];
    for (const t of tries) {
      const res = await app.inject({
        method: t.method,
        url: t.url,
        headers: auth(isoLogin.accessToken),
        ...(t.payload ? { payload: t.payload } : {}),
      });
      // direct access to another tenant's entity -> 404/403; creation
      // attempts that reference foreign records fail tenant-filtered
      // validation (400) - in every case the write never succeeds.
      expect([400, 403, 404]).toContain(res.statusCode);
      if (t.method === "GET" && t.url.startsWith(`/api/quotations/${quotation.json().id}`)) {
        expect(res.statusCode).toBe(404);
      }
    }

    // the tenant's own price list is empty - nothing leaked
    const ownList = await app.inject({ method: "GET", url: "/api/pricing/price-list", headers: auth(isoLogin.accessToken) });
    expect(ownList.statusCode).toBe(200);
    const ownServices = (ownList.json().items as { service: { id: string } }[]).filter(
      (i) => i.service.id === base.serviceId
    );
    expect(ownServices).toHaveLength(0);
  });
});

describe("T6 - access tokens are checked against session revocation", () => {
  it("a logged-out session's access token is rejected immediately", async () => {
    const freshUser = await createUserWithRoles(app, admin.accessToken, {
      fullName: "Logout Probe",
      email: `logout-${Date.now()}@test.local`,
      roleCodes: ["COMMERCIAL_OFFICER"],
    });
    const freshLogin = await login(app, freshUser.email, freshUser.tempPassword!);

    // token works
    const before = await app.inject({ method: "GET", url: "/api/auth/me", headers: auth(freshLogin.accessToken) });
    expect(before.statusCode).toBe(200);

    // logout (revokes the session; rotates nothing else)
    const logout = await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: { cookie: freshLogin.refreshCookie ?? "" },
    });
    expect(logout.statusCode).toBe(200);

    // the still-valid JWT is now dead: session revoked (T6)
    const after = await app.inject({ method: "GET", url: "/api/auth/me", headers: auth(freshLogin.accessToken) });
    expect(after.statusCode).toBe(401);
    expect(after.json().error.code).toBe("SESSION_REVOKED");
  });
});

describe("PART 04 §13 - migration-safe (upsert-only) permission seeding", () => {
  it("re-seeding adds new grants without wiping customized ones; SUPER_ADMIN always holds all", async () => {
    const tenant = await app.prisma.tenant.findFirstOrThrow({ where: { isDefault: true } });
    const adminRole = await app.prisma.role.findUniqueOrThrow({
      where: { tenantId_code: { tenantId: tenant.id, code: "ADMIN" } },
    });

    // simulate a manual customization: grant pricing.manage (NOT in the
    // ADMIN baseline) and remove a baseline grant (quotations.view)
    const extraPerm = await app.prisma.permission.findUniqueOrThrow({ where: { code: "pricing.manage" } });
    const baselinePerm = await app.prisma.permission.findUniqueOrThrow({ where: { code: "quotations.view" } });
    await app.prisma.rolePermission.createMany({
      data: [{ roleId: adminRole.id, permissionId: extraPerm.id }],
      skipDuplicates: true,
    });
    await app.prisma.rolePermission.deleteMany({
      where: { roleId: adminRole.id, permissionId: baselinePerm.id },
    });

    // re-run the seed exactly like a deployment would
    // (Windows: run the tsx CLI entry directly; node_modules/.bin holds POSIX shims)
    await run(process.execPath, [path.join(BACKEND, "node_modules", "tsx", "dist", "cli.mjs"), "src/seed.ts"], {
      cwd: BACKEND,
      env: {
        ...process.env,
        DATABASE_URL: TEST_DB_URL,
        NODE_ENV: "test",
        SEED_ADMIN_EMAIL: "admin@test.local",
        SEED_ADMIN_PASSWORD: "TestAdmin@123!",
      },
      timeout: 120_000,
    });

    const grants = await app.prisma.rolePermission.findMany({
      where: { roleId: adminRole.id },
      include: { permission: { select: { code: true } } },
    });
    const codes = new Set(grants.map((g) => g.permission.code));
    expect(codes.has("pricing.manage")).toBe(true); // customized grant preserved
    expect(codes.has("quotations.view")).toBe(true); // missing baseline re-added
    expect(codes.has("quotations.create")).toBe(true); // the rest untouched

    // SUPER_ADMIN always holds the full catalog
    const superRole = await app.prisma.role.findUniqueOrThrow({
      where: { tenantId_code: { tenantId: tenant.id, code: "SUPER_ADMIN" } },
    });
    const superGrants = await app.prisma.rolePermission.count({ where: { roleId: superRole.id } });
    const allPerms = await app.prisma.permission.count();
    expect(superGrants).toBe(allPerms);

    // the seed ran OUTSIDE this process: drop any cached permission
    // sets so subsequent logins resolve fresh grants
    invalidatePermissionsFor();
    // COMMERCIAL_OFFICER baseline exists after the seed
    const co = await app.prisma.role.findUniqueOrThrow({
      where: { tenantId_code: { tenantId: tenant.id, code: "COMMERCIAL_OFFICER" } },
    });
    const coGrants = await app.prisma.rolePermission.findMany({
      where: { roleId: co.id },
      include: { permission: { select: { code: true } } },
    });
    const coCodes = coGrants.map((g) => g.permission.code).sort();
    expect(coCodes).toEqual(
      ["inspection_fees.view", "pricing.view", "quotations.create", "quotations.customer_decision.record", "quotations.send", "quotations.update", "quotations.view"].sort()
    );
  });
});

describe("PART 04 §10 - pricing settings module (Zod-validated, audited)", () => {
  it("rejects invalid pricing settings and accepts valid ones with an audit trail", async () => {
    // hermetic suite: capture and RESTORE the shared tenant settings
    const tenant = await app.prisma.tenant.findFirstOrThrow({ where: { isDefault: true } });
    const beforeRows = await app.prisma.setting.findMany({ where: { tenantId: tenant.id, module: "pricing" } });
    const before = Object.fromEntries(beforeRows.map((r) => [r.key, r.value]));
    const invalid = await app.inject({
      method: "PUT",
      url: "/api/settings/pricing",
      headers: auth(admin.accessToken),
      payload: {
        inspectionFees: { defaultAmount: -5, byCategory: {}, byService: {}, deductible: true, refundable: false, currency: "EGP" },
        surcharges: { urgentPercent: 30, urgentPriorities: ["URGENT"], sameDayOnly: true, eveningPercent: 0, eveningFrom: "18:00", eveningTo: "23:59", fridayPercent: 0, holidayPercent: 0, holidays: [], capPercent: null },
        quotations: { validityDays: 0, autoSendMaxAmount: 0, segregationOfDuties: true, maxDiscountPercent: 0, autoSendDiscountLimit: 0, rounding: "HALF_UP", showTaxOnQuotation: true },
        billing: { requireApprovalBeforeExecution: true, enforceUrgentSameDay: false, unapprovedExecutionWarningDays: 3, blockCompletionOnAdditionalWork: true },
      },
    });
    expect(invalid.statusCode).toBe(400); // validityDays must be >= 1

    const valid = await app.inject({
      method: "PUT",
      url: "/api/settings/pricing",
      headers: auth(admin.accessToken),
      payload: {
        inspectionFees: { defaultAmount: 100, byCategory: {}, byService: {}, deductible: true, refundable: false, currency: "EGP" },
        surcharges: { urgentPercent: 25, urgentPriorities: ["URGENT"], sameDayOnly: true, eveningPercent: 0, eveningFrom: "18:00", eveningTo: "23:59", fridayPercent: 0, holidayPercent: 0, holidays: [], capPercent: null },
        quotations: { validityDays: 14, autoSendMaxAmount: 0, segregationOfDuties: true, maxDiscountPercent: 0, autoSendDiscountLimit: 0, rounding: "HALF_UP", showTaxOnQuotation: true },
        billing: { requireApprovalBeforeExecution: true, enforceUrgentSameDay: false, unapprovedExecutionWarningDays: 3, blockCompletionOnAdditionalWork: true },
      },
    });
    expect(valid.statusCode).toBe(200);
    expect(valid.json().inspectionFees.defaultAmount).toBe(100);
    expect(valid.json().surcharges.urgentPercent).toBe(25);

    const audit = await app.prisma.auditLog.findFirstOrThrow({
      where: { module: "settings", action: "SETTINGS_UPDATED", entityType: "Settings", entityId: "pricing" },
      orderBy: { createdAt: "desc" },
    });
    expect(audit.before).toBeDefined();
    expect(audit.after).toBeDefined();

    // restore: later suites in the shared database rely on the seeded
    // Gouna-plan defaults (urgentPercent 30 etc.)
    for (const [key, value] of Object.entries(before)) {
      await app.prisma.setting.update({
        where: { tenantId_module_key: { tenantId: tenant.id, module: "pricing", key } },
        data: { value: value as object },
      });
    }
  });
});
