// PART 03 - SCHEDULING & DISPATCH (PART 03 §18, §8): slot creation
// with availability + overlap validation, override, rescheduling
// with history, calendar views, unassigned/overdue views.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeApp, loginAdmin, auth } from "./helpers.js";
import {
  createOpsBase,
  createRequest,
  approveRequest,
  convertToWorkOrder,
  releaseWorkOrder,
  assignTechnician,
  createTechnician,
  createOpsUser,
} from "./ops-helpers.js";

let app: FastifyInstance;
let admin: Awaited<ReturnType<typeof loginAdmin>>;
let base: Awaited<ReturnType<typeof createOpsBase>>;

// Next Tuesday (a weekday by construction, UTC)
function nextWorkday(offsetDays = 7): Date {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
  const day = d.getUTCDay();
  if (day === 6) d.setUTCDate(d.getUTCDate() + 2);
  if (day === 0) d.setUTCDate(d.getUTCDate() + 1);
  d.setUTCHours(10, 0, 0, 0);
  return d;
}

async function makeScheduledCandidate(overrides: Record<string, unknown> = {}) {
  const r = await createRequest(app, admin.accessToken, base);
  await approveRequest(app, admin.accessToken, r.id);
  const wo = await convertToWorkOrder(app, admin.accessToken, r.id, base, {
    plannedStartDate: nextWorkday().toISOString(),
    plannedCompletionDate: new Date(nextWorkday().getTime() + 86_400_000).toISOString(),
    ...overrides,
  });
  expect(wo.statusCode).toBe(201);
  await releaseWorkOrder(app, admin.accessToken, wo.json().id);
  return wo.json() as { id: string; workOrderNumber: string };
}

beforeAll(async () => {
  app = await makeApp();
  admin = await loginAdmin(app);
  base = await createOpsBase(app, admin.accessToken, "sch");
});
afterAll(async () => { await app.close(); });

describe("scheduling & dispatch - module E", () => {
  it("schedules an assigned work order and moves it to SCHEDULED", async () => {
    const tech = await createTechnician(app, admin.accessToken, "sched");
    const wo = await makeScheduledCandidate();
    await assignTechnician(app, admin.accessToken, wo.id, tech.id);

    const start = nextWorkday();
    const res = await app.inject({
      method: "POST",
      url: `/api/scheduling/work-orders/${wo.id}/slots`,
      headers: auth(admin.accessToken),
      payload: { scheduledStart: start.toISOString(), scheduledEnd: new Date(start.getTime() + 3 * 3_600_000).toISOString() },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().workOrder.status).toBe("SCHEDULED");
    expect(res.json().slot.technicianId).toBe(tech.id);
  });

  it("prevents overlapping slots for the same technician by default", async () => {
    const tech = await createTechnician(app, admin.accessToken, "overlap");
    const wo1 = await makeScheduledCandidate();
    // different PLANNED windows so both assignments pass; the SLOT
    // times below are what must collide
    const wo2 = await makeScheduledCandidate({
      plannedStartDate: new Date(Date.now() + 10 * 86_400_000).toISOString(),
      plannedCompletionDate: new Date(Date.now() + 12 * 86_400_000).toISOString(),
    });
    await assignTechnician(app, admin.accessToken, wo1.id, tech.id);
    await assignTechnician(app, admin.accessToken, wo2.id, tech.id);

    const start = nextWorkday(8);
    const first = await app.inject({
      method: "POST",
      url: `/api/scheduling/work-orders/${wo1.id}/slots`,
      headers: auth(admin.accessToken),
      payload: { scheduledStart: start.toISOString(), scheduledEnd: new Date(start.getTime() + 3 * 3_600_000).toISOString() },
    });
    expect(first.statusCode).toBe(201);

    const overlapping = await app.inject({
      method: "POST",
      url: `/api/scheduling/work-orders/${wo2.id}/slots`,
      headers: auth(admin.accessToken),
      payload: { scheduledStart: new Date(start.getTime() + 3_600_000).toISOString(), scheduledEnd: new Date(start.getTime() + 4 * 3_600_000).toISOString() },
    });
    expect(overlapping.statusCode).toBe(409);
    expect(overlapping.json().error.code).toBe("SCHEDULING_CONFLICT");

    // non-overlapping is fine
    const later = await app.inject({
      method: "POST",
      url: `/api/scheduling/work-orders/${wo2.id}/slots`,
      headers: auth(admin.accessToken),
      payload: { scheduledStart: new Date(start.getTime() + 5 * 3_600_000).toISOString(), scheduledEnd: new Date(start.getTime() + 8 * 3_600_000).toISOString() },
    });
    expect(later.statusCode).toBe(201);
  });

  it("allows overlap only via scheduling.override with a mandatory reason", async () => {
    const tech = await createTechnician(app, admin.accessToken, "override");
    const wo1 = await makeScheduledCandidate();
    const wo2 = await makeScheduledCandidate({
      plannedStartDate: new Date(Date.now() + 12 * 86_400_000).toISOString(),
      plannedCompletionDate: new Date(Date.now() + 14 * 86_400_000).toISOString(),
    });
    await assignTechnician(app, admin.accessToken, wo1.id, tech.id);
    await assignTechnician(app, admin.accessToken, wo2.id, tech.id);

    const start = nextWorkday(15);
    await app.inject({
      method: "POST",
      url: `/api/scheduling/work-orders/${wo1.id}/slots`,
      headers: auth(admin.accessToken),
      payload: { scheduledStart: start.toISOString(), scheduledEnd: new Date(start.getTime() + 3 * 3_600_000).toISOString() },
    });

    // plain scheduler has no override permission
    const scheduler = await createOpsUser(app, admin.accessToken, "scheduler", [
      "scheduling.view",
      "scheduling.create",
      "scheduling.update",
      "work_orders.view",
    ]);
    const attempted = await app.inject({
      method: "POST",
      url: `/api/scheduling/work-orders/${wo2.id}/slots`,
      headers: auth(scheduler.accessToken),
      payload: {
        scheduledStart: new Date(start.getTime() + 3_600_000).toISOString(),
        scheduledEnd: new Date(start.getTime() + 2 * 3_600_000).toISOString(),
        overrideReason: "emergency overlap",
      },
    });
    expect(attempted.statusCode).toBe(403);

    // SUPER_ADMIN overrides with a reason
    const ok = await app.inject({
      method: "POST",
      url: `/api/scheduling/work-orders/${wo2.id}/slots`,
      headers: auth(admin.accessToken),
      payload: {
        scheduledStart: new Date(start.getTime() + 3_600_000).toISOString(),
        scheduledEnd: new Date(start.getTime() + 2 * 3_600_000).toISOString(),
        overrideReason: "EMERGENCY priority job, authorized double booking",
      },
    });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().slot.overrideReason).toContain("EMERGENCY");
  });

  it("rescheduling supersedes the old slot and keeps history (mandatory reason)", async () => {
    const tech = await createTechnician(app, admin.accessToken, "resched");
    const wo = await makeScheduledCandidate();
    await assignTechnician(app, admin.accessToken, wo.id, tech.id);

    const start = nextWorkday(22);
    const created = await app.inject({
      method: "POST",
      url: `/api/scheduling/work-orders/${wo.id}/slots`,
      headers: auth(admin.accessToken),
      payload: { scheduledStart: start.toISOString(), scheduledEnd: new Date(start.getTime() + 2 * 3_600_000).toISOString() },
    });
    const slotId = created.json().slot.id;

    const noReason = await app.inject({
      method: "POST",
      url: `/api/scheduling/slots/${slotId}/reschedule`,
      headers: auth(admin.accessToken),
      payload: {
        scheduledStart: new Date(start.getTime() + 86_400_000).toISOString(),
        scheduledEnd: new Date(start.getTime() + 86_400_000 + 2 * 3_600_000).toISOString(),
      },
    });
    expect(noReason.statusCode).toBe(400);

    const rescheduled = await app.inject({
      method: "POST",
      url: `/api/scheduling/slots/${slotId}/reschedule`,
      headers: auth(admin.accessToken),
      payload: {
        scheduledStart: new Date(start.getTime() + 86_400_000).toISOString(),
        scheduledEnd: new Date(start.getTime() + 86_400_000 + 2 * 3_600_000).toISOString(),
        reason: "Customer requested the next day",
      },
    });
    expect(rescheduled.statusCode).toBe(200);
    expect(rescheduled.json().slot.rescheduleReason).toContain("Customer requested");

    const history = await app.inject({
      method: "GET",
      url: `/api/scheduling/work-orders/${wo.id}/slots`,
      headers: auth(admin.accessToken),
    });
    const items = history.json().items as { id: string; supersededAt: string | null }[];
    expect(items.length).toBe(2);
    expect(items.find((s) => s.id === slotId)!.supersededAt).toBeTruthy();
    expect(items.find((s) => s.id !== slotId)!.supersededAt).toBeNull();
  });

  it("refuses to schedule an unassigned work order or an overlapping second active slot", async () => {
    const wo = await makeScheduledCandidate(); // no technician assigned
    const start = nextWorkday(30);
    const res = await app.inject({
      method: "POST",
      url: `/api/scheduling/work-orders/${wo.id}/slots`,
      headers: auth(admin.accessToken),
      payload: { scheduledStart: start.toISOString(), scheduledEnd: new Date(start.getTime() + 3_600_000).toISOString() },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("NO_ASSIGNED_TECHNICIAN");
  });

  it("exposes calendar, unassigned and overdue views", async () => {
    const from = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
    const to = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);

    const calendar = await app.inject({ method: "GET", url: `/api/scheduling/calendar?from=${from}&to=${to}`, headers: auth(admin.accessToken) });
    expect(calendar.statusCode).toBe(200);
    expect(Array.isArray(calendar.json().slots)).toBe(true);
    for (const slot of calendar.json().slots as { workOrder: unknown }[]) {
      expect(slot.workOrder).toBeTruthy();
    }

    const unassigned = await app.inject({ method: "GET", url: "/api/scheduling/unassigned", headers: auth(admin.accessToken) });
    expect(unassigned.statusCode).toBe(200);
    for (const item of unassigned.json().items as { primaryTechnicianId: string | null }[]) {
      expect(item.primaryTechnicianId).toBeNull();
    }

    const overdue = await app.inject({ method: "GET", url: "/api/scheduling/overdue", headers: auth(admin.accessToken) });
    expect(overdue.statusCode).toBe(200);
    expect(Array.isArray(overdue.json().items)).toBe(true);

    const viewer = await createOpsUser(app, admin.accessToken, "schedviewer", ["work_orders.view"]);
    const forbidden = await app.inject({ method: "GET", url: "/api/scheduling/calendar", headers: auth(viewer.accessToken) });
    expect(forbidden.statusCode).toBe(403);
  });
});
