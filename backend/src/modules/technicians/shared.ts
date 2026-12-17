// ============================================================
// Technicians module - shared helpers (PART 02 §5-§7)
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../../plugins/errors.js";
import { normalizePhone } from "../../services/phones.js";

export const TECHNICIAN_STATUSES = ["ACTIVE", "INACTIVE", "SUSPENDED", "ON_LEAVE", "UNAVAILABLE"] as const;
export const TECHNICIAN_TYPES = ["EMPLOYEE", "INDEPENDENT_CONTRACTOR"] as const;

const timeRegex = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Weekly working schedule: one entry per ISO weekday (1=Mon … 7=Sun). */
export const workScheduleSchema = z
  .array(
    z.object({
      day: z.number().int().min(1).max(7),
      active: z.boolean(),
      start: z.string().regex(timeRegex).default("09:00"),
      end: z.string().regex(timeRegex).default("17:00"),
    })
  )
  .max(7)
  .superRefine((entries, ctx) => {
    const days = new Set(entries.map((e) => e.day));
    if (days.size !== entries.length) {
      ctx.addIssue({ code: "custom", message: "Duplicate weekday entries in the schedule" });
    }
    for (const e of entries) {
      if (e.active && e.start >= e.end) {
        ctx.addIssue({ code: "custom", message: `Day ${e.day}: start time must be before end time` });
      }
    }
  });

export type WorkSchedule = z.infer<typeof workScheduleSchema>;

export const phoneSchema = z
  .string()
  .trim()
  .min(6, "Phone must have at least 6 digits")
  .max(30)
  .refine((s) => normalizePhone(s) !== null, "Enter a valid phone number");

export async function assertTechnician(app: FastifyInstance, tenantId: string, id: string) {
  const technician = await app.prisma.technician.findFirst({ where: { id, tenantId } });
  if (!technician) throw new AppError(404, "NOT_FOUND", "Technician not found");
  return technician;
}

/** Validate that all ids exist in the tenant; returns the rows. */
export async function assertCatalogRows<T extends { id: string }>(
  app: FastifyInstance,
  delegate: { findMany: (args: { where: { tenantId: string; id: { in: string[] } } }) => Promise<T[]> },
  tenantId: string,
  ids: string[]
): Promise<T[]> {
  const unique = [...new Set(ids)];
  const rows = await delegate.findMany({ where: { tenantId, id: { in: unique } } });
  if (rows.length !== unique.length) {
    throw new AppError(400, "INVALID_REFERENCE", "One or more referenced records do not exist in this tenant");
  }
  return rows;
}

/** Start of a UTC day for a Date (leaves are day-precision, inclusive). */
export function startOfDay(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

export function addDays(d: Date, days: number): Date {
  return new Date(d.getTime() + days * 86_400_000);
}
