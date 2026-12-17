// PART 02 - SERVICE CATALOG: create category, create service, assign
// required skills, enable/disable (PART 02 §14).
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeApp, loginAdmin, auth } from "./helpers.js";

let app: FastifyInstance;
let admin: Awaited<ReturnType<typeof loginAdmin>>;
let skillId: string;

beforeAll(async () => {
  app = await makeApp();
  admin = await loginAdmin(app);
  const skill = await app.inject({
    method: "POST",
    url: "/api/catalogs/skills",
    headers: auth(admin.accessToken),
    payload: { code: `SVC_SKL_${Date.now()}`, nameEn: "Freon Handling" },
  });
  skillId = skill.json().id;
});
afterAll(async () => { await app.close(); });

describe("service catalog", () => {
  it("seeds the five initial categories and lets admins add more", async () => {
    const list = await app.inject({ method: "GET", url: "/api/services/categories", headers: auth(admin.accessToken) });
    expect(list.statusCode).toBe(200);
    const codes = (list.json().items as { code: string }[]).map((c) => c.code);
    expect(codes).toContain("AIR_CONDITIONING");
    expect(codes).toContain("PLUMBING");
    expect(codes).toContain("ELECTRICAL");
    expect(codes).toContain("APPLIANCES");
    expect(codes).toContain("GENERAL_MAINTENANCE");

    const created = await app.inject({
      method: "POST",
      url: "/api/services/categories",
      headers: auth(admin.accessToken),
      payload: { code: `POOL_${Date.now()}`, nameEn: "Pool Maintenance", nameAr: "صيانة حمامات السباحة", sortOrder: 6 },
    });
    expect(created.statusCode).toBe(201);

    const dup = await app.inject({
      method: "POST",
      url: "/api/services/categories",
      headers: auth(admin.accessToken),
      payload: { code: "PLUMBING", nameEn: "Duplicate" },
    });
    expect(dup.statusCode).toBe(409);
  });

  it("creates a service with required skills in a category", async () => {
    const categories = await app.inject({ method: "GET", url: "/api/services/categories", headers: auth(admin.accessToken) });
    const ac = (categories.json().items as { code: string; id: string }[]).find((c) => c.code === "AIR_CONDITIONING")!;

    const created = await app.inject({
      method: "POST",
      url: "/api/services",
      headers: auth(admin.accessToken),
      payload: {
        code: `SVC_${Date.now()}`,
        categoryId: ac.id,
        nameEn: "Split AC Deep Cleaning",
        nameAr: "تنظيف التكييف السبليت",
        estimatedDurationMinutes: 90,
        skillIds: [skillId],
      },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().status).toBe("ACTIVE");
    expect((created.json().skillList as { id: string }[]).map((s) => s.id)).toContain(skillId);

    // invalid category and skill references are rejected
    const badCategory = await app.inject({
      method: "POST",
      url: "/api/services",
      headers: auth(admin.accessToken),
      payload: { code: `SVC_BAD_${Date.now()}`, categoryId: "missing", nameEn: "Bad", skillIds: [] },
    });
    expect(badCategory.statusCode).toBe(400);

    const badSkill = await app.inject({
      method: "POST",
      url: "/api/services",
      headers: auth(admin.accessToken),
      payload: { code: `SVC_BAD2_${Date.now()}`, categoryId: ac.id, nameEn: "Bad", skillIds: ["missing"] },
    });
    expect(badSkill.statusCode).toBe(400);
  });

  it("enables and disables services", async () => {
    const categories = await app.inject({ method: "GET", url: "/api/services/categories", headers: auth(admin.accessToken) });
    const plumbing = (categories.json().items as { code: string; id: string }[]).find((c) => c.code === "PLUMBING")!;
    const created = await app.inject({
      method: "POST",
      url: "/api/services",
      headers: auth(admin.accessToken),
      payload: { code: `PIPE_${Date.now()}`, categoryId: plumbing.id, nameEn: "Pipe Replacement", estimatedDurationMinutes: 120 },
    });
    const id = created.json().id;

    const disable = await app.inject({
      method: "POST",
      url: `/api/services/${id}/status`,
      headers: auth(admin.accessToken),
      payload: { status: "INACTIVE" },
    });
    expect(disable.statusCode).toBe(200);
    expect(disable.json().status).toBe("INACTIVE");

    const enable = await app.inject({
      method: "POST",
      url: `/api/services/${id}/status`,
      headers: auth(admin.accessToken),
      payload: { status: "ACTIVE" },
    });
    expect(enable.json().status).toBe("ACTIVE");

    // disabled services disappear from the default filtered list
    await app.inject({
      method: "POST",
      url: `/api/services/${id}/status`,
      headers: auth(admin.accessToken),
      payload: { status: "INACTIVE" },
    });
    const activeOnly = await app.inject({ method: "GET", url: "/api/services?status=ACTIVE", headers: auth(admin.accessToken) });
    expect((activeOnly.json().items as { id: string }[]).some((s) => s.id === id)).toBe(false);
  });

  it("refuses to delete a category that still has services", async () => {
    const categories = await app.inject({ method: "GET", url: "/api/services/categories", headers: auth(admin.accessToken) });
    const ac = (categories.json().items as { code: string; id: string; serviceCount: number }[]).find((c) => c.code === "AIR_CONDITIONING")!;
    expect(ac.serviceCount).toBeGreaterThan(0);

    const del = await app.inject({ method: "DELETE", url: `/api/services/categories/${ac.id}`, headers: auth(admin.accessToken) });
    expect(del.statusCode).toBe(409);
    expect(del.json().error.code).toBe("CATEGORY_IN_USE");
  });

  it("searches and filters services", async () => {
    const all = await app.inject({ method: "GET", url: "/api/services?limit=100", headers: auth(admin.accessToken) });
    expect(all.statusCode).toBe(200);
    expect(all.json().total).toBeGreaterThan(0);

    const bySkill = await app.inject({ method: "GET", url: `/api/services?skillId=${skillId}`, headers: auth(admin.accessToken) });
    expect(bySkill.json().total).toBeGreaterThan(0);
  });
});
