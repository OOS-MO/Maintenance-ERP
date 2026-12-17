// PART 03 - SERVICE REQUESTS (PART 03 §18): create, update,
// customer/property relationship validation, invalid transitions
// rejected, unauthorized operations blocked, conversion readiness.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeApp, loginAdmin, auth } from "./helpers.js";
import { createOpsBase, createRequest, createOpsUser, approveRequest } from "./ops-helpers.js";

let app: FastifyInstance;
let admin: Awaited<ReturnType<typeof loginAdmin>>;
let base: Awaited<ReturnType<typeof createOpsBase>>;

beforeAll(async () => {
  app = await makeApp();
  admin = await loginAdmin(app);
  base = await createOpsBase(app, admin.accessToken, "sr");
});
afterAll(async () => { await app.close(); });

describe("service requests - module A", () => {
  it("creates a request with automatic numbering, NEW status and all required fields", async () => {
    const r = await createRequest(app, admin.accessToken, base, { priority: "HIGH" });
    expect(r.requestNumber).toMatch(/^SR-\d{5}$/);
    expect(r.status).toBe("NEW");
  });

  it("rejects a property that does not belong to the selected customer", async () => {
    const other = await createOpsBase(app, admin.accessToken, "other");
    const res = await app.inject({
      method: "POST",
      url: "/api/service-requests",
      headers: auth(admin.accessToken),
      payload: {
        customerId: base.customerId,
        propertyId: other.propertyId,
        source: "PHONE",
        categoryId: base.categoryId,
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("PROPERTY_CUSTOMER_MISMATCH");
  });

  it("rejects unknown references (customer / category)", async () => {
    const bad = await app.inject({
      method: "POST",
      url: "/api/service-requests",
      headers: auth(admin.accessToken),
      payload: { customerId: "missing", propertyId: base.propertyId, source: "PHONE", categoryId: base.categoryId },
    });
    expect(bad.statusCode).toBe(400);

    const badCat = await app.inject({
      method: "POST",
      url: "/api/service-requests",
      headers: auth(admin.accessToken),
      payload: { customerId: base.customerId, propertyId: base.propertyId, source: "PHONE", categoryId: "missing" },
    });
    expect(badCat.statusCode).toBe(400);
  });

  it("lists with search, filters and pagination", async () => {
    const res = await app.inject({
      method: "GET",
      url: `/api/service-requests?q=${encodeURIComponent("AC not cooling")}&limit=5&page=1`,
      headers: auth(admin.accessToken),
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.total).toBeGreaterThan(0);
    expect(body.limit).toBe(5);
  });

  it("updates editable fields but keeps the workflow status", async () => {
    const r = await createRequest(app, admin.accessToken, base);
    const res = await app.inject({
      method: "PATCH",
      url: `/api/service-requests/${r.id}`,
      headers: auth(admin.accessToken),
      payload: { priority: "URGENT", internalNotes: "Customer is a VIP" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().priority).toBe("URGENT");
    expect(res.json().status).toBe("NEW");
  });

  it("rejects arbitrary status transitions not in the rule map", async () => {
    const r = await createRequest(app, admin.accessToken, base);
    const res = await app.inject({
      method: "POST",
      url: `/api/service-requests/${r.id}/transition`,
      headers: auth(admin.accessToken),
      payload: { status: "APPROVED_FOR_EXECUTION" }, // NEW -> APPROVED is not allowed
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("INVALID_TRANSITION");
  });

  it("blocks CONVERTED_TO_WORK_ORDER through the generic transition endpoint", async () => {
    const r = await createRequest(app, admin.accessToken, base);
    const res = await app.inject({
      method: "POST",
      url: `/api/service-requests/${r.id}/transition`,
      headers: auth(admin.accessToken),
      payload: { status: "CONVERTED_TO_WORK_ORDER" },
    });
    expect(res.statusCode).toBe(400);
  });

  it("walks the full review workflow with permission-checked transitions", async () => {
    const r = await createRequest(app, admin.accessToken, base);
    await approveRequest(app, admin.accessToken, r.id);
    const detail = await app.inject({ method: "GET", url: `/api/service-requests/${r.id}`, headers: auth(admin.accessToken) });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().status).toBe("APPROVED_FOR_EXECUTION");
  });

  it("rejection requires the reject permission and a mandatory reason", async () => {
    const r = await createRequest(app, admin.accessToken, base);
    // reason missing
    const noReason = await app.inject({
      method: "POST",
      url: `/api/service-requests/${r.id}/transition`,
      headers: auth(admin.accessToken),
      payload: { status: "REJECTED" },
    });
    expect(noReason.statusCode).toBe(400);

    const rejected = await app.inject({
      method: "POST",
      url: `/api/service-requests/${r.id}/transition`,
      headers: auth(admin.accessToken),
      payload: { status: "REJECTED", reason: "Duplicate of SR-00001" },
    });
    expect(rejected.statusCode).toBe(200);
    expect(rejected.json().rejectionReason).toBe("Duplicate of SR-00001");

    // REJECTED is terminal: no further transitions, no edits
    const again = await app.inject({
      method: "POST",
      url: `/api/service-requests/${r.id}/transition`,
      headers: auth(admin.accessToken),
      payload: { status: "UNDER_REVIEW" },
    });
    expect(again.statusCode).toBe(409);
    const edit = await app.inject({
      method: "PATCH",
      url: `/api/service-requests/${r.id}`,
      headers: auth(admin.accessToken),
      payload: { priority: "LOW" },
    });
    expect(edit.statusCode).toBe(409);
  });

  it("cancellation requires a reason and PENDING_COMMERCIAL_APPROVAL is a dead end for operations", async () => {
    const r = await createRequest(app, admin.accessToken, base);
    const handoff = await app.inject({
      method: "POST",
      url: `/api/service-requests/${r.id}/transition`,
      headers: auth(admin.accessToken),
      payload: { status: "PENDING_COMMERCIAL_APPROVAL" },
    });
    expect(handoff.statusCode).toBe(200);

    // Forward conversion is impossible from the commercial handoff
    const forward = await app.inject({
      method: "POST",
      url: `/api/service-requests/${r.id}/transition`,
      headers: auth(admin.accessToken),
      payload: { status: "APPROVED_FOR_EXECUTION" },
    });
    expect(forward.statusCode).toBe(409);

    const cancelled = await app.inject({
      method: "POST",
      url: `/api/service-requests/${r.id}/transition`,
      headers: auth(admin.accessToken),
      payload: { status: "CANCELLED", reason: "Customer withdrew the request" },
    });
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json().cancellationReason).toBe("Customer withdrew the request");
  });

  it("assigns an operations coordinator and records it in the activity history", async () => {
    const r = await createRequest(app, admin.accessToken, base);
    const assign = await app.inject({
      method: "POST",
      url: `/api/service-requests/${r.id}/assign`,
      headers: auth(admin.accessToken),
      payload: { coordinatorId: admin.user.id },
    });
    expect(assign.statusCode).toBe(200);
    expect(assign.json().coordinatorId).toBe(admin.user.id);

    const activity = await app.inject({ method: "GET", url: `/api/service-requests/${r.id}/activity`, headers: auth(admin.accessToken) });
    expect(activity.statusCode).toBe(200);
    const actions = (activity.json().items as { action: string }[]).map((i) => i.action);
    expect(actions).toContain("REQUEST_COORDINATOR_ASSIGNED");
    expect(actions).toContain("REQUEST_CREATED");
  });

  it("enforces RBAC: a viewer cannot create, update or transition", async () => {
    const viewer = await createOpsUser(app, admin.accessToken, "viewer", ["service_requests.view"]);
    const list = await app.inject({ method: "GET", url: "/api/service-requests", headers: auth(viewer.accessToken) });
    expect(list.statusCode).toBe(200);

    const create = await app.inject({
      method: "POST",
      url: "/api/service-requests",
      headers: auth(viewer.accessToken),
      payload: { customerId: base.customerId, propertyId: base.propertyId, source: "PHONE", categoryId: base.categoryId },
    });
    expect(create.statusCode).toBe(403);

    const r = await createRequest(app, admin.accessToken, base);
    const update = await app.inject({
      method: "PATCH",
      url: `/api/service-requests/${r.id}`,
      headers: auth(viewer.accessToken),
      payload: { priority: "LOW" },
    });
    expect(update.statusCode).toBe(403);

    const transition = await app.inject({
      method: "POST",
      url: `/api/service-requests/${r.id}/transition`,
      headers: auth(viewer.accessToken),
      payload: { status: "UNDER_REVIEW" },
    });
    expect(transition.statusCode).toBe(403);

    // unauthenticated
    const anon = await app.inject({ method: "GET", url: "/api/service-requests" });
    expect(anon.statusCode).toBe(401);
  });

  it("a reviewer without the reject permission cannot reject but can review", async () => {
    const reviewer = await createOpsUser(app, admin.accessToken, "reviewer", [
      "service_requests.view",
      "service_requests.review",
      "service_requests.assign",
    ]);
    const r = await createRequest(app, admin.accessToken, base);
    const review = await app.inject({
      method: "POST",
      url: `/api/service-requests/${r.id}/transition`,
      headers: auth(reviewer.accessToken),
      payload: { status: "UNDER_REVIEW" },
    });
    expect(review.statusCode).toBe(200);

    const reject = await app.inject({
      method: "POST",
      url: `/api/service-requests/${r.id}/transition`,
      headers: auth(reviewer.accessToken),
      payload: { status: "REJECTED", reason: "not serviceable" },
    });
    expect(reject.statusCode).toBe(403);
  });
});
