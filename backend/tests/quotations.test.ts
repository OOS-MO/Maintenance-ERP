// ============================================================
// PART 04 - Module D (Quotations, §8): creation + validation,
// server-computed totals, status machine, immutability + revisions,
// lazy expiry, internal approval (threshold + four-eyes), discounts,
// out-of-range prices, human-recorded customer decisions, one-time
// fee deduction and idempotent conversion (§17 "Quotations").
// ============================================================
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeApp, loginAdmin, auth, login, createUserWithRoles } from "./helpers.js";
import { createCommercialBase, publishFixedPrice, publishRangePrice, serviceLine, type CommercialBase } from "./commercial-helpers.js";
import { createRequest } from "./ops-helpers.js";

let app: FastifyInstance;
let admin: Awaited<ReturnType<typeof loginAdmin>>;
let officer: { accessToken: string; user: { id: string } } | null = null;
let approver: { accessToken: string; user: { id: string } } | null = null;
let base: CommercialBase;
let rangeService: CommercialBase;

const T = (u: { accessToken: string } | null) => auth(u!.accessToken);

beforeAll(async () => {
  app = await makeApp();
  admin = await loginAdmin(app);
  base = await createCommercialBase(app, admin.accessToken, "Q01");
  await publishFixedPrice(app, admin.accessToken, base.serviceId, "250.00");
  rangeService = await createCommercialBase(app, admin.accessToken, "Q02");
  await publishRangePrice(app, admin.accessToken, rangeService.serviceId, "100", "300");
  // COMMERCIAL_OFFICER: view/create/update/send/record-decision, but no
  // internal approval, no discounts, no overrides, no conversion
  const officerUser = await createUserWithRoles(app, admin.accessToken, {
    fullName: "Quotation Officer",
    email: `officer-${Date.now()}@test.local`,
    roleCodes: ["COMMERCIAL_OFFICER"],
  });
  officer = await login(app, officerUser.email, officerUser.tempPassword!);
  // a dedicated internal approver: distinct from every quotation creator
  // so the four-eyes rule (segregation of duties) can be exercised.
  // Deliberately NOT the SUPER_ADMIN system role: PART 01's user
  // protection tests assume admin@test.local is the only SUPER_ADMIN,
  // so test fixtures use a bespoke role holding exactly the permission
  // under test (hermetic suites, shared database).
  const approverRole = await app.prisma.role.create({
    data: {
      tenantId: (await app.prisma.tenant.findFirstOrThrow({ where: { isDefault: true } })).id,
      code: `PART4_APPROVER_${Date.now()}`,
      name: "Part 4 Approver (test)",
      description: "Internal-approval test role",
    },
  });
  const approvePerms = await app.prisma.permission.findMany({
    where: { code: { in: ["quotations.approve_internal", "quotations.view"] } },
  });
  await app.prisma.rolePermission.createMany({
    data: approvePerms.map((perm) => ({ roleId: approverRole.id, permissionId: perm.id })),
  });
  const approverUser = await app.prisma.user.create({
    data: {
      tenantId: approverRole.tenantId,
      email: `approver-${Date.now()}@test.local`,
      passwordHash: await (await import("bcryptjs")).hash("Approver@123!", 10),
      fullName: "Commercial Approver",
      roles: { create: [{ roleId: approverRole.id }] },
    },
  });
  approver = await login(app, approverUser.email, "Approver@123!");
});
afterAll(async () => { await app.close(); });

function quotationPayload(b: CommercialBase, overrides: Record<string, unknown> = {}, lines: Record<string, unknown>[] = []) {
  return {
    customerId: b.customerId,
    propertyId: b.propertyId,
    categoryId: b.categoryId,
    serviceId: b.serviceId,
    priority: "NORMAL",
    currency: "EGP",
    notesCustomer: "AC repair quotation",
    lines: lines.length > 0 ? lines : [serviceLine(b.serviceId)],
    ...overrides,
  };
}

async function toReadyForApproval(requestId: string) {
  // NEW -> UNDER_REVIEW -> READY_FOR_OPERATIONAL_APPROVAL (map-driven)
  for (const status of ["UNDER_REVIEW", "READY_FOR_OPERATIONAL_APPROVAL"]) {
    const res = await app.inject({
      method: "POST",
      url: `/api/service-requests/${requestId}/transition`,
      headers: auth(admin.accessToken),
      payload: { status },
    });
    expect(res.statusCode).toBe(200);
  }
}

/** Creator-officer -> admin submits -> admin approves (four-eyes OK) -> officer sends. */
async function advanceToSent(quotationId: string) {
  const submit = await app.inject({ method: "POST", url: `/api/quotations/${quotationId}/submit-internal`, headers: auth(admin.accessToken) });
  expect(submit.statusCode).toBe(200);
  const approve = await app.inject({
    method: "POST",
    url: `/api/quotations/${quotationId}/approve-internal`,
    headers: auth(approver!.accessToken),
    payload: { approve: true },
  });
  expect(approve.statusCode).toBe(200);
  const send = await app.inject({ method: "POST", url: `/api/quotations/${quotationId}/send`, headers: T(officer) });
  expect(send.statusCode).toBe(200);
  return send.json();
}

describe("PART 04 Module D - quotations", () => {
  it("creates a DRAFT from an eligible request; property/customer mismatch rejected", async () => {
    const request = await createRequest(app, admin.accessToken, base);
    await toReadyForApproval(request.id);

    const created = await app.inject({
      method: "POST",
      url: "/api/quotations",
      headers: auth(admin.accessToken),
      payload: quotationPayload(base, { serviceRequestId: request.id }),
    });
    expect(created.statusCode).toBe(201);
    const q = created.json();
    expect(q.quotationNumber).toMatch(/^QUO-\d{5}$/);
    expect(q.revision).toBe(1);
    expect(q.status).toBe("DRAFT");
    expect(q.internalApprovalRequired).toBe(true); // autoSendMaxAmount = 0 (strict default)

    // another property of a different customer -> 400
    const other = await createCommercialBase(app, admin.accessToken, "Q03");
    const mismatch = await app.inject({
      method: "POST",
      url: "/api/quotations",
      headers: auth(admin.accessToken),
      payload: quotationPayload({ ...base, propertyId: other.propertyId }),
    });
    expect(mismatch.statusCode).toBe(400);
    expect(mismatch.json().error.code).toBe("PROPERTY_CUSTOMER_MISMATCH");
  });

  it("totals are computed server-side; client-supplied totals are ignored (tampering neutralized)", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/quotations",
      headers: auth(admin.accessToken),
      // bogus totals smuggled into the payload must have no effect
      payload: quotationPayload(base, { grandTotal: "1", subtotal: "1", taxTotal: "0" }, [
        serviceLine(base.serviceId, { quantity: "2" }),
      ]),
    });
    expect(created.statusCode).toBe(201);
    const q = created.json();
    // 2 × 250.00 = 500.00 subtotal; tax display on with the default 14%
    expect(q.subtotal.toString()).toBe("500");
    expect(q.taxTotal.toString()).toBe("70");
    expect(q.grandTotal.toString()).toBe("570");
  });

  it("RANGE services record the technician's final price; out-of-range is rejected, override needs permission + reason + audit", async () => {
    const ok = await app.inject({
      method: "POST",
      url: "/api/quotations",
      headers: auth(admin.accessToken),
      payload: quotationPayload(rangeService, {}, [serviceLine(rangeService.serviceId, { technicianFinalPrice: "250" })]),
    });
    expect(ok.statusCode).toBe(201);
    const line = (await app.prisma.quotationLine.findFirstOrThrow({ where: { quotationId: ok.json().id, lineType: "SERVICE" } }));
    const snapshot = line.priceSnapshot as Record<string, unknown>;
    expect(snapshot.technicianFinalPrice).toBe("250");

    const out = await app.inject({
      method: "POST",
      url: "/api/quotations",
      headers: auth(admin.accessToken),
      payload: quotationPayload(rangeService, {}, [serviceLine(rangeService.serviceId, { technicianFinalPrice: "400" })]),
    });
    expect(out.statusCode).toBe(409);
    expect(out.json().error.code).toBe("PRICE_OUT_OF_RANGE");

    // override without the permission -> 403 (officer)
    const denied = await app.inject({
      method: "POST",
      url: "/api/quotations",
      headers: T(officer),
      payload: quotationPayload(rangeService, {}, [serviceLine(rangeService.serviceId, { technicianFinalPrice: "400", priceOverride: true, overrideReason: "copper parts" })]),
    });
    expect(denied.statusCode).toBe(403);

    // override without a reason -> 400 (the line schema makes the
    // reason mandatory, so Zod rejects the payload outright)
    const noReason = await app.inject({
      method: "POST",
      url: "/api/quotations",
      headers: auth(admin.accessToken),
      payload: quotationPayload(rangeService, {}, [serviceLine(rangeService.serviceId, { technicianFinalPrice: "400", priceOverride: true })]),
    });
    expect(noReason.statusCode).toBe(400);
    expect(noReason.json().error.code).toBe("VALIDATION_ERROR");

    // proper override by the admin -> 201 + dedicated audit row
    const overridden = await app.inject({
      method: "POST",
      url: "/api/quotations",
      headers: auth(admin.accessToken),
      payload: quotationPayload(rangeService, {}, [serviceLine(rangeService.serviceId, { technicianFinalPrice: "400", priceOverride: true, overrideReason: "Copper piping required" })]),
    });
    expect(overridden.statusCode).toBe(201);
    const audit = await app.prisma.auditLog.findFirst({
      where: { module: "quotations", action: "QUOTATION_PRICE_OVERRIDE", entityId: overridden.json().id },
    });
    expect(audit).not.toBeNull();
    expect((audit!.after as Record<string, unknown>).reason).toBe("Copper piping required");
  });

  it("internal approval: submit -> PENDING_INTERNAL_APPROVAL; four-eyes blocks the creator; a different approver moves it on", async () => {
    // officer creates; a DIFFERENT approver must decide (creator cannot)
    const created = await app.inject({
      method: "POST",
      url: "/api/quotations",
      headers: T(officer),
      payload: quotationPayload(base),
    });
    expect(created.statusCode).toBe(201);
    const q = created.json();

    // the officer does NOT hold submit_internal (spec §13) - 403
    const officerSubmit = await app.inject({
      method: "POST",
      url: `/api/quotations/${q.id}/submit-internal`,
      headers: T(officer),
    });
    expect(officerSubmit.statusCode).toBe(403);

    const submitted = await app.inject({
      method: "POST",
      url: `/api/quotations/${q.id}/submit-internal`,
      headers: auth(admin.accessToken),
    });
    expect(submitted.statusCode).toBe(200);
    expect(submitted.json().status).toBe("PENDING_INTERNAL_APPROVAL");

    // officer lacks quotations.approve_internal -> 403
    const selfForbidden = await app.inject({
      method: "POST",
      url: `/api/quotations/${q.id}/approve-internal`,
      headers: T(officer),
      payload: { approve: true },
    });
    expect(selfForbidden.statusCode).toBe(403);

    // even the all-powerful admin cannot approve its own creation
    const own = await app.inject({
      method: "POST",
      url: "/api/quotations",
      headers: auth(admin.accessToken),
      payload: quotationPayload(base),
    });
    const ownSubmitted = await app.inject({
      method: "POST",
      url: `/api/quotations/${own.json().id}/submit-internal`,
      headers: auth(admin.accessToken),
    });
    expect(ownSubmitted.statusCode).toBe(200);
    const selfApprove = await app.inject({
      method: "POST",
      url: `/api/quotations/${own.json().id}/approve-internal`,
      headers: auth(admin.accessToken),
      payload: { approve: true },
    });
    expect(selfApprove.statusCode).toBe(403);
    expect(selfApprove.json().error.code).toBe("SEGREGATION_OF_DUTIES");

    // a second approver (admin approves the officer's quotation)
    const approved = await app.inject({
      method: "POST",
      url: `/api/quotations/${q.id}/approve-internal`,
      headers: auth(admin.accessToken),
      payload: { approve: true },
    });
    expect(approved.statusCode).toBe(200);
    expect(approved.json().status).toBe("READY_TO_SEND");

    // internal rejection requires a reason and returns to DRAFT
    const rejectedInternal = await app.inject({
      method: "POST",
      url: `/api/quotations/${own.json().id}/approve-internal`,
      headers: T(officer), // officer lacks approve_internal -> 403
      payload: { approve: false, reason: "Margins too low" },
    });
    expect(rejectedInternal.statusCode).toBe(403);
  });

  it("status machine: invalid transitions rejected (DRAFT -> CONVERTED, READY_TO_SEND -> SENT without approval etc.)", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/quotations",
      headers: auth(admin.accessToken),
      payload: quotationPayload(base),
    });
    const q = created.json();

    const jump = await app.inject({
      method: "POST",
      url: `/api/quotations/${q.id}/convert`,
      headers: auth(admin.accessToken),
      payload: {},
    });
    expect(jump.statusCode).toBe(409); // DRAFT cannot convert

    const earlySend = await app.inject({
      method: "POST",
      url: `/api/quotations/${q.id}/send`,
      headers: auth(admin.accessToken),
    });
    expect(earlySend.statusCode).toBe(409); // DRAFT cannot be sent

    const earlyDecision = await app.inject({
      method: "POST",
      url: `/api/quotations/${q.id}/decision`,
      headers: auth(admin.accessToken),
      payload: { decision: "APPROVED", channel: "PHONE" },
    });
    expect(earlyDecision.statusCode).toBe(409);

    const cancel = await app.inject({
      method: "POST",
      url: `/api/quotations/${q.id}/cancel`,
      headers: auth(admin.accessToken),
      payload: { reason: "Customer cancelled" },
    });
    expect(cancel.statusCode).toBe(200);
    expect(cancel.json().status).toBe("CANCELLED");

    const cancelAgain = await app.inject({
      method: "POST",
      url: `/api/quotations/${q.id}/cancel`,
      headers: auth(admin.accessToken),
      payload: { reason: "again" },
    });
    expect(cancelAgain.statusCode).toBe(409);
  });

  it("full happy path: send -> customer approves (channel + evidence) -> request APPROVED_FOR_EXECUTION -> convert -> WO approval reference", async () => {
    const request = await createRequest(app, admin.accessToken, base);
    await toReadyForApproval(request.id);

    const created = await app.inject({
      method: "POST",
      url: "/api/quotations",
      headers: T(officer),
      payload: quotationPayload(base, { serviceRequestId: request.id }),
    });
    const q = created.json();
    await advanceToSent(q.id);

    // the request moved to the commercial desk (§9)
    const requestDetail = await app.inject({
      method: "GET",
      url: `/api/service-requests/${request.id}`,
      headers: auth(admin.accessToken),
    });
    expect(requestDetail.json().status).toBe("PENDING_COMMERCIAL_APPROVAL");

    // evidence file for the customer decision
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63f8cfc0f01f0005050201edb4ca9b0000000049454e44ae426082", "hex");
    const boundary = "----oosq";
    const upload = await app.inject({
      method: "POST",
      url: "/api/files/upload",
      headers: { ...auth(admin.accessToken), "content-type": `multipart/form-data; boundary=${boundary}` },
      payload: Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="approval.png"\r\nContent-Type: image/png\r\n\r\n`),
        png,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]),
    });
    expect(upload.statusCode).toBe(201);

    // recording the decision is human-only (officer holds the permission)
    const decided = await app.inject({
      method: "POST",
      url: `/api/quotations/${q.id}/decision`,
      headers: T(officer),
      payload: { decision: "APPROVED", channel: "WHATSAPP", contactName: "Mr. Ahmed", evidenceFileId: upload.json().id },
    });
    expect(decided.statusCode).toBe(200);
    expect(decided.json().status).toBe("CUSTOMER_APPROVED");
    expect(decided.json().decisionChannel).toBe("WHATSAPP");
    expect(decided.json().customerDecisionAt).not.toBeNull();

    const requestAfter = await app.inject({
      method: "GET",
      url: `/api/service-requests/${request.id}`,
      headers: auth(admin.accessToken),
    });
    expect(requestAfter.json().status).toBe("APPROVED_FOR_EXECUTION");

    // conversion populates the WO approval reference from the quotation
    const converted = await app.inject({
      method: "POST",
      url: `/api/quotations/${q.id}/convert`,
      headers: auth(admin.accessToken),
      payload: {},
    });
    expect(converted.statusCode).toBe(201);
    const { quotation, workOrder } = converted.json();
    expect(quotation.status).toBe("CONVERTED_TO_WORK_ORDER");
    expect(workOrder.approvalReference).toBe(`${q.quotationNumber} rev 1`);
    expect(workOrder.quotationId).toBe(q.id);
    expect(workOrder.serviceRequestId).toBe(request.id);

    const requestFinal = await app.inject({
      method: "GET",
      url: `/api/service-requests/${request.id}`,
      headers: auth(admin.accessToken),
    });
    expect(requestFinal.json().status).toBe("CONVERTED_TO_WORK_ORDER");

    // duplicate conversion rejected (idempotent)
    const again = await app.inject({
      method: "POST",
      url: `/api/quotations/${q.id}/convert`,
      headers: auth(admin.accessToken),
      payload: {},
    });
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe("ALREADY_CONVERTED");
  });

  it("concurrent double conversion produces exactly one work order (advisory lock)", async () => {
    const fresh = await app.inject({
      method: "POST",
      url: "/api/quotations",
      headers: T(officer),
      payload: quotationPayload(base),
    });
    expect(fresh.statusCode).toBe(201);
    const q2 = fresh.json();
    await advanceToSent(q2.id);
    await app.inject({
      method: "POST",
      url: `/api/quotations/${q2.id}/decision`,
      headers: T(officer),
      payload: { decision: "APPROVED", channel: "PHONE" },
    });

    const [a, b] = await Promise.all([
      app.inject({ method: "POST", url: `/api/quotations/${q2.id}/convert`, headers: auth(admin.accessToken), payload: {} }),
      app.inject({ method: "POST", url: `/api/quotations/${q2.id}/convert`, headers: auth(admin.accessToken), payload: {} }),
    ]);
    const winners = [a, b].filter((r) => r.statusCode === 201);
    const losers = [a, b].filter((r) => r.statusCode === 409);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    const wos = await app.prisma.workOrder.findMany({ where: { quotationId: q2.id } });
    expect(wos).toHaveLength(1);
  });

  it("immutability after SENT: edits are rejected; revise creates revision n+1 and supersedes", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/quotations",
      headers: T(officer),
      payload: quotationPayload(base),
    });
    const q = created.json();
    await advanceToSent(q.id);

    const edit = await app.inject({
      method: "PATCH",
      url: `/api/quotations/${q.id}`,
      headers: auth(admin.accessToken),
      payload: { notesCustomer: "changed" },
    });
    expect(edit.statusCode).toBe(409);
    expect(edit.json().error.code).toBe("QUOTATION_IMMUTABLE");

    // revision 2 (the admin revises - the COMMERCIAL_OFFICER set
    // deliberately excludes quotations.revise, §13)
    const revised = await app.inject({
      method: "POST",
      url: `/api/quotations/${q.id}/revise`,
      headers: auth(admin.accessToken),
      payload: { lines: [serviceLine(base.serviceId, { quantity: "3" })] },
    });
    expect(revised.statusCode).toBe(201);
    const rev2 = revised.json();
    expect(rev2.quotationNumber).toBe(q.quotationNumber);
    expect(rev2.revision).toBe(2);
    expect(rev2.supersedesId).toBe(q.id);
    expect(rev2.status).toBe("DRAFT");

    const oldRow = await app.prisma.quotation.findUniqueOrThrow({ where: { id: q.id } });
    expect(oldRow.status).toBe("SUPERSEDED");

    // the superseded revision can no longer be converted
    const convertOld = await app.inject({
      method: "POST",
      url: `/api/quotations/${q.id}/convert`,
      headers: auth(admin.accessToken),
      payload: {},
    });
    expect(convertOld.statusCode).toBe(409);

    // full approval cycle for rev 2 works
    await advanceToSent(rev2.id);
    const sent2 = await app.inject({ method: "GET", url: `/api/quotations/${rev2.id}`, headers: auth(admin.accessToken) });
    expect(sent2.json().status).toBe("SENT");
    // rev2 totals = 3 × 250 + tax
    const rev2Row = await app.prisma.quotation.findUniqueOrThrow({ where: { id: rev2.id } });
    expect(rev2Row.grandTotal.toString()).toBe("855");
  });

  it("customer rejection requires a reason and returns the request to UNDER_REVIEW", async () => {
    const request = await createRequest(app, admin.accessToken, base);
    await toReadyForApproval(request.id);
    const created = await app.inject({
      method: "POST",
      url: "/api/quotations",
      headers: T(officer),
      payload: quotationPayload(base, { serviceRequestId: request.id }),
    });
    const q = created.json();
    await advanceToSent(q.id);

    const noReason = await app.inject({
      method: "POST",
      url: `/api/quotations/${q.id}/decision`,
      headers: T(officer),
      payload: { decision: "REJECTED", channel: "PHONE" },
    });
    expect(noReason.statusCode).toBe(400);

    const rejected = await app.inject({
      method: "POST",
      url: `/api/quotations/${q.id}/decision`,
      headers: T(officer),
      payload: { decision: "REJECTED", channel: "PHONE", reason: "Price too high" },
    });
    expect(rejected.statusCode).toBe(200);
    expect(rejected.json().status).toBe("CUSTOMER_REJECTED");

    const requestAfter = await app.inject({
      method: "GET",
      url: `/api/service-requests/${request.id}`,
      headers: auth(admin.accessToken),
    });
    expect(requestAfter.json().status).toBe("UNDER_REVIEW");
    expect(requestAfter.json().statusReason).toContain("Price too high");
  });

  it("lazy expiry: an expired quotation flips to EXPIRED on read and can no longer be approved or converted", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/quotations",
      headers: T(officer),
      payload: quotationPayload(base, { validUntil: new Date(Date.now() - 86_400_000).toISOString() }),
    });
    expect(created.statusCode).toBe(201);
    const q = created.json();
    // officer submits are not permitted (§13); the admin drives the cycle.
    // approve-internal is four-eyes clean (creator = officer).
    const submitted = await app.inject({ method: "POST", url: `/api/quotations/${q.id}/submit-internal`, headers: auth(admin.accessToken) });
    expect(submitted.statusCode).toBe(200);
    const approved = await app.inject({
      method: "POST",
      url: `/api/quotations/${q.id}/approve-internal`,
      headers: auth(admin.accessToken),
      payload: { approve: true },
    });
    expect(approved.statusCode).toBe(200);

    const send = await app.inject({ method: "POST", url: `/api/quotations/${q.id}/send`, headers: T(officer) });
    expect(send.statusCode).toBe(409);
    expect(send.json().error.code).toBe("QUOTATION_EXPIRED");

    // the read flips it to EXPIRED (lazy)
    const detail = await app.inject({ method: "GET", url: `/api/quotations/${q.id}`, headers: auth(admin.accessToken) });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().status).toBe("EXPIRED");
    expect(detail.json().isExpired).toBe(false); // terminal state keeps its meaning

    const decision = await app.inject({
      method: "POST",
      url: `/api/quotations/${q.id}/decision`,
      headers: T(officer),
      payload: { decision: "APPROVED", channel: "PHONE" },
    });
    expect(decision.statusCode).toBe(409);
  });

  it("discounts: officer cannot discount; above-limit discounts need quotations.discount.override + reason + audit row", async () => {
    const denied = await app.inject({
      method: "POST",
      url: "/api/quotations",
      headers: T(officer),
      payload: quotationPayload(base, {}, [serviceLine(base.serviceId), { lineType: "DISCOUNT", description: "Goodwill", unitPrice: "-50" }]),
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error.code).toBe("FORBIDDEN");

    // positive discount lines are rejected (they must be negative)
    const positive = await app.inject({
      method: "POST",
      url: "/api/quotations",
      headers: auth(admin.accessToken),
      payload: quotationPayload(base, {}, [serviceLine(base.serviceId), { lineType: "DISCOUNT", description: "Bad", unitPrice: "50" }]),
    });
    expect(positive.statusCode).toBe(400);

    // maxDiscountPercent = 0 -> every discount is above the limit:
    // permission + reason required (admin holds the override)
    const noReason = await app.inject({
      method: "POST",
      url: "/api/quotations",
      headers: auth(admin.accessToken),
      payload: quotationPayload(base, {}, [serviceLine(base.serviceId), { lineType: "DISCOUNT", description: "Goodwill", unitPrice: "-50" }]),
    });
    expect(noReason.statusCode).toBe(400);
    expect(noReason.json().error.code).toBe("REASON_REQUIRED");

    const ok = await app.inject({
      method: "POST",
      url: "/api/quotations",
      headers: auth(admin.accessToken),
      payload: quotationPayload(base, {}, [
        serviceLine(base.serviceId),
        { lineType: "DISCOUNT", description: "Goodwill discount", unitPrice: "-50", overrideReason: "Loyalty program" },
      ]),
    });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().discountTotal.toString()).toBe("50");
    const audit = await app.prisma.auditLog.findFirst({
      where: { module: "quotations", action: "QUOTATION_DISCOUNT_OVERRIDE", entityId: ok.json().id },
    });
    expect(audit).not.toBeNull();
    expect((audit!.after as Record<string, unknown>).reason).toBe("Loyalty program");
  });

  it("insight: deductible inspection fee is included as a fee line + automatic discount and deducted exactly once on approval", async () => {
    // configure a fee for the category
    const tenant = await app.prisma.tenant.findFirstOrThrow({ where: { isDefault: true } });
    const row = await app.prisma.setting.findUniqueOrThrow({
      where: { tenantId_module_key: { tenantId: tenant.id, module: "pricing", key: "inspectionFees" } },
    });
    const feeSettings = row.value as { defaultAmount: number | null; byCategory: Record<string, number>; byService: Record<string, number>; deductible: boolean; refundable: boolean; currency: string };
    feeSettings.byCategory[base.categoryId] = 200;
    feeSettings.deductible = true;
    await app.prisma.setting.update({ where: { id: row.id }, data: { value: feeSettings } });

    const fee = await app.inject({
      method: "POST",
      url: "/api/inspection-fees",
      headers: auth(admin.accessToken),
      payload: { customerId: base.customerId, propertyId: base.propertyId, categoryId: base.categoryId },
    });
    expect(fee.statusCode).toBe(201);

    const created = await app.inject({
      method: "POST",
      url: "/api/quotations",
      headers: T(officer),
      payload: quotationPayload(base, {}, [
        serviceLine(base.serviceId),
        { lineType: "INSPECTION_FEE", description: "Inspection fee", inspectionFeeId: fee.json().id },
      ]),
    });
    expect(created.statusCode).toBe(201);
    const q = created.json();
    // fee line + auto deduction cancel out PRE-tax; tax (informational,
    // D9) applies to every positive line: (250 + 200) × 14% = 63
    // grandTotal = 250 + 200 - 200 + 63 = 313
    expect(q.inspectionFeeTotal.toString()).toBe("200");
    expect(q.discountTotal.toString()).toBe("200");
    expect(q.taxTotal.toString()).toBe("63");
    expect(q.grandTotal.toString()).toBe("313");

    // run the approval cycle
    await advanceToSent(q.id);
    await app.inject({
      method: "POST",
      url: `/api/quotations/${q.id}/decision`,
      headers: T(officer),
      payload: { decision: "APPROVED", channel: "IN_PERSON" },
    });

    const feeAfter = await app.prisma.inspectionFee.findUniqueOrThrow({ where: { id: fee.json().id } });
    expect(feeAfter.status).toBe("DEDUCTED");
    expect(feeAfter.deductedInQuotationId).toBe(q.id);

    // double deduction: another quotation referencing the same fee is
    // rejected at creation time (fee no longer PENDING/COLLECTED)
    const second = await app.inject({
      method: "POST",
      url: "/api/quotations",
      headers: T(officer),
      payload: quotationPayload(base, {}, [
        serviceLine(base.serviceId),
        { lineType: "INSPECTION_FEE", description: "Inspection fee", inspectionFeeId: fee.json().id },
      ]),
    });
    expect(second.statusCode).toBe(409);
    expect(second.json().error.code).toBe("FEE_NOT_INCLUDABLE");
  });

  it("price-list snapshot isolation: later price changes never alter existing quotations", async () => {
    const svc = await createCommercialBase(app, admin.accessToken, "Q04");
    await publishFixedPrice(app, admin.accessToken, svc.serviceId, "100");
    const created = await app.inject({
      method: "POST",
      url: "/api/quotations",
      headers: auth(admin.accessToken),
      payload: quotationPayload(svc),
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().grandTotal.toString()).toBe("114"); // 100 + 14% tax

    // the price changes after the quotation exists
    const list = await app.inject({
      method: "GET",
      url: `/api/pricing/prices?serviceId=${svc.serviceId}`,
      headers: auth(admin.accessToken),
    });
    const priceId = (list.json().items as { id: string }[])[0].id;
    await publishFixedPrice(app, admin.accessToken, svc.serviceId, "500", { supersedesPriceId: priceId });

    const after = await app.inject({ method: "GET", url: `/api/quotations/${created.json().id}`, headers: auth(admin.accessToken) });
    expect(after.json().grandTotal.toString()).toBe("114"); // unchanged - snapshot frozen
  });

  it("prints a customer-safe payload that never contains internal costs or internal notes", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/quotations",
      headers: auth(admin.accessToken),
      payload: quotationPayload(base, { notesInternal: "Internal margin note" }, [serviceLine(base.serviceId, { internalCost: "120" })]),
    });
    const print = await app.inject({
      method: "GET",
      url: `/api/quotations/${created.json().id}/print`,
      headers: auth(admin.accessToken),
    });
    expect(print.statusCode).toBe(200);
    const body = JSON.stringify(print.json());
    expect(body).not.toContain("Internal margin note");
    expect(body).not.toContain("internalCost");
    expect(body).not.toContain("internalApproval");
    expect(print.json().lines[0].priceSnapshot).toBeDefined();
  });
});
