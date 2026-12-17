// PART 03 - TECHNICIAN ASSIGNMENTS (PART 03 §18): active technician
// OK, inactive rejected, unavailable rejected (leave), overlapping
// detection, authorized override, concurrent conflict safety,
// acceptance and reassignment history.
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

const PLANNED = {
  start: () => new Date(Date.now() + 2 * 86_400_000).toISOString(),
  end: () => new Date(Date.now() + 4 * 86_400_000).toISOString(),
};

async function makeReadyWorkOrder(overrides: Record<string, unknown> = {}) {
  const r = await createRequest(app, admin.accessToken, base);
  await approveRequest(app, admin.accessToken, r.id);
  const wo = await convertToWorkOrder(app, admin.accessToken, r.id, base, {
    plannedStartDate: PLANNED.start(),
    plannedCompletionDate: PLANNED.end(),
    ...overrides,
  });
  expect(wo.statusCode).toBe(201);
  await releaseWorkOrder(app, admin.accessToken, wo.json().id);
  return wo.json() as { id: string; workOrderNumber: string; status: string };
}

beforeAll(async () => {
  app = await makeApp();
  admin = await loginAdmin(app);
  base = await createOpsBase(app, admin.accessToken, "asg");
});
afterAll(async () => { await app.close(); });

describe("technician assignment - module D", () => {
  it("assigns an ACTIVE technician and moves the WO to ASSIGNED", async () => {
    const tech = await createTechnician(app, admin.accessToken, "assignee");
    const wo = await makeReadyWorkOrder();
    const res = await assignTechnician(app, admin.accessToken, wo.id, tech.id);
    expect(res.statusCode).toBe(201);
    expect(res.json().assignment.status).toBe("PENDING_ACCEPTANCE");
    expect(res.json().workOrder.status).toBe("ASSIGNED");
    expect(res.json().workOrder.primaryTechnicianId).toBe(tech.id);

    const history = await app.inject({ method: "GET", url: `/api/work-orders/${wo.id}/assignments`, headers: auth(admin.accessToken) });
    expect(history.statusCode).toBe(200);
    expect(history.json().items.length).toBe(1);
  });

  it("rejects an INACTIVE technician", async () => {
    const tech = await createTechnician(app, admin.accessToken, "inactive");
    await app.prisma.technician.update({ where: { id: tech.id }, data: { status: "INACTIVE" } });
    const wo = await makeReadyWorkOrder();
    const res = await assignTechnician(app, admin.accessToken, wo.id, tech.id);
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("ASSIGNMENT_CONFLICT");
    expect(res.json().error.message).toContain("INACTIVE");
  });

  it("rejects a technician on leave overlapping the planned window", async () => {
    const tech = await createTechnician(app, admin.accessToken, "onleave");
    const leave = await app.inject({
      method: "POST",
      url: `/api/technicians/${tech.id}/leaves`,
      headers: auth(admin.accessToken),
      payload: {
        startDate: new Date(Date.now() + 86_400_000).toISOString(),
        endDate: new Date(Date.now() + 5 * 86_400_000).toISOString(),
        leaveType: "ANNUAL_LEAVE",
        status: "APPROVED",
      },
    });
    expect(leave.statusCode).toBe(201);

    const wo = await makeReadyWorkOrder();
    const res = await assignTechnician(app, admin.accessToken, wo.id, tech.id);
    expect(res.statusCode).toBe(409);
    expect(res.json().error.message).toContain("leave");
  });

  it("rejects a technician missing required skills (and accepts one who has them)", async () => {
    const skills = await app.inject({ method: "GET", url: "/api/catalogs/skills?limit=100", headers: auth(admin.accessToken) });
    const acSkill = (skills.json().items as { id: string; code: string }[]).find((s) => s.code === "AC_REPAIR")!;
    const plumbingSkill = (skills.json().items as { id: string; code: string }[]).find((s) => s.code === "PLUMBING")!;

    const wo = await makeReadyWorkOrder({ requiredSkills: [acSkill.id, plumbingSkill.id] });

    const tech = await createTechnician(app, admin.accessToken, "noskills");
    const res = await assignTechnician(app, admin.accessToken, wo.id, tech.id);
    expect(res.statusCode).toBe(409);
    expect(res.json().error.message).toContain("skill");

    const qualified = await createTechnician(app, admin.accessToken, "qualified", {
      specializationId: acSkill.id,
      skillIds: [plumbingSkill.id],
    });
    const ok = await assignTechnician(app, admin.accessToken, wo.id, qualified.id);
    expect(ok.statusCode).toBe(201);
  });

  it("detects overlapping assignments for the same technician across work orders", async () => {
    const tech = await createTechnician(app, admin.accessToken, "busy");
    const wo1 = await makeReadyWorkOrder();
    const first = await assignTechnician(app, admin.accessToken, wo1.id, tech.id);
    expect(first.statusCode).toBe(201);

    const wo2 = await makeReadyWorkOrder(); // same planned window
    const second = await assignTechnician(app, admin.accessToken, wo2.id, tech.id);
    expect(second.statusCode).toBe(409);
    expect(second.json().error.message).toContain("overlapping");
  });

  it("allows the override only with assignments.override + a mandatory reason", async () => {
    const tech = await createTechnician(app, admin.accessToken, "overridden");
    const wo1 = await makeReadyWorkOrder();
    await assignTechnician(app, admin.accessToken, wo1.id, tech.id);
    const wo2 = await makeReadyWorkOrder();

    // a plain assigner has no override permission
    const assigner = await createOpsUser(app, admin.accessToken, "assigner", [
      "work_orders.view",
      "assignments.view",
      "assignments.create",
    ]);
    const attempted = await assignTechnician(app, assigner.accessToken, wo2.id, tech.id, {
      overrideReason: "Emergency job, no other technician available",
    });
    expect(attempted.statusCode).toBe(403);

    // SUPER_ADMIN (admin) can override with a reason
    const overridden = await assignTechnician(app, admin.accessToken, wo2.id, tech.id, {
      overrideReason: "Emergency job, no other technician available",
    });
    expect(overridden.statusCode).toBe(201);
    expect(overridden.json().assignment.overrideReason).toContain("Emergency");
    expect(overridden.json().bypassedConflicts.length).toBeGreaterThan(0);

    // override without a reason is a plain conflict
    const wo3 = await makeReadyWorkOrder();
    const noReason = await assignTechnician(app, admin.accessToken, wo3.id, tech.id);
    expect(noReason.statusCode).toBe(409);
  });

  it("handles concurrent assignment conflicts safely (advisory lock)", async () => {
    const tech = await createTechnician(app, admin.accessToken, "racy");
    const wo1 = await makeReadyWorkOrder();
    const wo2 = await makeReadyWorkOrder();

    // fire two racing assignment requests for the same technician
    const [a, b] = await Promise.all([
      assignTechnician(app, admin.accessToken, wo1.id, tech.id),
      assignTechnician(app, admin.accessToken, wo2.id, tech.id),
    ]);
    const codes = [a.statusCode, b.statusCode].sort();
    expect(codes).toEqual([201, 409]);
  });

  it("records acceptance (PENDING_ACCEPTANCE -> ACCEPTED) and moves the WO", async () => {
    const tech = await createTechnician(app, admin.accessToken, "accepting");
    const wo = await makeReadyWorkOrder();
    const assigned = await assignTechnician(app, admin.accessToken, wo.id, tech.id);
    const assignmentId = assigned.json().assignment.id;

    const res = await app.inject({
      method: "POST",
      url: `/api/work-orders/${wo.id}/assignments/${assignmentId}/accept`,
      headers: auth(admin.accessToken),
      payload: { notes: "Technician confirmed by phone" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().assignment.status).toBe("ACCEPTED");
    expect(res.json().workOrder.status).toBe("ACCEPTED_BY_TECHNICIAN");

    const events = await app.inject({ method: "GET", url: `/api/work-orders/${wo.id}/events`, headers: auth(admin.accessToken) });
    const types = (events.json().items as { eventType: string }[]).map((e) => e.eventType);
    expect(types).toContain("TECHNICIAN_ACCEPTED");
  });

  it("reassignment requires a mandatory reason and preserves full history", async () => {
    const tech1 = await createTechnician(app, admin.accessToken, "orig");
    const tech2 = await createTechnician(app, admin.accessToken, "repl");
    const wo = await makeReadyWorkOrder();
    const first = await assignTechnician(app, admin.accessToken, wo.id, tech1.id);
    expect(first.statusCode).toBe(201);

    const noReason = await assignTechnician(app, admin.accessToken, wo.id, tech2.id);
    expect(noReason.statusCode).toBe(400);
    expect(noReason.json().error.code).toBe("REASSIGNMENT_REASON_REQUIRED");

    const res = await assignTechnician(app, admin.accessToken, wo.id, tech2.id, {
      reassignmentReason: "Original technician called in sick",
    });
    expect(res.statusCode).toBe(201);

    const history = await app.inject({ method: "GET", url: `/api/work-orders/${wo.id}/assignments`, headers: auth(admin.accessToken) });
    const items = history.json().items as { technicianId: string; status: string }[];
    expect(items.length).toBe(2);
    expect(items.find((i) => i.technicianId === tech1.id)!.status).toBe("REASSIGNED");
    expect(items.find((i) => i.technicianId === tech2.id)!.status).toBe("PENDING_ACCEPTANCE");
  });

  it("refuses assignments to work orders that are not in an assignable state", async () => {
    const tech = await createTechnician(app, admin.accessToken, "stuck");
    const wo = await makeReadyWorkOrder();
    await app.prisma.workOrder.update({ where: { id: wo.id }, data: { status: "CLOSED" } });
    const res = await assignTechnician(app, admin.accessToken, wo.id, tech.id);
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("WO_NOT_ASSIGNABLE");
  });

  it("enforces RBAC on assignment endpoints", async () => {
    const viewer = await createOpsUser(app, admin.accessToken, "asgviewer", ["assignments.view", "work_orders.view"]);
    const tech = await createTechnician(app, admin.accessToken, "rbac");
    const wo = await makeReadyWorkOrder();
    const res = await assignTechnician(app, viewer.accessToken, wo.id, tech.id);
    expect(res.statusCode).toBe(403);

    const anon = await app.inject({ method: "GET", url: `/api/work-orders/${wo.id}/assignments` });
    expect(anon.statusCode).toBe(401);
  });
});
