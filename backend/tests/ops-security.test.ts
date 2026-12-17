// PART 03 - SECURITY (PART 03 §18 Security): RBAC on every protected
// operations API, cross-tenant access restrictions, attachment
// authorization, audit record integrity.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import bcrypt from "bcryptjs";
import { makeApp, loginAdmin, auth } from "./helpers.js";
import { createOpsBase, createRequest, approveRequest, convertToWorkOrder, createOpsUser } from "./ops-helpers.js";

let app: FastifyInstance;
let admin: Awaited<ReturnType<typeof loginAdmin>>;
let base: Awaited<ReturnType<typeof createOpsBase>>;
let requestId: string;
let workOrderId: string;

// Tiny PNG (1x1) used for the attachment authorization checks
const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63f8cfc0f01f0005050201edb4ca9b0000000049454e44ae426082",
  "hex"
);

function multipartBody(field: string, filename: string, contentType: string, content: Buffer) {
  const boundary = "----ooserpboundary123";
  const header = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`
  );
  const footer = Buffer.from(`\r\n--${boundary}--\r\n`);
  return { body: Buffer.concat([header, content, footer]), contentType: `multipart/form-data; boundary=${boundary}` };
}

/** Second tenant with an operations VIEWER-like role (mirrors the
 * PART 02 tenant-isolation helper, adapted for ops permissions). */
async function createSecondOpsTenant(label: string) {
  const tenant = await app.prisma.tenant.create({ data: { name: `Ops Tenant ${label}`, slug: `ops-tenant-${label}-${Date.now()}` } });
  const role = await app.prisma.role.create({
    data: { tenantId: tenant.id, code: "OPS_VIEWER", name: "Ops Viewer", description: "Isolation test role" },
  });
  const perms = await app.prisma.permission.findMany({
    where: {
      code: {
        in: [
          "service_requests.view",
          "service_requests.create",
          "work_orders.view",
          "work_orders.create",
          "inspections.view",
          "inspections.create",
          "scheduling.view",
          "assignments.view",
          "execution.view",
          "files.upload",
        ],
      },
    },
  });
  await app.prisma.rolePermission.createMany({ data: perms.map((p) => ({ roleId: role.id, permissionId: p.id })) });
  await app.prisma.setting.createMany({
    data: [
      { tenantId: tenant.id, module: "auth", key: "accessTokenTtlMinutes", value: 15 },
      { tenantId: tenant.id, module: "auth", key: "refreshTokenTtlDays", value: 7 },
      { tenantId: tenant.id, module: "auth", key: "passwordMinLength", value: 8 },
      { tenantId: tenant.id, module: "auth", key: "passwordRequireUpperLowerDigit", value: true },
      { tenantId: tenant.id, module: "auth", key: "maxFailedLogins", value: 5 },
      { tenantId: tenant.id, module: "auth", key: "lockoutMinutes", value: 15 },
      { tenantId: tenant.id, module: "currency", key: "baseCurrency", value: "EGP" },
      { tenantId: tenant.id, module: "localization", key: "timezone", value: "Africa/Cairo" },
    ],
  });
  const email = `ops-iso-${label}-${Date.now()}@test.local`;
  await app.prisma.user.create({
    data: {
      tenantId: tenant.id,
      email,
      passwordHash: await bcrypt.hash("SecondTenant@123!", 10),
      fullName: `Ops Isolation ${label}`,
      roles: { create: [{ roleId: role.id }] },
    },
  });
  return { tenantId: tenant.id, email, password: "SecondTenant@123!" };
}

beforeAll(async () => {
  app = await makeApp();
  admin = await loginAdmin(app);
  base = await createOpsBase(app, admin.accessToken, "sec");

  // one request + one converted work order in the DEFAULT tenant
  const r = await createRequest(app, admin.accessToken, base);
  requestId = r.id;
  await approveRequest(app, admin.accessToken, requestId);
  const wo = await convertToWorkOrder(app, admin.accessToken, requestId, base);
  expect(wo.statusCode).toBe(201);
  workOrderId = wo.json().id;
});
afterAll(async () => { await app.close(); });

describe("operations security", () => {
  it("blocks cross-tenant access to requests and work orders", async () => {
    const iso = await createSecondOpsTenant("iso");
    const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: iso.email, password: iso.password } });
    expect(login.statusCode).toBe(200);
    const token = login.json().accessToken as string;

    // list is tenant-scoped: the default tenant's request is invisible
    const list = await app.inject({ method: "GET", url: "/api/service-requests?limit=100", headers: auth(token) });
    expect(list.statusCode).toBe(200);
    const ids = (list.json().items as { id: string }[]).map((i) => i.id);
    expect(ids).not.toContain(requestId);
    expect(list.json().total).toBe(0);

    // direct access by id -> NOT_FOUND (never 200, never a leak)
    const direct = await app.inject({ method: "GET", url: `/api/service-requests/${requestId}`, headers: auth(token) });
    expect(direct.statusCode).toBe(404);

    const woList = await app.inject({ method: "GET", url: "/api/work-orders?limit=100", headers: auth(token) });
    expect(woList.json().total).toBe(0);
    const woDirect = await app.inject({ method: "GET", url: `/api/work-orders/${workOrderId}`, headers: auth(token) });
    expect(woDirect.statusCode).toBe(404);

    // cross-tenant inspection listing shows nothing foreign
    const insp = await app.inject({ method: "GET", url: `/api/inspections?serviceRequestId=${requestId}`, headers: auth(token) });
    expect(insp.statusCode).toBe(200);
    expect(insp.json().total).toBe(0);
  });

  it("cannot reference entities from another tenant inside a work order payload", async () => {
    const iso = await createSecondOpsTenant("refs");
    const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: iso.email, password: iso.password } });
    const token = login.json().accessToken as string;

    // default tenant's customer id + property id in the foreign tenant
    const res = await app.inject({
      method: "POST",
      url: "/api/work-orders",
      headers: auth(token),
      payload: {
        customerId: base.customerId,
        propertyId: base.propertyId,
        categoryId: base.categoryId,
        workOrderType: "CORRECTIVE_MAINTENANCE",
        jobDescription: "Cross-tenant smuggling attempt",
        standaloneReason: "isolation test",
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("INVALID_REFERENCE");
  });

  it("attachment authorization: work_orders.view can read, write needs work_orders.update + files.upload", async () => {
    const viewer = await createOpsUser(app, admin.accessToken, "attviewer", ["work_orders.view", "files.upload"]);
    const updater = await createOpsUser(app, admin.accessToken, "attupdater", ["work_orders.view", "work_orders.update", "files.upload"]);

    // read attachments of the WO: OK for a viewer
    const read = await app.inject({ method: "GET", url: `/api/attachments/WORK_ORDER/${workOrderId}`, headers: auth(viewer.accessToken) });
    expect(read.statusCode).toBe(200);

    // upload as viewer: denied (no work_orders.update)
    const denied = await app.inject({
      method: "POST",
      url: `/api/attachments/WORK_ORDER/${workOrderId}?category=BEFORE`,
      headers: { ...auth(viewer.accessToken), "content-type": multipartBody("file", "before.png", "image/png", PNG).contentType },
      payload: multipartBody("file", "before.png", "image/png", PNG).body,
    });
    expect(denied.statusCode).toBe(403);

    // upload as updater: OK, with the BEFORE photo category
    const ok = await app.inject({
      method: "POST",
      url: `/api/attachments/WORK_ORDER/${workOrderId}?category=BEFORE`,
      headers: { ...auth(updater.accessToken), "content-type": multipartBody("file", "before.png", "image/png", PNG).contentType },
      payload: multipartBody("file", "before.png", "image/png", PNG).body,
    });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().category).toBe("BEFORE");

    // attachment against an EXECUTION record that does not exist -> 404
    // (admin holds execution.update + files.upload, so the permission
    // gate passes and the entity check is what fails)
    const missing = await app.inject({
      method: "POST",
      url: `/api/attachments/EXECUTION/${workOrderId}`,
      headers: { ...auth(admin.accessToken), "content-type": multipartBody("file", "x.png", "image/png", PNG).contentType },
      payload: multipartBody("file", "x.png", "image/png", PNG).body,
    });
    expect(missing.statusCode).toBe(404);

    // unknown entity type rejected
    const unknown = await app.inject({
      method: "POST",
      url: `/api/attachments/NOT_A_TYPE/${workOrderId}`,
      headers: { ...auth(admin.accessToken), "content-type": multipartBody("file", "x.png", "image/png", PNG).contentType },
      payload: multipartBody("file", "x.png", "image/png", PNG).body,
    });
    expect(unknown.statusCode).toBe(400);
  });

  it("RBAC on every protected operations API group", async () => {
    const naked = await createOpsUser(app, admin.accessToken, "naked", []); // no permissions at all
    const probes: Array<[string, string]> = [
      ["GET", "/api/service-requests"],
      ["POST", "/api/service-requests"],
      ["GET", `/api/service-requests/${requestId}`],
      ["GET", "/api/inspections"],
      ["POST", "/api/inspections"],
      ["GET", "/api/work-orders"],
      ["POST", "/api/work-orders"],
      ["GET", `/api/work-orders/${workOrderId}`],
      ["POST", `/api/work-orders/${workOrderId}/transition`],
      ["GET", `/api/work-orders/${workOrderId}/assignments`],
      ["POST", `/api/work-orders/${workOrderId}/assignments`],
      ["GET", "/api/scheduling/calendar"],
      ["GET", "/api/scheduling/unassigned"],
      ["GET", `/api/work-orders/${workOrderId}/events`],
      ["POST", `/api/work-orders/${workOrderId}/events`],
      ["GET", `/api/work-orders/${workOrderId}/execution`],
      ["GET", "/api/completion-checklists"],
      ["GET", "/api/dashboard/operations"],
    ];
    for (const [method, url] of probes) {
      const res = await app.inject({
        method,
        url,
        headers: auth(naked.accessToken),
        ...(method === "POST" ? { payload: {} } : {}),
      });
      expect(res.statusCode).toBe(403);
    }

    // unauthenticated calls: 401
    for (const [method, url] of probes.filter(([m]) => m === "GET")) {
      const res = await app.inject({ method, url });
      expect(res.statusCode).toBe(401);
    }
  });

  it("audit records are written for operations actions and protected from ordinary users", async () => {
    const created = await app.inject({
      method: "GET",
      url: `/api/service-requests/${requestId}/activity`,
      headers: auth(admin.accessToken),
    });
    const actions = (created.json().items as { action: string }[]).map((i) => i.action);
    expect(actions).toContain("REQUEST_CREATED");
    expect(actions).toContain("REQUEST_REVIEW_STARTED");
    expect(actions).toContain("REQUEST_READY_FOR_APPROVAL");
    expect(actions).toContain("REQUEST_APPROVED_FOR_EXECUTION");

    const woActivity = await app.inject({ method: "GET", url: `/api/work-orders/${workOrderId}/activity`, headers: auth(admin.accessToken) });
    const woActions = (woActivity.json().items as { action: string }[]).map((i) => i.action);
    expect(woActions).toContain("WO_CREATED_FROM_REQUEST");

    // ordinary users cannot read the audit log at all
    const viewer = await createOpsUser(app, admin.accessToken, "auditviewer", ["service_requests.view"]);
    const audit = await app.inject({ method: "GET", url: "/api/audit?limit=10", headers: auth(viewer.accessToken) });
    expect(audit.statusCode).toBe(403);

    // no API can modify or delete audit rows (append-only by design)
    const auditRows = await app.prisma.auditLog.findMany({ where: { entityType: "ServiceRequest", entityId: requestId }, take: 1 });
    expect(auditRows.length).toBeGreaterThan(0);
    const res = await app.inject({ method: "DELETE", url: `/api/audit/${auditRows[0].id}`, headers: auth(admin.accessToken) });
    expect([403, 404, 405]).toContain(res.statusCode);
  });
});
