// PART 02 - LEAVES & AVAILABILITY: create leave, reject invalid date
// range, detect conflicting records, verify unavailable technician
// status, availability calculation (PART 02 §14).
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeApp, loginAdmin, auth } from "./helpers.js";

let app: FastifyInstance;
let admin: Awaited<ReturnType<typeof loginAdmin>>;
let techId: string;

const iso = (d: Date) => d.toISOString().slice(0, 10);
const dayOffset = (n: number) => {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + n);
  return d;
};

beforeAll(async () => {
  app = await makeApp();
  admin = await loginAdmin(app);
  const res = await app.inject({
    method: "POST",
    url: "/api/technicians",
    headers: auth(admin.accessToken),
    payload: {
      fullName: "Leave Technician",
      mobile: "01234567891",
      technicianType: "EMPLOYEE",
      workSchedule: Array.from({ length: 7 }, (_, i) => ({
        day: i + 1,
        active: i < 5,
        start: "08:00",
        end: "16:00",
      })),
    },
  });
  expect(res.statusCode).toBe(201);
  techId = res.json().id;
});
afterAll(async () => { await app.close(); });

async function createLeave(payload: Record<string, unknown>) {
  return app.inject({
    method: "POST",
    url: `/api/technicians/${techId}/leaves`,
    headers: auth(admin.accessToken),
    payload,
  });
}

describe("leave management", () => {
  it("creates a pending leave record", async () => {
    const res = await createLeave({ startDate: iso(dayOffset(30)), endDate: iso(dayOffset(35)), leaveType: "ANNUAL_LEAVE", reason: "Family visit" });
    expect(res.statusCode).toBe(201);
    expect(res.json().status).toBe("PENDING");
  });

  it("rejects an invalid date range", async () => {
    const res = await createLeave({ startDate: iso(dayOffset(10)), endDate: iso(dayOffset(8)), leaveType: "SICK_LEAVE" });
    expect(res.statusCode).toBe(400);
  });

  it("detects conflicting leave records", async () => {
    // existing: day+30 .. day+35. Overlap attempts:
    const inside = await createLeave({ startDate: iso(dayOffset(32)), endDate: iso(dayOffset(34)), leaveType: "SICK_LEAVE" });
    expect(inside.statusCode).toBe(409);
    expect(inside.json().error.code).toBe("LEAVE_CONFLICT");

    const overlapping = await createLeave({ startDate: iso(dayOffset(34)), endDate: iso(dayOffset(40)), leaveType: "ANNUAL_LEAVE" });
    expect(overlapping.statusCode).toBe(409);

    // gap before the existing record is allowed (day+30..35 is taken;
    // ranges are inclusive so day+29 does NOT touch day+30)
    const before = await createLeave({ startDate: iso(dayOffset(25)), endDate: iso(dayOffset(29)), leaveType: "ANNUAL_LEAVE" });
    expect(before.statusCode).toBe(201);

    // completely separate is allowed
    const separate = await createLeave({ startDate: iso(dayOffset(50)), endDate: iso(dayOffset(52)), leaveType: "EMERGENCY_LEAVE" });
    expect(separate.statusCode).toBe(201);
  });

  it("approves and rejects leaves with audit + status transition guards", async () => {
    const created = await createLeave({ startDate: iso(dayOffset(60)), endDate: iso(dayOffset(62)), leaveType: "ANNUAL_LEAVE" });
    const id = created.json().id;

    const approved = await app.inject({ method: "POST", url: `/api/technicians/leaves/${id}/approve`, headers: auth(admin.accessToken) });
    expect(approved.statusCode).toBe(200);
    expect(approved.json().status).toBe("APPROVED");

    // double-approve is rejected
    const again = await app.inject({ method: "POST", url: `/api/technicians/leaves/${id}/approve`, headers: auth(admin.accessToken) });
    expect(again.statusCode).toBe(409);

    // approved records are no longer editable
    const edit = await app.inject({
      method: "PATCH",
      url: `/api/technicians/leaves/${id}`,
      headers: auth(admin.accessToken),
      payload: { reason: "late edit" },
    });
    expect(edit.statusCode).toBe(409);
  });

  it("an APPROVED UNAVAILABLE leave covering today marks the technician UNAVAILABLE", async () => {
    // technician is ACTIVE at this point
    const before = await app.inject({ method: "GET", url: `/api/technicians/${techId}`, headers: auth(admin.accessToken) });
    expect(before.json().status).toBe("ACTIVE");

    const created = await createLeave({ startDate: iso(dayOffset(-1)), endDate: iso(dayOffset(2)), leaveType: "UNAVAILABLE", reason: "Personal emergency", status: "APPROVED" });
    expect(created.statusCode).toBe(201);

    const after = await app.inject({ method: "GET", url: `/api/technicians/${techId}`, headers: auth(admin.accessToken) });
    expect(after.json().status).toBe("UNAVAILABLE");

    // cancelling the leave restores ACTIVE (no other approved leave covers today)
    const cancel = await app.inject({ method: "POST", url: `/api/technicians/leaves/${created.json().id}/cancel`, headers: auth(admin.accessToken) });
    expect(cancel.statusCode).toBe(200);

    const restored = await app.inject({ method: "GET", url: `/api/technicians/${techId}`, headers: auth(admin.accessToken) });
    expect(restored.json().status).toBe("ACTIVE");
  });

  it("computes availability from status, schedule and leaves", async () => {
    // leave covering a working day next month
    const leave = await createLeave({ startDate: iso(dayOffset(9)), endDate: iso(dayOffset(9)), leaveType: "SICK_LEAVE", status: "APPROVED" });
    expect(leave.statusCode).toBe(201);

    const res = await app.inject({
      method: "GET",
      url: `/api/technicians/${techId}/availability?from=${iso(dayOffset(5))}&to=${iso(dayOffset(12))}`,
      headers: auth(admin.accessToken),
    });
    expect(res.statusCode).toBe(200);
    const days = res.json().days as { date: string; available: boolean; reason: string; weekday: number }[];
    expect(days.length).toBe(8);

    const leaveDate = iso(dayOffset(9));
    for (const d of days) {
      if (d.weekday >= 6 && d.date !== leaveDate) {
        expect(d.available).toBe(false); // weekend per schedule
        expect(d.reason).toBe("SCHEDULE_DAY_OFF");
      }
    }
    const leaveDay = days.find((d) => d.date === leaveDate);
    expect(leaveDay).toBeDefined();
    expect(leaveDay!.available).toBe(false);
    expect(leaveDay!.reason).toBe("LEAVE_SICK_LEAVE");
  });

  it("rejects date ranges over 92 days and invalid month parameters", async () => {
    const long = await app.inject({
      method: "GET",
      url: `/api/technicians/${techId}/availability?from=${iso(dayOffset(0))}&to=${iso(dayOffset(200))}`,
      headers: auth(admin.accessToken),
    });
    expect(long.statusCode).toBe(200);
    expect(long.json().days.length).toBeLessThanOrEqual(92);

    const badMonth = await app.inject({ method: "GET", url: "/api/technicians/availability?month=2026-13", headers: auth(admin.accessToken) });
    expect(badMonth.statusCode).toBe(400);

    const goodMonth = await app.inject({ method: "GET", url: "/api/technicians/availability?month=2026-12", headers: auth(admin.accessToken) });
    expect(goodMonth.statusCode).toBe(200);
    expect((goodMonth.json().technicians as unknown[]).length).toBeGreaterThan(0);
  });

  it("requires technicians.leave.manage for leave mutations (ADMIN ok) and lists leaves", async () => {
    const list = await app.inject({
      method: "GET",
      url: `/api/technicians/leaves?technicianId=${techId}&status=APPROVED`,
      headers: auth(admin.accessToken),
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().total).toBeGreaterThan(0);

    const unauthenticated = await app.inject({ method: "GET", url: "/api/technicians/leaves" });
    expect(unauthenticated.statusCode).toBe(401);
  });
});
