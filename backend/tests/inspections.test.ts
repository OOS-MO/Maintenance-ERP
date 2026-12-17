// PART 03 - INSPECTIONS (PART 03 §18): create, update, history
// preservation, result validation + automatic request status moves.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeApp, loginAdmin, auth } from "./helpers.js";
import { createOpsBase, createRequest, createOpsUser } from "./ops-helpers.js";

let app: FastifyInstance;
let admin: Awaited<ReturnType<typeof loginAdmin>>;
let base: Awaited<ReturnType<typeof createOpsBase>>;
let requestId: string;

beforeAll(async () => {
  app = await makeApp();
  admin = await loginAdmin(app);
  base = await createOpsBase(app, admin.accessToken, "insp");
  const r = await createRequest(app, admin.accessToken, base);
  requestId = r.id;
  // put the request on the inspection desk
  await app.inject({
    method: "POST",
    url: `/api/service-requests/${requestId}/transition`,
    headers: auth(admin.accessToken),
    payload: { status: "INSPECTION_REQUIRED" },
  });
});
afterAll(async () => { await app.close(); });

async function createInspection(overrides: Record<string, unknown> = {}) {
  return app.inject({
    method: "POST",
    url: "/api/inspections",
    headers: auth(admin.accessToken),
    payload: {
      serviceRequestId: requestId,
      inspectorId: admin.user.id,
      inspectionType: "INITIAL",
      problemDescription: "Compressor does not start",
      observedConditions: "Outdoor unit fan blocked by dust",
      suspectedCause: "Failed capacitor",
      recommendedAction: "Replace capacitor and clean the unit",
      requiredCategoryId: base.categoryId,
      requiredDurationMinutes: 90,
      ...overrides,
    },
  });
}

/** Move the shared request back to the inspection desk from any
 * review-desk state (the maps allow every step of this path). */
async function backToInspectionDesk() {
  const detail = await app.inject({ method: "GET", url: `/api/service-requests/${requestId}`, headers: auth(admin.accessToken) });
  const status = detail.json().status as string;
  if (status === "INSPECTION_REQUIRED") return;
  if (status === "PENDING_COMMERCIAL_APPROVAL") {
    // PART 04 §9: leaving the commercial desk now requires a reason
    // (customer rejected / expired / returned by the reviewer)
    const res = await app.inject({
      method: "POST",
      url: `/api/service-requests/${requestId}/transition`,
      headers: auth(admin.accessToken),
      payload: { status: "UNDER_REVIEW", reason: "Test helper: returning the request to the review desk" },
    });
    expect(res.statusCode).toBe(200);
  }
  const res = await app.inject({
    method: "POST",
    url: `/api/service-requests/${requestId}/transition`,
    headers: auth(admin.accessToken),
    payload: { status: "INSPECTION_REQUIRED" },
  });
  expect(res.statusCode).toBe(200);
}

describe("inspections - module B", () => {
  it("creates an inspection with automatic INSP numbering", async () => {
    const res = await createInspection();
    expect(res.statusCode).toBe(201);
    expect(res.json().inspectionNumber).toMatch(/^INSP-\d{5}$/);
  });

  it("keeps the complete history: multiple inspections per request", async () => {
    await createInspection({ inspectionType: "FOLLOW_UP" });
    await createInspection({ inspectionType: "VERIFICATION" });
    const list = await app.inject({
      method: "GET",
      url: `/api/inspections?serviceRequestId=${requestId}&limit=50`,
      headers: auth(admin.accessToken),
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().total).toBeGreaterThanOrEqual(3);

    const detail = await app.inject({
      method: "GET",
      url: `/api/service-requests/${requestId}`,
      headers: auth(admin.accessToken),
    });
    expect(detail.json().inspections.length).toBeGreaterThanOrEqual(3);
  });

  it("INSPECTION_COMPLETED moves the request to READY_FOR_OPERATIONAL_APPROVAL", async () => {
    // put the request back on the inspection desk first
    await app.inject({
      method: "POST",
      url: `/api/service-requests/${requestId}/transition`,
      headers: auth(admin.accessToken),
      payload: { status: "INSPECTION_REQUIRED" },
    });
    const res = await createInspection({ result: "INSPECTION_COMPLETED" });
    expect(res.statusCode).toBe(201);

    const detail = await app.inject({ method: "GET", url: `/api/service-requests/${requestId}`, headers: auth(admin.accessToken) });
    expect(detail.json().status).toBe("READY_FOR_OPERATIONAL_APPROVAL");
  });

  it("REQUIRES_COMMERCIAL_REVIEW hands off to PENDING_COMMERCIAL_APPROVAL", async () => {
    await backToInspectionDesk();
    const res = await createInspection({ result: "REQUIRES_COMMERCIAL_REVIEW" });
    expect(res.statusCode).toBe(201);

    const detail = await app.inject({ method: "GET", url: `/api/service-requests/${requestId}`, headers: auth(admin.accessToken) });
    expect(detail.json().status).toBe("PENDING_COMMERCIAL_APPROVAL");
  });

  it("ADDITIONAL_INSPECTION_REQUIRED keeps the request on the inspection desk", async () => {
    await backToInspectionDesk();
    const res = await createInspection({ result: "ADDITIONAL_INSPECTION_REQUIRED" });
    expect(res.statusCode).toBe(201);
    const detail = await app.inject({ method: "GET", url: `/api/service-requests/${requestId}`, headers: auth(admin.accessToken) });
    expect(detail.json().status).toBe("INSPECTION_REQUIRED");
  });

  it("NOT_SERVICEABLE never auto-rejects the request (reviewer decision only)", async () => {
    await backToInspectionDesk();
    const res = await createInspection({ result: "NOT_SERVICEABLE" });
    expect(res.statusCode).toBe(201);
    const detail = await app.inject({ method: "GET", url: `/api/service-requests/${requestId}`, headers: auth(admin.accessToken) });
    expect(detail.json().status).toBe("INSPECTION_REQUIRED");
  });

  it("updates an inspection (fields + required skills) without losing history", async () => {
    const skills = await app.inject({ method: "GET", url: "/api/catalogs/skills?limit=100", headers: auth(admin.accessToken) });
    const skillId = (skills.json().items as { id: string }[])[0].id;

    const created = await createInspection();
    const id = created.json().id;
    const res = await app.inject({
      method: "PATCH",
      url: `/api/inspections/${id}`,
      headers: auth(admin.accessToken),
      payload: {
        recommendedAction: "Replace capacitor, clean coils, retest",
        result: "INSPECTION_COMPLETED",
        requiredSkills: [skillId],
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().result).toBe("INSPECTION_COMPLETED");
    expect(res.json().skills.length).toBe(1);

    const stillThere = await app.inject({ method: "GET", url: `/api/inspections/${id}`, headers: auth(admin.accessToken) });
    expect(stillThere.statusCode).toBe(200);
  });

  it("rejects inspections for unknown requests / inactive inspectors and enforces RBAC", async () => {
    const badRequest = await app.inject({
      method: "POST",
      url: "/api/inspections",
      headers: auth(admin.accessToken),
      payload: { serviceRequestId: "missing", inspectorId: admin.user.id, inspectionType: "INITIAL" },
    });
    expect(badRequest.statusCode).toBe(404);

    const badInspector = await app.inject({
      method: "POST",
      url: "/api/inspections",
      headers: auth(admin.accessToken),
      payload: { serviceRequestId: requestId, inspectorId: "missing", inspectionType: "INITIAL" },
    });
    expect(badInspector.statusCode).toBe(400);

    const viewer = await createOpsUser(app, admin.accessToken, "insviewer", ["inspections.view", "service_requests.view"]);
    const create = await app.inject({
      method: "POST",
      url: "/api/inspections",
      headers: auth(viewer.accessToken),
      payload: { serviceRequestId: requestId, inspectorId: admin.user.id, inspectionType: "INITIAL" },
    });
    expect(create.statusCode).toBe(403);

    const anon = await app.inject({ method: "GET", url: "/api/inspections" });
    expect(anon.statusCode).toBe(401);
  });

  it("approval requires inspections.approve and a recorded result", async () => {
    const noResult = await createInspection();
    const approveEmpty = await app.inject({
      method: "POST",
      url: `/api/inspections/${noResult.json().id}/approve`,
      headers: auth(admin.accessToken),
    });
    expect(approveEmpty.statusCode).toBe(409);

    await app.inject({
      method: "PATCH",
      url: `/api/inspections/${noResult.json().id}`,
      headers: auth(admin.accessToken),
      payload: { result: "INSPECTION_COMPLETED" },
    });
    const approved = await app.inject({
      method: "POST",
      url: `/api/inspections/${noResult.json().id}/approve`,
      headers: auth(admin.accessToken),
    });
    expect(approved.statusCode).toBe(200);

    const viewer = await createOpsUser(app, admin.accessToken, "insapprove", ["inspections.view"]);
    const forbidden = await app.inject({
      method: "POST",
      url: `/api/inspections/${noResult.json().id}/approve`,
      headers: auth(viewer.accessToken),
    });
    expect(forbidden.statusCode).toBe(403);
  });
});
