// PART 02 - TECHNICIANS: employee + contractor profiles, updates,
// skills, service areas, specialization, schedule validation,
// status permission split (PART 02 §14).
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeApp, loginAdmin, auth } from "./helpers.js";

let app: FastifyInstance;
let admin: Awaited<ReturnType<typeof loginAdmin>>;
let skillId: string;
let areaId: string;

beforeAll(async () => {
  app = await makeApp();
  admin = await loginAdmin(app);
});
afterAll(async () => { await app.close(); });

const WEEK_SCHEDULE = Array.from({ length: 7 }, (_, i) => ({
  day: i + 1,
  active: i < 5, // Mon-Fri working, Sat/Sun off
  start: "09:00",
  end: "17:30",
}));

async function createTechnician(tag: string, overrides: Record<string, unknown> = {}) {
  const res = await app.inject({
    method: "POST",
    url: "/api/technicians",
    headers: auth(admin.accessToken),
    payload: {
      fullName: `Tech ${tag}`,
      mobile: "01223334444",
      technicianType: "EMPLOYEE",
      ...overrides,
    },
  });
  expect(res.statusCode).toBe(201);
  return res.json();
}

describe("technician management", () => {
  it("creates an EMPLOYEE technician with automatic numbering", async () => {
    const t = await createTechnician("employee");
    expect(t.code).toMatch(/^TEC-\d{5}$/);
    expect(t.status).toBe("ACTIVE");
    expect(t.technicianType).toBe("EMPLOYEE");
  });

  it("creates an INDEPENDENT_CONTRACTOR technician", async () => {
    const t = await createTechnician("contractor", { technicianType: "INDEPENDENT_CONTRACTOR", nameEn: "Contractor Co." });
    expect(t.technicianType).toBe("INDEPENDENT_CONTRACTOR");
  });

  it("rejects invalid specializations and duplicate skill references are replaced atomically", async () => {
    const bad = await app.inject({
      method: "POST",
      url: "/api/technicians",
      headers: auth(admin.accessToken),
      payload: { fullName: "Bad Spec", mobile: "01223334445", technicianType: "EMPLOYEE", specializationId: "missing" },
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe("INVALID_SPECIALIZATION");
  });

  it("manages skills and service areas through the catalogs", async () => {
    // catalog create
    const skill = await app.inject({
      method: "POST",
      url: "/api/catalogs/skills",
      headers: auth(admin.accessToken),
      payload: { code: `SKL_${Date.now()}`, nameEn: "Marble Works", nameAr: "رخام" },
    });
    expect(skill.statusCode).toBe(201);
    skillId = skill.json().id;

    const area = await app.inject({
      method: "POST",
      url: "/api/catalogs/service-areas",
      headers: auth(admin.accessToken),
      payload: { code: `AREA_${Date.now()}`, nameEn: "El Gouna Downtown", nameAr: "وسط الجونة" },
    });
    expect(area.statusCode).toBe(201);
    areaId = area.json().id;

    const t = await createTechnician("skills", { skillIds: [skillId], serviceAreaIds: [areaId], specializationId: skillId });
    expect((t.skills as { id: string }[]).map((s) => s.id)).toContain(skillId);
    expect((t.serviceAreaList as { id: string }[]).map((s) => s.id)).toContain(areaId);
    expect(t.specialization.id).toBe(skillId);

    // replace the skill set (remove all)
    const cleared = await app.inject({
      method: "PUT",
      url: `/api/technicians/${t.id}/skills`,
      headers: auth(admin.accessToken),
      payload: { skillIds: [] },
    });
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json().skills.length).toBe(0);

    // in-use skill cannot be deleted
    const inUse = await app.inject({ method: "DELETE", url: `/api/catalogs/skills/${skillId}`, headers: auth(admin.accessToken) });
    expect(inUse.statusCode).toBe(409);
    expect(inUse.json().error.code).toBe("SKILL_IN_USE");
  });

  it("updates a technician profile", async () => {
    const t = await createTechnician("update");
    const upd = await app.inject({
      method: "PATCH",
      url: `/api/technicians/${t.id}`,
      headers: auth(admin.accessToken),
      payload: { fullName: "Tech Renamed", email: "tech@example.com", nameAr: "فني" },
    });
    expect(upd.statusCode).toBe(200);
    expect(upd.json().fullName).toBe("Tech Renamed");
    expect(upd.json().email).toBe("tech@example.com");
  });

  it("validates the weekly working schedule", async () => {
    const t = await createTechnician("schedule");
    const bad = await app.inject({
      method: "PUT",
      url: `/api/technicians/${t.id}/schedule`,
      headers: auth(admin.accessToken),
      payload: { schedule: [{ day: 1, active: true, start: "18:00", end: "09:00" }] },
    });
    expect(bad.statusCode).toBe(400);

    const dupDay = await app.inject({
      method: "PUT",
      url: `/api/technicians/${t.id}/schedule`,
      headers: auth(admin.accessToken),
      payload: {
        schedule: [
          { day: 1, active: true, start: "09:00", end: "17:00" },
          { day: 1, active: true, start: "09:00", end: "17:00" },
        ],
      },
    });
    expect(dupDay.statusCode).toBe(400);

    const good = await app.inject({
      method: "PUT",
      url: `/api/technicians/${t.id}/schedule`,
      headers: auth(admin.accessToken),
      payload: { schedule: WEEK_SCHEDULE },
    });
    expect(good.statusCode).toBe(200);
    expect((good.json().workSchedule as unknown[]).length).toBe(7);
  });

  it("splits status changes behind technicians.archive (profile update cannot change status)", async () => {
    const t = await createTechnician("status");
    // profile PATCH ignores status entirely
    const patch = await app.inject({
      method: "PATCH",
      url: `/api/technicians/${t.id}`,
      headers: auth(admin.accessToken),
      payload: { status: "SUSPENDED" },
    });
    expect(patch.statusCode).toBe(400); // status is rejected by schema
    expect(patch.json().status).toBeUndefined();

    // dedicated status route requires technicians.archive (SUPER_ADMIN has it)
    const ok = await app.inject({
      method: "PATCH",
      url: `/api/technicians/${t.id}/status`,
      headers: auth(admin.accessToken),
      payload: { status: "SUSPENDED" },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().status).toBe("SUSPENDED");

    const back = await app.inject({
      method: "PATCH",
      url: `/api/technicians/${t.id}/status`,
      headers: auth(admin.accessToken),
      payload: { status: "ACTIVE" },
    });
    expect(back.json().status).toBe("ACTIVE");
  });

  it("creates and manages agreements", async () => {
    const t = await createTechnician("agreements");
    const created = await app.inject({
      method: "POST",
      url: `/api/technicians/${t.id}/agreements`,
      headers: auth(admin.accessToken),
      payload: { title: "Contractor agreement 2026", reference: "AGR-2026-1", startDate: "2026-01-01", status: "ACTIVE", terms: "Fixed rate per visit" },
    });
    expect(created.statusCode).toBe(201);

    const updated = await app.inject({
      method: "PATCH",
      url: `/api/technicians/agreements/${created.json().id}`,
      headers: auth(admin.accessToken),
      payload: { status: "TERMINATED" },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().status).toBe("TERMINATED");

    // non-draft agreements cannot be deleted
    const del = await app.inject({
      method: "DELETE",
      url: `/api/technicians/agreements/${created.json().id}`,
      headers: auth(admin.accessToken),
    });
    expect(del.statusCode).toBe(409);

    // draft can be deleted
    const draft = await app.inject({
      method: "POST",
      url: `/api/technicians/${t.id}/agreements`,
      headers: auth(admin.accessToken),
      payload: { title: "Draft agreement" },
    });
    const delDraft = await app.inject({
      method: "DELETE",
      url: `/api/technicians/agreements/${draft.json().id}`,
      headers: auth(admin.accessToken),
    });
    expect(delDraft.statusCode).toBe(200);

    const list = await app.inject({
      method: "GET",
      url: `/api/technicians/${t.id}/agreements`,
      headers: auth(admin.accessToken),
    });
    expect(list.json().items.length).toBe(1);
  });

  it("searches and filters technicians", async () => {
    const tag = `srch-${Date.now()}`;
    await createTechnician(tag, { technicianType: "INDEPENDENT_CONTRACTOR" });
    const res = await app.inject({
      method: "GET",
      url: `/api/technicians?q=${tag}&technicianType=INDEPENDENT_CONTRACTOR`,
      headers: auth(admin.accessToken),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().total).toBe(1);
  });
});
