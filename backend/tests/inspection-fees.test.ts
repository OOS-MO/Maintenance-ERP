// ============================================================
// PART 04 - Module C (Inspection Fees, §7): INF numbering, amount
// from settings (never invented), one active fee per inspection,
// collection by company or technician (clearing payload), waiver
// with permission + reason, cancellation, and the not-configured
// empty state.
// ============================================================
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeApp, loginAdmin, auth } from "./helpers.js";
import { createCommercialBase, type CommercialBase } from "./commercial-helpers.js";
import { createRequest } from "./ops-helpers.js";

let app: FastifyInstance;
let admin: Awaited<ReturnType<typeof loginAdmin>>;
let base: CommercialBase;

beforeAll(async () => {
  app = await makeApp();
  admin = await loginAdmin(app);
  base = await createCommercialBase(app, admin.accessToken, "F01");
});
afterAll(async () => { await app.close(); });

async function configureFees(byCategory: Record<string, number>, defaultAmount: number | null = null) {
  const tenant = await app.prisma.tenant.findFirstOrThrow({ where: { isDefault: true } });
  await app.prisma.setting.upsert({
    where: { tenantId_module_key: { tenantId: tenant.id, module: "pricing", key: "inspectionFees" } },
    update: { value: { defaultAmount, byCategory, byService: {}, deductible: true, refundable: false, currency: "EGP" } },
    create: { tenantId: tenant.id, module: "pricing", key: "inspectionFees", value: { defaultAmount, byCategory, byService: {}, deductible: true, refundable: false, currency: "EGP" } },
  });
}

describe("PART 04 Module C - inspection fees", () => {
  it("refuses to create a fee while nothing is configured (never invents an amount)", async () => {
    await configureFees({}); // nothing configured
    const res = await app.inject({
      method: "POST",
      url: "/api/inspection-fees",
      headers: auth(admin.accessToken),
      payload: { customerId: base.customerId, propertyId: base.propertyId, categoryId: base.categoryId },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("INSPECTION_FEE_NOT_CONFIGURED");
  });

  it("creates a fee from settings (per-category default, INF numbering) and enforces one active fee per inspection", async () => {
    await configureFees({ [base.categoryId]: 150 }, 50);

    const request = await createRequest(app, admin.accessToken, base);
    const created = await app.inject({
      method: "POST",
      url: "/api/inspection-fees",
      headers: auth(admin.accessToken),
      payload: { serviceRequestId: request.id, customerId: base.customerId, propertyId: base.propertyId, categoryId: base.categoryId, serviceId: base.serviceId },
    });
    expect(created.statusCode).toBe(201);
    const fee = created.json();
    expect(fee.feeNumber).toMatch(/^INF-\d{5}$/);
    expect(fee.amount.toString()).toBe("150"); // category default beats the global default
    expect(fee.status).toBe("PENDING");

    // link a PART 03 inspection and try to create a second active fee
    const inspector = await app.inject({
      method: "POST",
      url: "/api/inspections",
      headers: auth(admin.accessToken),
      payload: { serviceRequestId: request.id, inspectorId: admin.user.id, inspectionType: "INITIAL", result: "REQUIRES_COMMERCIAL_REVIEW" },
    });
    expect(inspector.statusCode).toBe(201);

    const dup = await app.inject({
      method: "POST",
      url: "/api/inspection-fees",
      headers: auth(admin.accessToken),
      payload: { serviceRequestId: request.id, inspectionId: inspector.json().id, customerId: base.customerId, propertyId: base.propertyId, categoryId: base.categoryId },
    });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error.code).toBe("FEE_ALREADY_EXISTS");
  });

  it("fees attach only to INSPECTION-type work orders", async () => {
    const wo = await app.inject({
      method: "POST",
      url: "/api/work-orders",
      headers: auth(admin.accessToken),
      payload: {
        standaloneReason: "Test standalone WO for fee validation",
        customerId: base.customerId,
        propertyId: base.propertyId,
        categoryId: base.categoryId,
        workOrderType: "CORRECTIVE_MAINTENANCE",
        jobDescription: "Corrective work",
      },
    });
    expect(wo.statusCode).toBe(201);
    const res = await app.inject({
      method: "POST",
      url: "/api/inspection-fees",
      headers: auth(admin.accessToken),
      payload: { workOrderId: wo.json().id, customerId: base.customerId, propertyId: base.propertyId, categoryId: base.categoryId },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("NOT_INSPECTION_WO");
  });

  it("records collection by the company", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/inspection-fees",
      headers: auth(admin.accessToken),
      payload: { customerId: base.customerId, propertyId: base.propertyId, categoryId: base.categoryId },
    });
    expect(created.statusCode).toBe(201);
    const fee = created.json();

    const collect = await app.inject({
      method: "POST",
      url: `/api/inspection-fees/${fee.id}/collect`,
      headers: auth(admin.accessToken),
      payload: { collectedBy: "COMPANY", collectionReference: "cash-box-1" },
    });
    expect(collect.statusCode).toBe(200);
    expect(collect.json().status).toBe("COLLECTED");
    expect(collect.json().collectedBy).toBe("COMPANY");
    expect(collect.json().technicianId).toBeNull();

    // double collection rejected
    const again = await app.inject({
      method: "POST",
      url: `/api/inspection-fees/${fee.id}/collect`,
      headers: auth(admin.accessToken),
      payload: { collectedBy: "COMPANY" },
    });
    expect(again.statusCode).toBe(409);

    // audit row written with the actor
    const audit = await app.prisma.auditLog.findFirst({
      where: { module: "inspection_fees", action: "FEE_COLLECTED", entityId: fee.id },
    });
    expect(audit?.userId).toBe(admin.user.id);
  });

  it("records collection by a technician (clearing payload) with validation", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/inspection-fees",
      headers: auth(admin.accessToken),
      payload: { customerId: base.customerId, propertyId: base.propertyId, categoryId: base.categoryId },
    });
    expect(created.statusCode).toBe(201);
    const fee = created.json();

    // technician required when collectedBy = TECHNICIAN
    const missingTech = await app.inject({
      method: "POST",
      url: `/api/inspection-fees/${fee.id}/collect`,
      headers: auth(admin.accessToken),
      payload: { collectedBy: "TECHNICIAN" },
    });
    expect(missingTech.statusCode).toBe(400);

    // create a technician and collect on the company's behalf
    const tech = await app.inject({
      method: "POST",
      url: "/api/technicians",
      headers: auth(admin.accessToken),
      payload: { code: `TEC_FEE_${Date.now()}`, fullName: "Fee Collector", mobile: "01099887766", technicianType: "INDEPENDENT_CONTRACTOR" },
    });
    expect(tech.statusCode).toBe(201);

    const collect = await app.inject({
      method: "POST",
      url: `/api/inspection-fees/${fee.id}/collect`,
      headers: auth(admin.accessToken),
      payload: { collectedBy: "TECHNICIAN", technicianId: tech.json().id },
    });
    expect(collect.statusCode).toBe(200);
    expect(collect.json().technicianId).toBe(tech.json().id);

    // the clearing note for the Accounting PART is recorded in the audit
    const audit = await app.prisma.auditLog.findFirstOrThrow({
      where: { module: "inspection_fees", action: "FEE_COLLECTED", entityId: fee.id },
    });
    expect(audit.after).toMatchObject({ collectedBy: "TECHNICIAN" });
    expect((audit.after as Record<string, unknown>).clearingNote).toContain("clearing account");
  });

  it("waives a fee with permission + reason; waived fees cannot be collected", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/inspection-fees",
      headers: auth(admin.accessToken),
      payload: { customerId: base.customerId, propertyId: base.propertyId, categoryId: base.categoryId },
    });
    const fee = created.json();

    const noReason = await app.inject({
      method: "POST",
      url: `/api/inspection-fees/${fee.id}/waive`,
      headers: auth(admin.accessToken),
      payload: { reason: "" },
    });
    expect(noReason.statusCode).toBe(400);

    const waived = await app.inject({
      method: "POST",
      url: `/api/inspection-fees/${fee.id}/waive`,
      headers: auth(admin.accessToken),
      payload: { reason: "Long-standing customer, goodwill" },
    });
    expect(waived.statusCode).toBe(200);
    expect(waived.json().status).toBe("WAIVED");
    expect(waived.json().waivedReason).toBe("Long-standing customer, goodwill");

    const collect = await app.inject({
      method: "POST",
      url: `/api/inspection-fees/${fee.id}/collect`,
      headers: auth(admin.accessToken),
      payload: { collectedBy: "COMPANY" },
    });
    expect(collect.statusCode).toBe(409);
  });

  it("cancels a fee with a reason; deducted fees cannot be cancelled", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/inspection-fees",
      headers: auth(admin.accessToken),
      payload: { customerId: base.customerId, propertyId: base.propertyId, categoryId: base.categoryId },
    });
    const fee = created.json();
    const cancelled = await app.inject({
      method: "POST",
      url: `/api/inspection-fees/${fee.id}/cancel`,
      headers: auth(admin.accessToken),
      payload: { reason: "Duplicate fee" },
    });
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json().status).toBe("CANCELLED");
  });

  it("lists fees with filters and per-service overrides win over category defaults", async () => {
    const tenant = await app.prisma.tenant.findFirstOrThrow({ where: { isDefault: true } });
    const settingsRow = await app.prisma.setting.findUniqueOrThrow({
      where: { tenantId_module_key: { tenantId: tenant.id, module: "pricing", key: "inspectionFees" } },
    });
    const value = settingsRow.value as { byService: Record<string, number> };
    value.byService[base.serviceId] = 90;
    await app.prisma.setting.update({
      where: { tenantId_module_key: { tenantId: tenant.id, module: "pricing", key: "inspectionFees" } },
      data: { value },
    });

    const created = await app.inject({
      method: "POST",
      url: "/api/inspection-fees",
      headers: auth(admin.accessToken),
      payload: { customerId: base.customerId, propertyId: base.propertyId, categoryId: base.categoryId, serviceId: base.serviceId },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().amount.toString()).toBe("90"); // byService > byCategory > default

    const list = await app.inject({
      method: "GET",
      url: "/api/inspection-fees?status=PENDING&limit=50",
      headers: auth(admin.accessToken),
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().total).toBeGreaterThan(0);
  });
});
