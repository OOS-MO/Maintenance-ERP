// Shared helpers for PART 03 (operations) test suites.
// Every helper performs real HTTP calls through the app - no direct
// database shortcuts except where a white-box scenario is required
// (and those are always inlined in the specific test).
import type { FastifyInstance } from "fastify";
import { expect } from "vitest";
import { auth } from "./helpers.js";

export interface OpsBase {
  customerId: string;
  propertyId: string;
  categoryId: string;
  categoryCode: string;
}

export async function createOpsBase(app: FastifyInstance, token: string, tag: string): Promise<OpsBase> {
  const phone = `0101${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`;
  const customer = await app.inject({
    method: "POST",
    url: "/api/customers",
    headers: auth(token),
    payload: { customerType: "INDIVIDUAL", firstName: `Ops ${tag}`, lastName: "Customer", primaryPhone: phone },
  });
  expect(customer.statusCode).toBe(201);
  const customerId = customer.json().id as string;

  const property = await app.inject({
    method: "POST",
    url: "/api/properties",
    headers: auth(token),
    payload: { name: `Villa ${tag}`, customerId, propertyType: "VILLA", compound: "Capitol", zone: "Central" },
  });
  expect(property.statusCode).toBe(201);

  const categories = await app.inject({ method: "GET", url: "/api/services/categories?limit=100", headers: auth(token) });
  expect(categories.statusCode).toBe(200);
  const cat = (categories.json().items as { id: string; code: string }[]).find((c) => c.code === "AIR_CONDITIONING") ??
    (categories.json().items as { id: string; code: string }[])[0];

  return { customerId, propertyId: property.json().id as string, categoryId: cat.id, categoryCode: cat.code };
}

export async function createRequest(app: FastifyInstance, token: string, base: OpsBase, overrides: Record<string, unknown> = {}) {
  const res = await app.inject({
    method: "POST",
    url: "/api/service-requests",
    headers: auth(token),
    payload: {
      customerId: base.customerId,
      propertyId: base.propertyId,
      source: "PHONE",
      categoryId: base.categoryId,
      priority: "NORMAL",
      contactPerson: "Sara",
      contactPhone: "01000555444",
      reportedProblem: "AC not cooling since morning",
      serviceDescription: "Split unit in the living room",
      ...overrides,
    },
  });
  expect(res.statusCode).toBe(201);
  return res.json() as { id: string; requestNumber: string; status: string };
}

/** NEW -> UNDER_REVIEW -> READY_FOR_OPERATIONAL_APPROVAL -> APPROVED_FOR_EXECUTION */
export async function approveRequest(app: FastifyInstance, token: string, requestId: string) {
  for (const status of ["UNDER_REVIEW", "READY_FOR_OPERATIONAL_APPROVAL", "APPROVED_FOR_EXECUTION"]) {
    const res = await app.inject({
      method: "POST",
      url: `/api/service-requests/${requestId}/transition`,
      headers: auth(token),
      payload: { status },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe(status);
  }
}

export async function convertToWorkOrder(app: FastifyInstance, token: string, requestId: string, base: OpsBase, overrides: Record<string, unknown> = {}) {
  const start = new Date(Date.now() + 86_400_000);
  const end = new Date(Date.now() + 3 * 86_400_000);
  const res = await app.inject({
    method: "POST",
    url: "/api/work-orders",
    headers: auth(token),
    payload: {
      serviceRequestId: requestId,
      customerId: base.customerId,
      propertyId: base.propertyId,
      categoryId: base.categoryId,
      workOrderType: "CORRECTIVE_MAINTENANCE",
      jobDescription: "Diagnose and repair the split AC unit",
      priority: "HIGH",
      plannedStartDate: start.toISOString(),
      plannedCompletionDate: end.toISOString(),
      ...overrides,
    },
  });
  return res;
}

/** DRAFT -> PENDING_APPROVAL -> APPROVED -> READY_FOR_ASSIGNMENT */
export async function releaseWorkOrder(app: FastifyInstance, token: string, workOrderId: string, approvalReference = "OPS-REF-001") {
  for (const step of [
    { status: "PENDING_APPROVAL", body: {} },
    { status: "APPROVED", body: { approvalReference } },
    { status: "READY_FOR_ASSIGNMENT", body: {} },
  ]) {
    const res = await app.inject({
      method: "POST",
      url: `/api/work-orders/${workOrderId}/transition`,
      headers: auth(token),
      payload: { status: step.status, ...step.body },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe(step.status);
  }
}

export async function createTechnician(app: FastifyInstance, token: string, tag: string, overrides: Record<string, unknown> = {}) {
  const res = await app.inject({
    method: "POST",
    url: "/api/technicians",
    headers: auth(token),
    payload: { fullName: `Tech ${tag}`, mobile: `0122${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`, technicianType: "EMPLOYEE", ...overrides },
  });
  expect(res.statusCode).toBe(201);
  return res.json() as { id: string; code: string; status: string };
}

/** Assign a technician to a READY_FOR_ASSIGNMENT work order. */
export async function assignTechnician(app: FastifyInstance, token: string, workOrderId: string, technicianId: string, overrides: Record<string, unknown> = {}) {
  return app.inject({
    method: "POST",
    url: `/api/work-orders/${workOrderId}/assignments`,
    headers: auth(token),
    payload: { technicianId, isPrimary: true, notes: "Assign from test", ...overrides },
  });
}

/** Creates a role + user with exactly the given permission codes; returns the user login. */
export async function createOpsUser(
  app: FastifyInstance,
  adminToken: string,
  label: string,
  permissionCodes: string[]
) {
  const roleCode = `OPS_${label.toUpperCase()}_${Date.now()}`;
  const role = await app.inject({
    method: "POST",
    url: "/api/roles",
    headers: auth(adminToken),
    payload: { code: roleCode, name: `Ops ${label}`, permissionCodes },
  });
  expect(role.statusCode).toBe(201);

  const email = `ops-${label}-${Date.now()}@test.local`;
  const created = await app.inject({
    method: "POST",
    url: "/api/users",
    headers: auth(adminToken),
    payload: { fullName: `Ops ${label}`, email, roleCodes: [roleCode] },
  });
  expect(created.statusCode).toBe(201);
  const tempPassword = created.json().tempPassword as string;

  const loginRes = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email, password: tempPassword } });
  expect(loginRes.statusCode).toBe(200);
  return { accessToken: loginRes.json().accessToken as string, email };
}

/** Create a work order already in IN_PROGRESS with a technician, fully through the API. */
export async function createInProgressWorkOrder(app: FastifyInstance, token: string, base: OpsBase, technicianId?: string) {
  const request = await createRequest(app, token, base);
  await approveRequest(app, token, request.id);
  const converted = await convertToWorkOrder(app, token, request.id, base);
  expect(converted.statusCode).toBe(201);
  const wo = converted.json();
  await releaseWorkOrder(app, token, wo.id);
  if (technicianId) {
    const assigned = await assignTechnician(app, token, wo.id, technicianId);
    expect(assigned.statusCode).toBe(201);
    const accepted = await app.inject({
      method: "POST",
      url: `/api/work-orders/${wo.id}/assignments/${assigned.json().assignment.id}/accept`,
      headers: auth(token),
      payload: { notes: "Accepted" },
    });
    expect(accepted.statusCode).toBe(200);
  }
  const started = await app.inject({
    method: "POST",
    url: `/api/work-orders/${wo.id}/events`,
    headers: auth(token),
    payload: { eventType: "WORK_STARTED", notes: "On site" },
  });
  expect(started.statusCode).toBe(201);
  expect(started.json().workOrder.status).toBe("IN_PROGRESS");
  return { request, wo };
}
