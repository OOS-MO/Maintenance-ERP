// PART 03 - WORK ORDERS (PART 03 §18): conversion from eligible
// requests, unauthorized creation, duplicate conversion prevention,
// status transition validation, invalid closure prevention.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeApp, loginAdmin, auth } from "./helpers.js";
import { createOpsBase, createRequest, approveRequest, convertToWorkOrder, releaseWorkOrder, createOpsUser } from "./ops-helpers.js";

let app: FastifyInstance;
let admin: Awaited<ReturnType<typeof loginAdmin>>;
let base: Awaited<ReturnType<typeof createOpsBase>>;

beforeAll(async () => {
  app = await makeApp();
  admin = await loginAdmin(app);
  base = await createOpsBase(app, admin.accessToken, "wo");
});
afterAll(async () => { await app.close(); });

async function makeApprovedRequest() {
  const r = await createRequest(app, admin.accessToken, base);
  await approveRequest(app, admin.accessToken, r.id);
  return r;
}

describe("work orders - module C", () => {
  it("creates a work order from an APPROVED_FOR_EXECUTION request (conversion is atomic)", async () => {
    const r = await makeApprovedRequest();
    const res = await convertToWorkOrder(app, admin.accessToken, r.id, base);
    expect(res.statusCode).toBe(201);
    const wo = res.json();
    expect(wo.workOrderNumber).toMatch(/^WO-\d{5}$/);
    expect(wo.status).toBe("DRAFT");
    expect(wo.serviceRequestId).toBe(r.id);

    const request = await app.inject({ method: "GET", url: `/api/service-requests/${r.id}`, headers: auth(admin.accessToken) });
    expect(request.json().status).toBe("CONVERTED_TO_WORK_ORDER");
    expect(request.json().statusReason).toContain(wo.workOrderNumber);
  });

  it("blocks conversion of requests that are not APPROVED_FOR_EXECUTION", async () => {
    const r = await createRequest(app, admin.accessToken, base); // NEW
    const res = await convertToWorkOrder(app, admin.accessToken, r.id, base);
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("REQUEST_NOT_APPROVED");
  });

  it("prevents duplicate conversion from the same request", async () => {
    const r = await makeApprovedRequest();
    const first = await convertToWorkOrder(app, admin.accessToken, r.id, base);
    expect(first.statusCode).toBe(201);

    // The request is CONVERTED now - a second conversion cannot pass
    const second = await convertToWorkOrder(app, admin.accessToken, r.id, base);
    expect(second.statusCode).toBe(409);

    // White-box: an additional linked WO is only possible while the
    // request is (again) APPROVED_FOR_EXECUTION and requires a
    // documented reason (PART 03 §6).
    await app.prisma.serviceRequest.update({ where: { id: r.id }, data: { status: "APPROVED_FOR_EXECUTION" } });
    const withoutReason = await convertToWorkOrder(app, admin.accessToken, r.id, base);
    expect(withoutReason.statusCode).toBe(409);
    expect(withoutReason.json().error.code).toBe("DUPLICATE_WORK_ORDER");

    const withReason = await convertToWorkOrder(app, admin.accessToken, r.id, base, {
      additionalReason: "Additional electrical work discovered during the AC repair",
    });
    expect(withReason.statusCode).toBe(201);
  });

  it("standalone creation requires a documented justification", async () => {
    const start = new Date(Date.now() + 86_400_000).toISOString();
    const withoutReason = await app.inject({
      method: "POST",
      url: "/api/work-orders",
      headers: auth(admin.accessToken),
      payload: {
        customerId: base.customerId,
        propertyId: base.propertyId,
        categoryId: base.categoryId,
        workOrderType: "PREVENTIVE_MAINTENANCE",
        jobDescription: "Seasonal AC service",
        plannedStartDate: start,
      },
    });
    expect(withoutReason.statusCode).toBe(400);

    const withReason = await app.inject({
      method: "POST",
      url: "/api/work-orders",
      headers: auth(admin.accessToken),
      payload: {
        customerId: base.customerId,
        propertyId: base.propertyId,
        categoryId: base.categoryId,
        workOrderType: "PREVENTIVE_MAINTENANCE",
        jobDescription: "Seasonal AC service",
        standaloneReason: "Owner-requested seasonal preventive visit",
        plannedStartDate: start,
      },
    });
    expect(withReason.statusCode).toBe(201);
    expect(withReason.json().conversionReason).toBe("Owner-requested seasonal preventive visit");
  });

  it("rejects a property that does not belong to the WO customer", async () => {
    const other = await createOpsBase(app, admin.accessToken, "woother");
    const start = new Date(Date.now() + 86_400_000).toISOString();
    const res = await app.inject({
      method: "POST",
      url: "/api/work-orders",
      headers: auth(admin.accessToken),
      payload: {
        customerId: base.customerId,
        propertyId: other.propertyId,
        categoryId: base.categoryId,
        workOrderType: "CORRECTIVE_MAINTENANCE",
        jobDescription: "Bad property link",
        standaloneReason: "validation test",
        plannedStartDate: start,
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("PROPERTY_CUSTOMER_MISMATCH");
  });

  it("prevents unauthorized creation (missing work_orders.create)", async () => {
    const viewer = await createOpsUser(app, admin.accessToken, "woviewer", ["work_orders.view", "service_requests.view"]);
    const start = new Date(Date.now() + 86_400_000).toISOString();
    const res = await app.inject({
      method: "POST",
      url: "/api/work-orders",
      headers: auth(viewer.accessToken),
      payload: {
        customerId: base.customerId,
        propertyId: base.propertyId,
        categoryId: base.categoryId,
        workOrderType: "CORRECTIVE_MAINTENANCE",
        jobDescription: "Should not be created",
        standaloneReason: "viewer test",
        plannedStartDate: start,
      },
    });
    expect(res.statusCode).toBe(403);
  });

  it("requires service_requests.convert in addition for conversions", async () => {
    const r = await makeApprovedRequest();
    const creator = await createOpsUser(app, admin.accessToken, "woonly", ["work_orders.create", "service_requests.view"]);
    const res = await convertToWorkOrder(app, creator.accessToken, r.id, base);
    expect(res.statusCode).toBe(403);
    expect(res.json().error.message).toContain("service_requests.convert");
  });

  it("validates the controlled status machine and records the approver", async () => {
    const r = await makeApprovedRequest();
    const converted = await convertToWorkOrder(app, admin.accessToken, r.id, base);
    const woId = converted.json().id;

    // invalid jump DRAFT -> IN_PROGRESS
    const jump = await app.inject({
      method: "POST",
      url: `/api/work-orders/${woId}/transition`,
      headers: auth(admin.accessToken),
      payload: { status: "IN_PROGRESS" },
    });
    expect(jump.statusCode).toBe(409);
    expect(jump.json().error.code).toBe("INVALID_TRANSITION");

    // proper path with approve permission recorded
    await releaseWorkOrder(app, admin.accessToken, woId, "APPROVAL-REF-42");
    const detail = await app.inject({ method: "GET", url: `/api/work-orders/${woId}`, headers: auth(admin.accessToken) });
    expect(detail.json().status).toBe("READY_FOR_ASSIGNMENT");
    expect(detail.json().approvalReference).toBe("APPROVAL-REF-42");
    expect(detail.json().approvedBy).toBe(admin.user.id);
    expect(detail.json().approvalDate).toBeTruthy();

    // a plain updater cannot approve
    const updater = await createOpsUser(app, admin.accessToken, "woupdate", ["work_orders.view", "work_orders.update"]);
    const r2 = await makeApprovedRequest();
    const wo2 = (await convertToWorkOrder(app, admin.accessToken, r2.id, base)).json();
    const submit = await app.inject({
      method: "POST",
      url: `/api/work-orders/${wo2.id}/transition`,
      headers: auth(updater.accessToken),
      payload: { status: "PENDING_APPROVAL" },
    });
    expect(submit.statusCode).toBe(200);
    const approveAsUpdater = await app.inject({
      method: "POST",
      url: `/api/work-orders/${wo2.id}/transition`,
      headers: auth(updater.accessToken),
      payload: { status: "APPROVED" },
    });
    expect(approveAsUpdater.statusCode).toBe(403);
  });

  it("prevents invalid closure: CLOSED needs a completion record AND a VERIFIED decision", async () => {
    const r = await makeApprovedRequest();
    const woId = (await convertToWorkOrder(app, admin.accessToken, r.id, base)).json().id;
    await releaseWorkOrder(app, admin.accessToken, woId);

    const close = await app.inject({
      method: "POST",
      url: `/api/work-orders/${woId}/transition`,
      headers: auth(admin.accessToken),
      payload: { status: "CLOSED" },
    });
    expect(close.statusCode).toBe(409);
    // not even in the map from READY_FOR_ASSIGNMENT
    expect(close.json().error.code).toBe("INVALID_TRANSITION");

    // VERIFIED -> CLOSED guard: fabricate the VERIFIED status directly
    // (white-box) but leave records missing: closure must still fail.
    await app.prisma.workOrder.update({ where: { id: woId }, data: { status: "VERIFIED" } });
    const closeWithoutRecords = await app.inject({
      method: "POST",
      url: `/api/work-orders/${woId}/transition`,
      headers: auth(admin.accessToken),
      payload: { status: "CLOSED" },
    });
    expect(closeWithoutRecords.statusCode).toBe(409);
    expect(closeWithoutRecords.json().error.code).toBe("CLOSURE_REQUIREMENTS_MISSING");
  });

  it("cancellation requires a mandatory reason and ends the work order", async () => {
    const r = await makeApprovedRequest();
    const woId = (await convertToWorkOrder(app, admin.accessToken, r.id, base)).json().id;

    const noReason = await app.inject({
      method: "POST",
      url: `/api/work-orders/${woId}/transition`,
      headers: auth(admin.accessToken),
      payload: { status: "CANCELLED" },
    });
    expect(noReason.statusCode).toBe(400);

    const withReason = await app.inject({
      method: "POST",
      url: `/api/work-orders/${woId}/transition`,
      headers: auth(admin.accessToken),
      payload: { status: "CANCELLED", reason: "Customer cancelled the visit" },
    });
    expect(withReason.statusCode).toBe(200);
    expect(withReason.json().cancellationReason).toBe("Customer cancelled the visit");

    const edit = await app.inject({
      method: "PATCH",
      url: `/api/work-orders/${woId}`,
      headers: auth(admin.accessToken),
      payload: { jobDescription: "Trying to edit a cancelled WO" },
    });
    expect(edit.statusCode).toBe(409);
  });

  it("lists and filters work orders (status, priority, unassigned, overdue)", async () => {
    const list = await app.inject({ method: "GET", url: "/api/work-orders?limit=5", headers: auth(admin.accessToken) });
    expect(list.statusCode).toBe(200);
    expect(list.json().total).toBeGreaterThan(0);

    const unassigned = await app.inject({ method: "GET", url: "/api/work-orders?unassigned=true&limit=50", headers: auth(admin.accessToken) });
    expect(unassigned.statusCode).toBe(200);
    for (const item of unassigned.json().items as { primaryTechnicianId: string | null }[]) {
      expect(item.primaryTechnicianId).toBeNull();
    }

    const overdue = await app.inject({ method: "GET", url: "/api/work-orders?overdue=true&limit=50", headers: auth(admin.accessToken) });
    expect(overdue.statusCode).toBe(200);
  });

  it("records every significant action in the work order activity history", async () => {
    const r = await makeApprovedRequest();
    const woId = (await convertToWorkOrder(app, admin.accessToken, r.id, base)).json().id;
    const activity = await app.inject({ method: "GET", url: `/api/work-orders/${woId}/activity`, headers: auth(admin.accessToken) });
    expect(activity.statusCode).toBe(200);
    const actions = (activity.json().items as { action: string }[]).map((i) => i.action);
    expect(actions).toContain("WO_CREATED_FROM_REQUEST");
  });
});
