// PART 02 - INCENTIVES & DEDUCTIONS: create incentive, create
// deduction, approval workflow, prevent unauthorized approval,
// audit history, immutability of approved records (PART 02 §14).
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeApp, loginAdmin, login, auth, createUserWithRoles } from "./helpers.js";

let app: FastifyInstance;
let admin: Awaited<ReturnType<typeof loginAdmin>>;
let techId: string;
let approverlessToken: string | null = null; // ADMIN (no rewards.approve)

beforeAll(async () => {
  app = await makeApp();
  admin = await loginAdmin(app);
  const t = await app.inject({
    method: "POST",
    url: "/api/technicians",
    headers: auth(admin.accessToken),
    payload: { fullName: "Reward Technician", mobile: "01277776666", technicianType: "INDEPENDENT_CONTRACTOR" },
  });
  expect(t.statusCode).toBe(201);
  techId = t.json().id;
});
afterAll(async () => { await app.close(); });

describe("incentives and deductions", () => {
  it("creates an incentive record as DRAFT (no automatic effects)", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/rewards",
      headers: auth(admin.accessToken),
      payload: { technicianId: techId, recordType: "PERFORMANCE_BONUS", amount: 500, reason: "Excellent Q4 ratings" },
    });
    expect(res.statusCode).toBe(201);
    const r = res.json();
    expect(r.approvalStatus).toBe("DRAFT");
    expect(r.amount).toBe(500);
    expect(r.currency).toBe("EGP"); // base currency default
    expect(r.effectiveDirection).toBe("INCREASE");
  });

  it("creates a deduction and requires direction for OTHER_ADJUSTMENT", async () => {
    const deduction = await app.inject({
      method: "POST",
      url: "/api/rewards",
      headers: auth(admin.accessToken),
      payload: { technicianId: techId, recordType: "APPROVED_DEDUCTION", amount: 150, reason: "Damaged ladder" },
    });
    expect(deduction.statusCode).toBe(201);
    expect(deduction.json().effectiveDirection).toBe("DECREASE");

    const missingDirection = await app.inject({
      method: "POST",
      url: "/api/rewards",
      headers: auth(admin.accessToken),
      payload: { technicianId: techId, recordType: "OTHER_ADJUSTMENT", amount: 75 },
    });
    expect(missingDirection.statusCode).toBe(400);
    expect(missingDirection.json().error.code).toBe("DIRECTION_REQUIRED");

    const ok = await app.inject({
      method: "POST",
      url: "/api/rewards",
      headers: auth(admin.accessToken),
      payload: { technicianId: techId, recordType: "OTHER_ADJUSTMENT", amount: 75, direction: "DECREASE" },
    });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().effectiveDirection).toBe("DECREASE");
  });

  it("rejects negative amounts and disabled currencies", async () => {
    const negative = await app.inject({
      method: "POST",
      url: "/api/rewards",
      headers: auth(admin.accessToken),
      payload: { technicianId: techId, recordType: "PERFORMANCE_BONUS", amount: -5 },
    });
    expect(negative.statusCode).toBe(400);

    const badCurrency = await app.inject({
      method: "POST",
      url: "/api/rewards",
      headers: auth(admin.accessToken),
      payload: { technicianId: techId, recordType: "QUALITY_BONUS", amount: 100, currency: "XYZ" },
    });
    expect(badCurrency.statusCode).toBe(400);
    expect(badCurrency.json().error.code).toBe("INVALID_CURRENCY");
  });

  it("runs the full approval workflow DRAFT -> PENDING -> APPROVED", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/rewards",
      headers: auth(admin.accessToken),
      payload: { technicianId: techId, recordType: "EMERGENCY_JOB_BONUS", amount: 300, reason: "Midnight callout" },
    });
    const id = created.json().id;

    const submit = await app.inject({ method: "POST", url: `/api/rewards/${id}/submit`, headers: auth(admin.accessToken) });
    expect(submit.statusCode).toBe(200);
    expect(submit.json().approvalStatus).toBe("PENDING_APPROVAL");

    // PENDING records cannot be edited anymore
    const edit = await app.inject({
      method: "PATCH",
      url: `/api/rewards/${id}`,
      headers: auth(admin.accessToken),
      payload: { amount: 999 },
    });
    expect(edit.statusCode).toBe(409);

    const approve = await app.inject({ method: "POST", url: `/api/rewards/${id}/approve`, headers: auth(admin.accessToken) });
    expect(approve.statusCode).toBe(200);
    expect(approve.json().approvalStatus).toBe("APPROVED");
    expect(approve.json().approvedBy).toBe(admin.user.id);

    // APPROVED records are immutable (correction workflow = new record)
    const editApproved = await app.inject({
      method: "PATCH",
      url: `/api/rewards/${id}`,
      headers: auth(admin.accessToken),
      payload: { amount: 1 },
    });
    expect(editApproved.statusCode).toBe(409);
    expect(editApproved.json().error.code).toBe("REWARD_IMMUTABLE");
  });

  it("prevents unauthorized approval (ADMIN role lacks rewards.approve)", async () => {
    const user = await createUserWithRoles(app, admin.accessToken, {
      fullName: "Ops Admin",
      email: `ops-${Date.now()}@test.local`,
      roleCodes: ["ADMIN"],
    });
    approverlessToken = (await login(app, user.email, user.tempPassword!)).accessToken;

    const created = await app.inject({
      method: "POST",
      url: "/api/rewards",
      headers: auth(approverlessToken),
      payload: { technicianId: techId, recordType: "CUSTOMER_RATING_BONUS", amount: 200, submit: true },
    });
    // ADMIN has rewards.create -> allowed, goes straight to PENDING_APPROVAL
    expect(created.statusCode).toBe(201);
    expect(created.json().approvalStatus).toBe("PENDING_APPROVAL");

    const approve = await app.inject({ method: "POST", url: `/api/rewards/${created.json().id}/approve`, headers: auth(approverlessToken) });
    expect(approve.statusCode).toBe(403);
    expect(approve.json().error.code).toBe("FORBIDDEN");
  });

  it("rejects and cancels records with transition guards", async () => {
    const draft = await app.inject({
      method: "POST",
      url: "/api/rewards",
      headers: auth(admin.accessToken),
      payload: { technicianId: techId, recordType: "SPECIAL_INCENTIVE", amount: 80 },
    });
    const id = draft.json().id;

    // cannot approve a DRAFT directly
    const approveDraft = await app.inject({ method: "POST", url: `/api/rewards/${id}/approve`, headers: auth(admin.accessToken) });
    expect(approveDraft.statusCode).toBe(409);

    const cancel = await app.inject({ method: "POST", url: `/api/rewards/${id}/cancel`, headers: auth(admin.accessToken) });
    expect(cancel.statusCode).toBe(200);
    expect(cancel.json().approvalStatus).toBe("CANCELLED");
  });

  it("keeps audit history for reward transitions", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/audit?module=technicians&entityType=TechnicianReward&limit=100",
      headers: auth(admin.accessToken),
    });
    expect(res.statusCode).toBe(200);
    const actions = (res.json().items as { action: string }[]).map((i) => i.action);
    expect(actions).toContain("REWARD_CREATED");
    expect(actions).toContain("REWARD_PENDING_APPROVAL");
    expect(actions).toContain("REWARD_APPROVED");
    expect(actions).toContain("REWARD_CANCELLED");
  });

  it("lists rewards with filters (technician, status, type)", async () => {
    const res = await app.inject({
      method: "GET",
      url: `/api/rewards?technicianId=${techId}&approvalStatus=APPROVED&recordType=EMERGENCY_JOB_BONUS`,
      headers: auth(admin.accessToken),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().total).toBe(1);
  });
});
