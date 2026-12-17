// ============================================================
// PART 04 - Module E (integration with PART 03, §9): billable
// execution gate, INSPECTION exemption, audited emergency exception,
// supplemental-quotation flow, urgent same-day scheduling, commercial
// request handoff + the zero-charge waiver.
// ============================================================
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeApp, loginAdmin, auth, login, createUserWithRoles } from "./helpers.js";
import { createCommercialBase, publishFixedPrice, serviceLine, type CommercialBase } from "./commercial-helpers.js";
import { createRequest } from "./ops-helpers.js";

let app: FastifyInstance;
let admin: Awaited<ReturnType<typeof loginAdmin>>;
let officer: { accessToken: string; user: { id: string } } | null = null;
let approver: { accessToken: string; user: { id: string } } | null = null;
let coordinator: { accessToken: string; user: { id: string } } | null = null;
let base: CommercialBase;
let technicianId: string;

/** Non-async on purpose: `headers: T()` must be a plain object. */
function T() {
  return auth(admin.accessToken);
}

beforeAll(async () => {
  app = await makeApp();
  admin = await loginAdmin(app);
  base = await createCommercialBase(app, admin.accessToken, "I01");
  await publishFixedPrice(app, admin.accessToken, base.serviceId, "300");
  const tech = await app.inject({
    method: "POST",
    url: "/api/technicians",
    headers: T(),
    payload: { code: `TEC_I01_${Date.now()}`, fullName: "Integration Tech", mobile: "01011223344", technicianType: "EMPLOYEE" },
  });
  expect(tech.statusCode).toBe(201);
  technicianId = tech.json().id;
  const officerUser = await createUserWithRoles(app, admin.accessToken, {
    fullName: "Integration Officer",
    email: `officer-i01-${Date.now()}@test.local`,
    roleCodes: ["COMMERCIAL_OFFICER"],
  });
  officer = await login(app, officerUser.email, officerUser.tempPassword!);
  // dedicated internal approver (four-eyes: never the creator) with a
  // bespoke test role - NOT the SUPER_ADMIN system role (PART 01's
  // last-super-admin protection assumes a single SUPER_ADMIN user)
  const approverRole = await app.prisma.role.create({
    data: {
      tenantId: (await app.prisma.tenant.findFirstOrThrow({ where: { isDefault: true } })).id,
      code: `I01_APPROVER_${Date.now()}`,
      name: "Integration Approver (test)",
      description: "Internal-approval test role",
    },
  });
  const approvePerms = await app.prisma.permission.findMany({
    where: { code: { in: ["quotations.approve_internal", "quotations.view", "quotations.convert"] } },
  });
  await app.prisma.rolePermission.createMany({
    data: approvePerms.map((perm) => ({ roleId: approverRole.id, permissionId: perm.id })),
  });
  const approverUser = await app.prisma.user.create({
    data: {
      tenantId: approverRole.tenantId,
      email: `approver-i01-${Date.now()}@test.local`,
      passwordHash: await (await import("bcryptjs")).hash("Approver@123!", 10),
      fullName: "Integration Approver",
      roles: { create: [{ roleId: approverRole.id }] },
    },
  });
  approver = await login(app, approverUser.email, "Approver@123!");
  // ADMIN role: has execution.update but deliberately NOT
  // work_orders.execute_without_approval (PART 04 §13)
  const coordinatorUser = await createUserWithRoles(app, admin.accessToken, {
    fullName: "Integration Coordinator",
    email: `coordinator-i01-${Date.now()}@test.local`,
    roleCodes: ["ADMIN"],
  });
  coordinator = await login(app, coordinatorUser.email, coordinatorUser.tempPassword!);
});
afterAll(async () => { await app.close(); });

function quotationPayload(overrides: Record<string, unknown> = {}) {
  return {
    customerId: base.customerId,
    propertyId: base.propertyId,
    categoryId: base.categoryId,
    serviceId: base.serviceId,
    priority: "NORMAL",
    currency: "EGP",
    lines: [serviceLine(base.serviceId)],
    ...overrides,
  };
}

/** Create a standalone WO and drive it to ACCEPTED_BY_TECHNICIAN. */
async function standaloneWorkOrder(overrides: Record<string, unknown> = {}) {
  const created = await app.inject({
    method: "POST",
    url: "/api/work-orders",
    headers: T(),
    payload: {
      standaloneReason: "PART 04 integration gate scenario",
      customerId: base.customerId,
      propertyId: base.propertyId,
      categoryId: base.categoryId,
      workOrderType: "CORRECTIVE_MAINTENANCE",
      jobDescription: "Gate scenario work",
      ...overrides,
    },
  });
  expect(created.statusCode).toBe(201);
  const wo = created.json();
  for (const status of ["PENDING_APPROVAL", "APPROVED", "READY_FOR_ASSIGNMENT"]) {
    const res = await app.inject({
      method: "POST",
      url: `/api/work-orders/${wo.id}/transition`,
      headers: T(),
      payload: { status },
    });
    expect(res.statusCode).toBe(200);
  }
  const assigned = await app.inject({
    method: "POST",
    url: `/api/work-orders/${wo.id}/assignments`,
    headers: T(),
    payload: { technicianId, expectedDurationMinutes: 120 },
  });
  expect(assigned.statusCode).toBe(201);
  const accepted = await app.inject({
    method: "POST",
    url: `/api/work-orders/${wo.id}/assignments/${assigned.json().assignment.id}/accept`,
    headers: T(),
    payload: {},
  });
  expect(accepted.statusCode).toBe(200);
  return wo;
}

/** Full quotation approval cycle ending at CUSTOMER_APPROVED. */
async function approveQuotation(quotationId: string) {
  const submit = await app.inject({ method: "POST", url: `/api/quotations/${quotationId}/submit-internal`, headers: T() });
  expect(submit.statusCode).toBe(200);
  const approve = await app.inject({
    method: "POST",
    url: `/api/quotations/${quotationId}/approve-internal`,
    headers: auth(approver!.accessToken),
    payload: { approve: true },
  });
  expect(approve.statusCode).toBe(200);
  const send = await app.inject({ method: "POST", url: `/api/quotations/${quotationId}/send`, headers: T() });
  expect(send.statusCode).toBe(200);
  const decided = await app.inject({
    method: "POST",
    url: `/api/quotations/${quotationId}/decision`,
    headers: T(),
    payload: { decision: "APPROVED", channel: "PHONE", contactName: "Mr. Ahmed" },
  });
  expect(decided.statusCode).toBe(200);
}

describe("PART 04 Module E - PART 03 integration (§9)", () => {
  it("blocks WORK_STARTED while the linked quotation is not customer-approved", async () => {
    const wo = await standaloneWorkOrder();
    // link an unapproved (DRAFT) quotation to the work order
    const quotation = await app.inject({
      method: "POST",
      url: "/api/quotations",
      headers: T(),
      payload: quotationPayload({ workOrderId: wo.id }),
    });
    expect(quotation.statusCode).toBe(201);

    const started = await app.inject({
      method: "POST",
      url: `/api/work-orders/${wo.id}/events`,
      headers: T(),
      payload: { eventType: "WORK_STARTED" },
    });
    expect(started.statusCode).toBe(409);
    expect(started.json().error.code).toBe("QUOTATION_APPROVAL_REQUIRED");

    // the WO is still ACCEPTED_BY_TECHNICIAN (no silent side effects)
    const detail = await app.inject({ method: "GET", url: `/api/work-orders/${wo.id}`, headers: T() });
    expect(detail.json().status).toBe("ACCEPTED_BY_TECHNICIAN");

    // approving the quotation unblocks execution
    await approveQuotation(quotation.json().id);
    const startedAgain = await app.inject({
      method: "POST",
      url: `/api/work-orders/${wo.id}/events`,
      headers: T(),
      payload: { eventType: "WORK_STARTED" },
    });
    expect(startedAgain.statusCode).toBe(201);
    expect(startedAgain.json().workOrder.status).toBe("IN_PROGRESS");
  });

  it("INSPECTION work orders are exempt from the gate (covered by the fee)", async () => {
    const wo = await standaloneWorkOrder({ workOrderType: "INSPECTION", jobDescription: "Inspection visit" });
    const quotation = await app.inject({
      method: "POST",
      url: "/api/quotations",
      headers: T(),
      payload: quotationPayload({ workOrderId: wo.id }),
    });
    expect(quotation.statusCode).toBe(201);

    const started = await app.inject({
      method: "POST",
      url: `/api/work-orders/${wo.id}/events`,
      headers: T(),
      payload: { eventType: "WORK_STARTED" },
    });
    expect(started.statusCode).toBe(201);
    expect(started.json().workOrder.status).toBe("IN_PROGRESS");
  });

  it("EMERGENCY exception: permission + mandatory reason + audited flag + dashboard listing", async () => {
    const wo = await standaloneWorkOrder({ priority: "EMERGENCY" });
    const quotation = await app.inject({
      method: "POST",
      url: "/api/quotations",
      headers: T(),
      payload: quotationPayload({ workOrderId: wo.id, priority: "EMERGENCY" }),
    });
    expect(quotation.statusCode).toBe(201);

    // the ADMIN-role coordinator holds execution.update but NOT
    // work_orders.execute_without_approval -> the gate rejects (409)
    const byCoordinator = await app.inject({
      method: "POST",
      url: `/api/work-orders/${wo.id}/events`,
      headers: auth(coordinator!.accessToken),
      payload: { eventType: "WORK_STARTED", executeWithoutApprovalReason: "burst pipe" },
    });
    expect(byCoordinator.statusCode).toBe(409);
    expect(byCoordinator.json().error.code).toBe("QUOTATION_APPROVAL_REQUIRED");

    // admin without a reason -> 409
    const noReason = await app.inject({
      method: "POST",
      url: `/api/work-orders/${wo.id}/events`,
      headers: T(),
      payload: { eventType: "WORK_STARTED" },
    });
    expect(noReason.statusCode).toBe(409);
    expect(noReason.json().error.code).toBe("QUOTATION_APPROVAL_REQUIRED");

    // authorized exception proceeds and is flagged + audited
    const exception = await app.inject({
      method: "POST",
      url: `/api/work-orders/${wo.id}/events`,
      headers: T(),
      payload: { eventType: "WORK_STARTED", executeWithoutApprovalReason: "Flooding risk - immediate action required" },
    });
    expect(exception.statusCode).toBe(201);

    const row = await app.prisma.workOrder.findUniqueOrThrow({ where: { id: wo.id } });
    expect(row.executedWithoutApproval).toBe(true);
    expect(row.executedWithoutApprovalReason).toBe("Flooding risk - immediate action required");

    const audit = await app.prisma.auditLog.findFirst({
      where: { module: "execution", action: "EVENT_WORK_STARTED", entityId: exception.json().event.id },
    });
    expect((audit!.after as Record<string, unknown>).executedWithoutApproval).toBe(true);

    // the dashboard lists the unapproved executed job
    const dashboard = await app.inject({ method: "GET", url: "/api/dashboard/commercial", headers: T() });
    expect(dashboard.statusCode).toBe(200);
    const listed = (dashboard.json().unapprovedExecutedJobs as { workOrderNumber: string }[]).find(
      (j) => j.workOrderNumber === wo.workOrderNumber
    );
    expect(listed).toBeDefined();
  });

  it("supplemental quotation for ADDITIONAL_WORK_REQUIRED blocks completion until decided", async () => {
    const wo = await standaloneWorkOrder();
    const quotation = await app.inject({
      method: "POST",
      url: "/api/quotations",
      headers: T(),
      payload: quotationPayload({ workOrderId: wo.id }),
    });
    await approveQuotation(quotation.json().id);
    await app.inject({
      method: "POST",
      url: `/api/quotations/${quotation.json().id}/convert`,
      headers: T(),
      payload: { workOrderId: wo.id, workOrderType: "CORRECTIVE_MAINTENANCE" },
    });
    await app.inject({
      method: "POST",
      url: `/api/work-orders/${wo.id}/events`,
      headers: T(),
      payload: { eventType: "WORK_STARTED" },
    });

    const additional = await app.inject({
      method: "POST",
      url: `/api/work-orders/${wo.id}/events`,
      headers: T(),
      payload: { eventType: "ADDITIONAL_WORK_REQUIRED", notes: "Condenser also needs replacement" },
    });
    expect(additional.statusCode).toBe(201);
    const flagged = await app.prisma.workOrder.findUniqueOrThrow({ where: { id: wo.id } });
    expect(flagged.supplementalRequired).toBe(true);

    // completion blocked while the supplemental quotation is undecided
    const completion = await app.inject({
      method: "POST",
      url: `/api/work-orders/${wo.id}/completion`,
      headers: T(),
      payload: { workPerformed: "Partial repair" },
    });
    expect(completion.statusCode).toBe(409);
    expect(completion.json().error.code).toBe("SUPPLEMENTAL_QUOTATION_PENDING");

    // create + approve the supplemental quotation
    const supplemental = await app.inject({
      method: "POST",
      url: "/api/quotations",
      headers: T(),
      payload: quotationPayload({
        addendumOfWorkOrderId: wo.id,
        lines: [serviceLine(base.serviceId, { description: "Condenser replacement", quantity: "1" })],
      }),
    });
    if (supplemental.statusCode !== 201) console.log("SUPPL-DEBUG:", supplemental.statusCode, String(supplemental.body).slice(0, 400));
    expect(supplemental.statusCode).toBe(201);
    await approveQuotation(supplemental.json().id);

    // the flag cleared and completion now passes
    const cleared = await app.prisma.workOrder.findUniqueOrThrow({ where: { id: wo.id } });
    expect(cleared.supplementalRequired).toBe(false);

    // complete the category checklist (PART 03 §10 template)
    const templates = await app.inject({
      method: "GET",
      url: `/api/completion-checklists?categoryId=${base.categoryId}`,
      headers: T(),
    });
    const checklist = (templates.json().items as { id: string }[]).map((i) => ({ id: i.id, checked: true, note: "" }));
    const done = await app.inject({
      method: "POST",
      url: `/api/work-orders/${wo.id}/completion`,
      headers: T(),
      payload: { workPerformed: "Full repair including condenser", checklist },
    });
    expect(done.statusCode).toBe(201);
  });

  it("urgent same-day scheduling is enforced when billing.enforceUrgentSameDay is on", async () => {
    const tenant = await app.prisma.tenant.findFirstOrThrow({ where: { isDefault: true } });
    const billingRow = await app.prisma.setting.findUniqueOrThrow({
      where: { tenantId_module_key: { tenantId: tenant.id, module: "pricing", key: "billing" } },
    });
    await app.prisma.setting.update({
      where: { id: billingRow.id },
      data: { value: { ...(billingRow.value as Record<string, unknown>), enforceUrgentSameDay: true } },
    });

    const wo = await standaloneWorkOrder({ priority: "URGENT" });
    const quotation = await app.inject({
      method: "POST",
      url: "/api/quotations",
      headers: T(),
      payload: quotationPayload({ workOrderId: wo.id, priority: "URGENT", scheduledFor: new Date().toISOString() }),
    });
    expect(quotation.statusCode).toBe(201);
    await approveQuotation(quotation.json().id);
    await app.inject({ method: "POST", url: `/api/quotations/${quotation.json().id}/convert`, headers: T(), payload: { workOrderId: wo.id } });

    // scheduling tomorrow is rejected for an urgent same-day job
    const tomorrow = new Date(Date.now() + 86_400_000);
    tomorrow.setUTCHours(10, 0, 0, 0);
    const dayAfter = new Date(tomorrow.getTime() + 86_400_000);
    const wrong = await app.inject({
      method: "POST",
      url: `/api/scheduling/work-orders/${wo.id}/slots`,
      headers: T(),
      payload: { scheduledStart: tomorrow.toISOString(), scheduledEnd: dayAfter.toISOString() },
    });
    expect(wrong.statusCode).toBe(409);
    expect(wrong.json().error.code).toBe("URGENT_SAME_DAY_REQUIRED");

    // scheduling today works
    const soon = new Date(Date.now() + 3_600_000);
    const right = await app.inject({
      method: "POST",
      url: `/api/scheduling/work-orders/${wo.id}/slots`,
      headers: T(),
      payload: { scheduledStart: soon.toISOString(), scheduledEnd: new Date(soon.getTime() + 7_200_000).toISOString() },
    });
    expect(right.statusCode).toBe(201);

    // restore the default (warn-only) for the remaining suites
    await app.prisma.setting.update({
      where: { id: billingRow.id },
      data: { value: { ...(billingRow.value as Record<string, unknown>), enforceUrgentSameDay: false } },
    });
  });

  it("commercial handoff: PENDING_COMMERCIAL_APPROVAL -> APPROVED_FOR_EXECUTION via waiver (quotations.waive + reason)", async () => {
    const request = await createRequest(app, admin.accessToken, base);
    for (const status of ["UNDER_REVIEW", "PENDING_COMMERCIAL_APPROVAL"]) {
      await app.inject({
        method: "POST",
        url: `/api/service-requests/${request.id}/transition`,
        headers: T(),
        payload: { status },
      });
    }

    // no approved quotation: the move is refused without the waiver
    const blocked = await app.inject({
      method: "POST",
      url: `/api/service-requests/${request.id}/transition`,
      headers: T(),
      payload: { status: "APPROVED_FOR_EXECUTION" },
    });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().error.code).toBe("QUOTATION_APPROVAL_REQUIRED");

    // officer holds neither quotations.waive nor the right transition
    // permission -> rejected
    const byOfficer = await app.inject({
      method: "POST",
      url: `/api/service-requests/${request.id}/transition`,
      headers: auth(officer!.accessToken),
      payload: { status: "APPROVED_FOR_EXECUTION", reason: "Free warranty work" },
    });
    expect(byOfficer.statusCode).toBe(403);

    // zero-charge waiver: admin (SUPER_ADMIN) + reason
    const waived = await app.inject({
      method: "POST",
      url: `/api/service-requests/${request.id}/transition`,
      headers: T(),
      payload: { status: "APPROVED_FOR_EXECUTION", reason: "Warranty re-visit, no charge (QUO waived)" },
    });
    expect(waived.statusCode).toBe(200);
    expect(waived.json().status).toBe("APPROVED_FOR_EXECUTION");

    const audit = await app.prisma.auditLog.findFirst({
      where: { module: "service_requests", action: "REQUEST_COMMERCIALLY_APPROVED", entityId: request.id },
    });
    expect((audit!.after as Record<string, unknown>).commercialWaiver).toBe(true);
  });
});
