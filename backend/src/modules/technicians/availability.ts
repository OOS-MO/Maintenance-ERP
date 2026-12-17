// ============================================================
// /api/technicians/availability - Availability calendar (PART 02 §6)
//
// The future Scheduling PART (PART 03) will call these endpoints to
// decide whether a technician is available on a given date/time.
// Availability = technician status + weekly schedule + open leave
// records. No payroll or statutory rules involved.
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../../plugins/errors.js";
import { startOfDay, addDays, assertTechnician, workScheduleSchema } from "./shared.js";
import type { WorkSchedule } from "./shared.js";

export interface DayAvailability {
  date: string; // YYYY-MM-DD
  weekday: number; // ISO 1=Mon … 7=Sun
  available: boolean;
  reason: string;
}

/** ISO weekday 1..7 (Mon..Sun) for a UTC date. */
function isoWeekday(d: Date): number {
  const js = d.getUTCDay(); // 0=Sun
  return js === 0 ? 7 : js;
}

export function computeDayAvailability(
  date: Date,
  technician: { status: string; workSchedule: unknown },
  leaves: { startDate: Date; endDate: Date; status: string; leaveType: string }[]
): DayAvailability {
  const day = startOfDay(date);
  const iso = isoWeekday(day);
  const base: DayAvailability = { date: day.toISOString().slice(0, 10), weekday: iso, available: false, reason: "" };

  // 1. Global technician status
  if (["INACTIVE", "SUSPENDED", "UNAVAILABLE"].includes(technician.status)) {
    base.reason = `STATUS_${technician.status}`;
    return base;
  }

  // 2. Leave records covering the day
  const covering = leaves.find((l) => startOfDay(l.startDate) <= day && day <= startOfDay(l.endDate));
  if (covering) {
    base.reason = covering.status === "APPROVED" ? `LEAVE_${covering.leaveType}` : "LEAVE_PENDING";
    return base;
  }

  // 3. Weekly schedule (when defined)
  const parsedSchedule = technician.workSchedule ? workScheduleSchema.safeParse(technician.workSchedule) : null;
  const schedule = parsedSchedule?.success ? (parsedSchedule.data as WorkSchedule) : null;
  if (schedule) {
    const entry = schedule.find((e) => e.day === iso);
    if (!entry || !entry.active) {
      base.reason = "SCHEDULE_DAY_OFF";
      return base;
    }
    base.available = true;
    base.reason = `WORKING_${entry.start}_${entry.end}`;
    return base;
  }

  // 4. No schedule defined: available (status + leaves already checked)
  base.available = true;
  base.reason = "NO_SCHEDULE";
  return base;
}

export default async function availabilityRoutes(app: FastifyInstance) {
  // ---------------- Per-technician availability range ----------------
  app.get<{ Params: { id: string } }>(
    "/:id/availability",
    { preHandler: [app.requirePermission("technicians.read")] },
    async (req) => {
      const q = z
        .object({
          from: z.string().optional(),
          to: z.string().optional(),
        })
        .parse(req.query);
      const tenantId = req.user!.tenantId;
      const technician = await assertTechnician(app, tenantId, req.params.id);

      const from = q.from ? startOfDay(new Date(q.from)) : startOfDay(new Date());
      const to = q.to ? startOfDay(new Date(q.to)) : addDays(from, 13);
      if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) throw new AppError(400, "VALIDATION", "Invalid date range");
      if (to < from) throw new AppError(400, "VALIDATION", "to: must not be before from");
      const maxTo = addDays(from, 91);
      const effectiveTo = to > maxTo ? maxTo : to;

      const leaves = await app.prisma.technicianLeave.findMany({
        where: {
          tenantId,
          technicianId: technician.id,
          status: { in: ["PENDING", "APPROVED"] },
          startDate: { lte: addDays(effectiveTo, 1) },
          endDate: { gte: from },
        },
      });

      const days: DayAvailability[] = [];
      for (let d = from; d <= effectiveTo; d = addDays(d, 1)) {
        days.push(computeDayAvailability(d, technician, leaves));
      }

      return {
        technician: { id: technician.id, code: technician.code, fullName: technician.fullName, status: technician.status },
        workSchedule: technician.workSchedule ?? null,
        from: from.toISOString().slice(0, 10),
        to: effectiveTo.toISOString().slice(0, 10),
        days,
      };
    }
  );

  // ---------------- Month calendar across technicians ----------------
  app.get("/availability", { preHandler: [app.requirePermission("technicians.read")] }, async (req) => {
    const q = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "month: use YYYY-MM") }).parse(req.query);
    const tenantId = req.user!.tenantId;
    const [y, m] = q.month.split("-").map(Number);
    const from = new Date(Date.UTC(y, m - 1, 1));
    const to = new Date(Date.UTC(y, m, 0)); // last day of month

    const technicians = await app.prisma.technician.findMany({
      where: { tenantId, status: { not: "INACTIVE" } },
      include: {
        specialization: { select: { id: true, code: true, nameEn: true } },
        serviceAreas: { select: { serviceArea: { select: { id: true, code: true, nameEn: true } } } },
      },
      orderBy: { fullName: "asc" },
    });
    const leaves = await app.prisma.technicianLeave.findMany({
      where: {
        tenantId,
        status: { in: ["PENDING", "APPROVED"] },
        startDate: { lte: addDays(to, 1) },
        endDate: { gte: from },
      },
    });

    const byTech = new Map<string, typeof leaves>();
    for (const l of leaves) {
      const list = byTech.get(l.technicianId) ?? [];
      list.push(l);
      byTech.set(l.technicianId, list);
    }

    const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return {
      month: q.month,
      technicians: technicians.map((t) => ({
        id: t.id,
        code: t.code,
        fullName: t.fullName,
        status: t.status,
        specialization: t.specialization,
        serviceAreas: t.serviceAreas.map((s) => s.serviceArea),
        workSchedule: t.workSchedule ?? null,
        days: Array.from({ length: daysInMonth }, (_, i) =>
          computeDayAvailability(new Date(Date.UTC(y, m - 1, i + 1)), t, byTech.get(t.id) ?? [])
        ),
      })),
    };
  });
}
