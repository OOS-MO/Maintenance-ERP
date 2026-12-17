// PART 03 - EXECUTION + COMPLETION + VERIFICATION (PART 03 §18):
// event recording, event immutability, completion with checklist
// validation, verification approve/reject with mandatory reason,
// unauthorized verification blocked, closure after verification.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeApp, loginAdmin, auth } from "./helpers.js";
import { createOpsBase, createTechnician, createInProgressWorkOrder, createOpsUser } from "./ops-helpers.js";

let app: FastifyInstance;
let admin: Awaited<ReturnType<typeof loginAdmin>>;
let base: Awaited<ReturnType<typeof createOpsBase>>;

beforeAll(async () => {
  app = await makeApp();
  admin = await loginAdmin(app);
  base = await createOpsBase(app, admin.accessToken, "exec");
});
afterAll(async () => { await app.close(); });

async function checklistPayload(workOrderId: string) {
  const templates = await app.inject({
    method: "GET",
    url: `/api/completion-checklists?categoryId=${base.categoryId}`,
    headers: auth(admin.accessToken),
  });
  expect(templates.statusCode).toBe(200);
  const items = templates.json().items as { id: string; label: string }[];
  expect(items.length).toBeGreaterThan(0);
  return items.map((i) => ({ id: i.id, checked: true, note: "" }));
}

describe("execution, completion & verification - modules F + G", () => {
  // a FRESH technician per test: they all share the same planned window,
  // and one technician may not hold overlapping assignments
  let techSeq = 0;
  const freshTech = () => createTechnician(app, admin.accessToken, `exec-${++techSeq}`);

  it("records execution events and drives the status machine (pause/resume/customer)", async () => {
    const { wo } = await createInProgressWorkOrder(app, admin.accessToken, base, (await freshTech()).id);

    const arrived = await app.inject({
      method: "POST",
      url: `/api/work-orders/${wo.id}/events`,
      headers: auth(admin.accessToken),
      payload: { eventType: "TECHNICIAN_ARRIVED", notes: "Arrived at reception" },
    });
    expect(arrived.statusCode).toBe(201);

    // pausing requires an on-hold reason
    const pauseNoReason = await app.inject({
      method: "POST",
      url: `/api/work-orders/${wo.id}/events`,
      headers: auth(admin.accessToken),
      payload: { eventType: "WORK_PAUSED" },
    });
    expect(pauseNoReason.statusCode).toBe(400);

    const paused = await app.inject({
      method: "POST",
      url: `/api/work-orders/${wo.id}/events`,
      headers: auth(admin.accessToken),
      payload: { eventType: "WORK_PAUSED", onHoldReason: "Waiting for a spare capacitor" },
    });
    expect(paused.statusCode).toBe(201);
    expect(paused.json().workOrder.status).toBe("ON_HOLD");

    const resumed = await app.inject({
      method: "POST",
      url: `/api/work-orders/${wo.id}/events`,
      headers: auth(admin.accessToken),
      payload: { eventType: "WORK_RESUMED", notes: "Part delivered" },
    });
    expect(resumed.statusCode).toBe(201);
    expect(resumed.json().workOrder.status).toBe("IN_PROGRESS");

    const customerAway = await app.inject({
      method: "POST",
      url: `/api/work-orders/${wo.id}/events`,
      headers: auth(admin.accessToken),
      payload: { eventType: "CUSTOMER_NOT_AVAILABLE", notes: "No one home" },
    });
    expect(customerAway.statusCode).toBe(201);
    expect(customerAway.json().workOrder.status).toBe("PENDING_CUSTOMER");

    const additional = await app.inject({
      method: "POST",
      url: `/api/work-orders/${wo.id}/events`,
      headers: auth(admin.accessToken),
      payload: { eventType: "ADDITIONAL_WORK_REQUIRED", notes: "Drain pipe also needs replacement" },
    });
    expect(additional.statusCode).toBe(201);

    const execution = await app.inject({ method: "GET", url: `/api/work-orders/${wo.id}/execution`, headers: auth(admin.accessToken) });
    expect(execution.statusCode).toBe(200);
    expect(execution.json().execution).toBeTruthy();
    expect(execution.json().execution.actualArrivalAt).toBeTruthy();
  });

  it("execution events are immutable: no update or delete route exists", async () => {
    const { wo } = await createInProgressWorkOrder(app, admin.accessToken, base, (await freshTech()).id);
    const events = await app.inject({ method: "GET", url: `/api/work-orders/${wo.id}/events`, headers: auth(admin.accessToken) });
    const eventId = (events.json().items as { id: string }[])[0].id;

    const del = await app.inject({ method: "DELETE", url: `/api/work-orders/${wo.id}/events/${eventId}`, headers: auth(admin.accessToken) });
    expect([404, 405]).toContain(del.statusCode);

    const patch = await app.inject({ method: "PATCH", url: `/api/work-orders/${wo.id}/events/${eventId}`, headers: auth(admin.accessToken), payload: { notes: "tamper" } });
    expect([404, 405]).toContain(patch.statusCode);
  });

  it("corrections are appended as new events referencing the original, with a reason", async () => {
    const { wo } = await createInProgressWorkOrder(app, admin.accessToken, base, (await freshTech()).id);
    const started = await app.inject({
      method: "POST",
      url: `/api/work-orders/${wo.id}/events`,
      headers: auth(admin.accessToken),
      payload: { eventType: "WORK_STARTED", notes: "Started at 10:00" },
    });
    const eventId = started.json().event.id;

    const noRef = await app.inject({
      method: "POST",
      url: `/api/work-orders/${wo.id}/events`,
      headers: auth(admin.accessToken),
      payload: { eventType: "CORRECTION", correctionReason: "wrong time recorded" },
    });
    expect(noRef.statusCode).toBe(400);

    const correction = await app.inject({
      method: "POST",
      url: `/api/work-orders/${wo.id}/events`,
      headers: auth(admin.accessToken),
      payload: {
        eventType: "CORRECTION",
        correctsEventId: eventId,
        correctionReason: "Actual start was 10:30, not 10:00",
        notes: "Time corrected after confirming with the technician",
      },
    });
    expect(correction.statusCode).toBe(201);
    expect(correction.json().event.correctsEventId).toBe(eventId);
    expect(correction.json().event.correctionReason).toContain("10:30");
  });

  it("rejects a completion with an incomplete checklist", async () => {
    const { wo } = await createInProgressWorkOrder(app, admin.accessToken, base, (await freshTech()).id);
    const templates = await app.inject({
      method: "GET",
      url: `/api/completion-checklists?categoryId=${base.categoryId}`,
      headers: auth(admin.accessToken),
    });
    const items = templates.json().items as { id: string }[];
    const incomplete = items.slice(1).map((i) => ({ id: i.id, checked: true, note: "" }));

    const res = await app.inject({
      method: "POST",
      url: `/api/work-orders/${wo.id}/completion`,
      headers: auth(admin.accessToken),
      payload: { workPerformed: "Replaced capacitor, cleaned coils", checklist: incomplete },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("CHECKLIST_INCOMPLETE");

    // the WO is still IN_PROGRESS
    const detail = await app.inject({ method: "GET", url: `/api/work-orders/${wo.id}`, headers: auth(admin.accessToken) });
    expect(detail.json().status).toBe("IN_PROGRESS");
  });

  it("records completion, verification approve -> VERIFIED, then CLOSED; rejection returns the WO to IN_PROGRESS", async () => {
    const { wo } = await createInProgressWorkOrder(app, admin.accessToken, base, (await freshTech()).id);

    // completion only from IN_PROGRESS
    const checklist = await checklistPayload(wo.id);
    const completion = await app.inject({
      method: "POST",
      url: `/api/work-orders/${wo.id}/completion`,
      headers: auth(admin.accessToken),
      payload: {
        workPerformed: "Replaced capacitor and cleaned both units",
        partsReplaced: "1x 35uF capacitor (description only)",
        testResults: "Cooling verified at 8C delta",
        technicianComments: "Advised yearly maintenance",
        checklist,
      },
    });
    expect(completion.statusCode).toBe(201);
    expect(completion.json().workOrder.status).toBe("COMPLETED");
    expect(completion.json().completion.status).toBe("SUBMITTED");

    // unauthorized verification is blocked
    const updater = await createOpsUser(app, admin.accessToken, "verifier", ["execution.view", "work_orders.view", "verification.view"]);
    const attempted = await app.inject({
      method: "POST",
      url: `/api/work-orders/${wo.id}/verify`,
      headers: auth(updater.accessToken),
      payload: { observations: "looks fine" },
    });
    expect(attempted.statusCode).toBe(403);

    // send for verification, then reject with a mandatory reason
    const sendForVerification = await app.inject({
      method: "POST",
      url: `/api/work-orders/${wo.id}/transition`,
      headers: auth(admin.accessToken),
      payload: { status: "PENDING_VERIFICATION" },
    });
    expect(sendForVerification.statusCode).toBe(200);

    const rejectNoReason = await app.inject({
      method: "POST",
      url: `/api/work-orders/${wo.id}/reject-completion`,
      headers: auth(admin.accessToken),
      payload: { observations: "Site left untidy" },
    });
    expect(rejectNoReason.statusCode).toBe(400);

    const rejected = await app.inject({
      method: "POST",
      url: `/api/work-orders/${wo.id}/reject-completion`,
      headers: auth(admin.accessToken),
      payload: {
        reason: "Work area not cleaned and photos missing",
        observations: "Debris left around the outdoor unit",
        correctiveActions: "Return to site, clean and attach after photos",
      },
    });
    expect(rejected.statusCode).toBe(200);
    expect(rejected.json().workOrder.status).toBe("IN_PROGRESS");
    expect(rejected.json().verification.reason).toContain("not cleaned");

    // completion record is marked REJECTED (history kept)
    const detail = await app.inject({ method: "GET", url: `/api/work-orders/${wo.id}`, headers: auth(admin.accessToken) });
    expect(detail.json().completion.status).toBe("REJECTED");

    // resubmit a corrected completion and verify
    const checklist2 = await checklistPayload(wo.id);
    const resubmit = await app.inject({
      method: "POST",
      url: `/api/work-orders/${wo.id}/completion`,
      headers: auth(admin.accessToken),
      payload: { workPerformed: "Replaced capacitor, cleaned coils AND cleaned the site", checklist: checklist2 },
    });
    expect(resubmit.statusCode).toBe(201);

    const verified = await app.inject({
      method: "POST",
      url: `/api/work-orders/${wo.id}/verify`,
      headers: auth(admin.accessToken),
      payload: { observations: "Verified on site - all checks pass" },
    });
    expect(verified.statusCode).toBe(200);
    expect(verified.json().workOrder.status).toBe("VERIFIED");

    // close only after verification
    const close = await app.inject({
      method: "POST",
      url: `/api/work-orders/${wo.id}/transition`,
      headers: auth(admin.accessToken),
      payload: { status: "CLOSED" },
    });
    expect(close.statusCode).toBe(200);
    expect(close.json().status).toBe("CLOSED");
  });

  it("completions cannot be submitted when the WO is not IN_PROGRESS", async () => {
    const { wo } = await createInProgressWorkOrder(app, admin.accessToken, base, (await freshTech()).id);
    await app.prisma.workOrder.update({ where: { id: wo.id }, data: { status: "PENDING_APPROVAL" } });
    const checklist = await checklistPayload(wo.id);
    const res = await app.inject({
      method: "POST",
      url: `/api/work-orders/${wo.id}/completion`,
      headers: auth(admin.accessToken),
      payload: { checklist },
    });
    expect(res.statusCode).toBe(409);
  });

  it("updates the execution record on behalf of the technician", async () => {
    const tech = await freshTech();
    const { wo } = await createInProgressWorkOrder(app, admin.accessToken, base, tech.id);
    const res = await app.inject({
      method: "PATCH",
      url: `/api/work-orders/${wo.id}/execution`,
      headers: auth(admin.accessToken),
      payload: {
        technicianId: tech.id,
        workPerformed: "Diagnostics complete",
        findings: "Capacitor bulging",
        completionPercentage: 40,
        delayReason: "Traffic delay of 30 minutes",
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().completionPercentage).toBe(40);

    const detail = await app.inject({ method: "GET", url: `/api/work-orders/${wo.id}`, headers: auth(admin.accessToken) });
    expect(detail.json().execution.completionPercentage).toBe(40);
  });

  it("enforces RBAC on execution and verification endpoints", async () => {
    const viewer = await createOpsUser(app, admin.accessToken, "execviewer", ["execution.view", "work_orders.view"]);
    const { wo } = await createInProgressWorkOrder(app, admin.accessToken, base, (await freshTech()).id);

    const create = await app.inject({
      method: "POST",
      url: `/api/work-orders/${wo.id}/events`,
      headers: auth(viewer.accessToken),
      payload: { eventType: "WORK_PAUSED", onHoldReason: "nope" },
    });
    expect(create.statusCode).toBe(403);

    const update = await app.inject({
      method: "PATCH",
      url: `/api/work-orders/${wo.id}/execution`,
      headers: auth(viewer.accessToken),
      payload: { completionPercentage: 90 },
    });
    expect(update.statusCode).toBe(403);

    const anon = await app.inject({ method: "GET", url: `/api/work-orders/${wo.id}/events` });
    expect(anon.statusCode).toBe(401);
  });
});
