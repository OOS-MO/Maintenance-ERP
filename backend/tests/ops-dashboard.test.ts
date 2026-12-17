// PART 03 - OPERATIONS DASHBOARD (PART 03 §12, §18): all KPIs come
// from real database data and respect permissions.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeApp, loginAdmin, auth } from "./helpers.js";
import { createOpsBase, createRequest, createTechnician, createOpsUser } from "./ops-helpers.js";

let app: FastifyInstance;
let admin: Awaited<ReturnType<typeof loginAdmin>>;
let base: Awaited<ReturnType<typeof createOpsBase>>;

beforeAll(async () => {
  app = await makeApp();
  admin = await loginAdmin(app);
  base = await createOpsBase(app, admin.accessToken, "dash");
});
afterAll(async () => { await app.close(); });

describe("operations dashboard - module I", () => {
  it("reflects real database data (KPIs react to created records)", async () => {
    const before = await app.inject({ method: "GET", url: "/api/dashboard/operations", headers: auth(admin.accessToken) });
    expect(before.statusCode).toBe(200);
    const beforeKpis = before.json().kpis as Record<string, number>;
    expect(before.json().timezone).toBe("Africa/Cairo");

    // create two NEW requests -> the counter must follow
    await createRequest(app, admin.accessToken, base, { reportedProblem: "Dashboard KPI probe one" });
    await createRequest(app, admin.accessToken, base, { reportedProblem: "Dashboard KPI probe two" });

    const after = await app.inject({ method: "GET", url: "/api/dashboard/operations", headers: auth(admin.accessToken) });
    expect(after.statusCode).toBe(200);
    const afterKpis = after.json().kpis as Record<string, number>;
    expect(afterKpis.newRequests).toBeGreaterThanOrEqual(beforeKpis.newRequests + 2);

    // every declared indicator exists and is a number
    for (const key of [
      "newRequests",
      "requestsUnderReview",
      "pendingInspections",
      "openWorkOrders",
      "unassignedWorkOrders",
      "scheduledToday",
      "jobsInProgress",
      "jobsOnHold",
      "overdueWorkOrders",
      "completedToday",
      "pendingVerification",
      "verifiedJobs",
    ]) {
      expect(typeof afterKpis[key]).toBe("number");
    }

    // urgent list, overdue list, upcoming schedule and technician
    // workload sections exist
    expect(Array.isArray(after.json().urgentRequests)).toBe(true);
    expect(Array.isArray(after.json().overdueJobs)).toBe(true);
    expect(Array.isArray(after.json().upcomingSchedule)).toBe(true);
    expect(Array.isArray(after.json().technicianWorkload)).toBe(true);
    expect(Array.isArray(after.json().recentActivities)).toBe(true);
  });

  it("reports technician workload from assignment data", async () => {
    const tech = await createTechnician(app, admin.accessToken, "workload");
    const load = await app.inject({ method: "GET", url: "/api/dashboard/operations", headers: auth(admin.accessToken) });
    const rows = (load.json().technicianWorkload as { code: string; activeAssignments: number }[]).filter((t) => t.code === tech.code);
    expect(rows.length).toBe(1);
    expect(rows[0].activeAssignments).toBe(0);
  });

  it("requires the operations_dashboard.view permission", async () => {
    const viewer = await createOpsUser(app, admin.accessToken, "dashviewer", ["dashboard.view"]);
    const res = await app.inject({ method: "GET", url: "/api/dashboard/operations", headers: auth(viewer.accessToken) });
    expect(res.statusCode).toBe(403);

    const anon = await app.inject({ method: "GET", url: "/api/dashboard/operations" });
    expect(anon.statusCode).toBe(401);
  });
});
