// ============================================================
// /api/scheduling - Module E: Scheduling & Dispatch (PART 03 §8)
//
// - Daily / weekly calendar + technician / work-order calendars
// - Unassigned + overdue work-order views
// - Slots validated against PART 02 availability data (status,
//   weekly schedule, leave) in the company's configured timezone
// - Overlapping active slots prevented by default; override needs
//   scheduling.override + a mandatory reason
// - Rescheduling appends: the old slot is superseded, the new row
//   carries a mandatory reschedule reason (full history kept)
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { parseBody } from "../../services/list-query.js";
import { getPricingSettings } from "../../services/settings.js";
import { assertWorkOrder, localDayRange, getCompanyTimezone, lockTechnician } from "./shared.js";
import { findBillableQuotation } from "../commercial/shared.js";
import { computeDayAvailability } from "../technicians/availability.js";
import { addDays, startOfDay } from "../technicians/shared.js";
import { notifyEvent } from "../notifications/queue.js";

const slotBase = z.object({
  scheduledStart: z.coerce.date(),
  scheduledEnd: z.coerce.date(),
  notes: z.string().trim().max(2000).optional().default(""),
  overrideReason: z.string().trim().max(2000).optional(),
});

/** Active (not superseded) slots for a technician overlapping [a,b). */
async function findOverlappingSlots(
  app: FastifyInstance,
  tenantId: string,
  technicianId: string,
  start: Date,
  end: Date,
  excludeSlotId?: string
) {
  return app.prisma.workOrderSchedule.findMany({
    where: {
      tenantId,
      technicianId,
      supersededAt: null,
      id: excludeSlotId ? { not: excludeSlotId } : undefined,
      scheduledStart: { lt: end },
      scheduledEnd: { gt: start },
    },
    include: { workOrder: { select: { workOrderNumber: true, status: true } } },
  });
}

export default async function schedulingRoutes(app: FastifyInstance) {
  // ---------------- Calendar (slots with context) ----------------
  app.get("/calendar", { preHandler: [app.requirePermission("scheduling.view")] }, async (req) => {
    const q = z
      .object({
        from: z.string().optional(),
        to: z.string().optional(),
        technicianId: z.string().optional(),
      })
      .parse(req.query);
    const tenantId = req.user!.tenantId;
    const from = q.from ? startOfDay(new Date(q.from)) : startOfDay(new Date());
    const to = q.to ? addDays(startOfDay(new Date(q.to)), 1) : addDays(from, 7);
    if (to <= from) throw new AppError(400, "VALIDATION", "to must be after from");

    const slots = await app.prisma.workOrderSchedule.findMany({
      where: {
        tenantId,
        supersededAt: null,
        scheduledStart: { lt: to },
        scheduledEnd: { gt: from },
        ...(q.technicianId ? { technicianId: q.technicianId } : {}),
      },
      include: {
        technician: { select: { id: true, code: true, fullName: true, status: true } },
        workOrder: {
          select: {
            id: true, workOrderNumber: true, status: true, priority: true, jobDescription: true,
            plannedStartDate: true, plannedCompletionDate: true, actualStartDate: true, actualCompletionDate: true,
            customer: { select: { id: true, code: true, firstName: true, lastName: true, companyName: true } },
            property: { select: { id: true, code: true, name: true } },
          },
        },
      },
      orderBy: { scheduledStart: "asc" },
    });
    return { from: from.toISOString(), to: to.toISOString(), slots };
  });

  // ---------------- Unassigned work orders ----------------
  app.get("/unassigned", { preHandler: [app.requirePermission("scheduling.view")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const items = await app.prisma.workOrder.findMany({
      where: {
        tenantId,
        deletedAt: null,
        primaryTechnicianId: null,
        status: { in: ["DRAFT", "PENDING_APPROVAL", "APPROVED", "READY_FOR_ASSIGNMENT"] },
      },
      include: {
        customer: { select: { id: true, code: true, firstName: true, lastName: true, companyName: true } },
        property: { select: { id: true, name: true } },
        category: { select: { id: true, nameEn: true } },
      },
      orderBy: { createdAt: "asc" },
      take: 100,
    });
    return { items };
  });

  // ---------------- Overdue work orders ----------------
  app.get("/overdue", { preHandler: [app.requirePermission("scheduling.view")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const now = new Date();
    const items = await app.prisma.workOrder.findMany({
      where: {
        tenantId,
        deletedAt: null,
        plannedCompletionDate: { lt: now },
        status: { in: ["READY_FOR_ASSIGNMENT", "ASSIGNED", "SCHEDULED", "ACCEPTED_BY_TECHNICIAN", "IN_PROGRESS", "ON_HOLD", "PENDING_CUSTOMER", "PENDING_PARTS"] },
      },
      include: {
        customer: { select: { id: true, code: true, firstName: true, lastName: true, companyName: true } },
        property: { select: { id: true, name: true } },
        primaryTechnician: { select: { id: true, fullName: true } },
      },
      orderBy: { plannedCompletionDate: "asc" },
      take: 100,
    });
    return { items };
  });

  // ---------------- Create a slot ----------------
  app.post<{ Params: { workOrderId: string } }>("/work-orders/:workOrderId/slots", { preHandler: [app.requirePermission("scheduling.create")] }, async (req, reply) => {
    const body = parseBody(slotBase, req.body);
    const tenantId = req.user!.tenantId;
    if (body.scheduledEnd <= body.scheduledStart) throw new AppError(400, "VALIDATION", "scheduledEnd must be after scheduledStart");

    const wo = await assertWorkOrder(app.prisma, tenantId, req.params.workOrderId);

    const existingActive = await app.prisma.workOrderSchedule.findFirst({
      where: { tenantId, workOrderId: wo.id, supersededAt: null },
    });
    if (existingActive) {
      throw new AppError(409, "ALREADY_SCHEDULED", `An active slot exists (${existingActive.scheduledStart.toISOString()}) - use reschedule`);
    }

    // The slot owner must be the assigned technician - checked BEFORE
    // the status check so a forgotten assignment produces the clearest
    // error (NO_ASSIGNED_TECHNICIAN, not a generic status error).
    const assignment = await app.prisma.workOrderAssignment.findFirst({
      where: { tenantId, workOrderId: wo.id, technicianId: wo.primaryTechnicianId ?? "", status: { in: ["PENDING_ACCEPTANCE", "ACCEPTED"] } },
    });
    if (!assignment) {
      throw new AppError(409, "NO_ASSIGNED_TECHNICIAN", "Assign a technician before scheduling (slot owner must be the assigned technician)");
    }

    if (!["ASSIGNED", "SCHEDULED", "ACCEPTED_BY_TECHNICIAN"].includes(wo.status)) {
      throw new AppError(409, "WO_NOT_SCHEDULABLE", `Work orders in status ${wo.status} cannot be scheduled`);
    }

    // PART 04 §9: scheduling consistency - a job priced as an urgent
    // same-day visit must be scheduled on the same LOCAL day as the
    // quotation's planned date (block when billing.enforceUrgentSameDay
    // is enabled; the default is warn-only = disabled).
    const billableQuotation = await findBillableQuotation(app.prisma, tenantId, wo);
    if (billableQuotation) {
      const pricing = await getPricingSettings(app, tenantId);
      const quotation = billableQuotation;
      const urgentPriced =
        quotation &&
        (quotation.priority === "URGENT" || quotation.priority === "EMERGENCY") &&
        pricing.surcharges.urgentPriorities.includes(quotation.priority);
      if (quotation && urgentPriced && pricing.billing.enforceUrgentSameDay) {
        const tz = await getCompanyTimezone(app, tenantId);
        const reference = quotation.scheduledFor ?? quotation.createdAt;
        const scheduledDay = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(body.scheduledStart);
        const referenceDay = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(reference);
        if (scheduledDay !== referenceDay) {
          throw new AppError(
            409,
            "URGENT_SAME_DAY_REQUIRED",
            `This job was priced as an urgent same-day visit - it must be scheduled on ${referenceDay} (company timezone), not ${scheduledDay}`
          );
        }
      }
    }

    const tz = await getCompanyTimezone(app, tenantId);
    const result = await app.prisma.$transaction(async (tx) => {
      await lockTechnician(tx, assignment.technicianId);

      const technician = await tx.technician.findFirst({ where: { id: assignment.technicianId, tenantId } });
      if (!technician) throw new AppError(404, "NOT_FOUND", "Technician not found");

      // Availability in the company timezone (PART 03 §8)
      const localDay = localDayRange(body.scheduledStart, tz).start;
      const leaves = await tx.technicianLeave.findMany({
        where: {
          tenantId,
          technicianId: technician.id,
          status: { in: ["PENDING", "APPROVED"] },
          startDate: { lte: addDays(localDay, 1) },
          endDate: { gte: localDay },
        },
      });
      const day = computeDayAvailability(localDay, technician, leaves);

      const overlaps = await findOverlappingSlots(app, tenantId, technician.id, body.scheduledStart, body.scheduledEnd);
      const conflicts: string[] = [];
      if (!day.available) conflicts.push(`Technician unavailable on ${day.date}: ${day.reason}`);
      if (overlaps.length > 0) conflicts.push(`Overlapping slot(s): ${overlaps.map((o) => o.workOrder.workOrderNumber).join(", ")}`);

      const override = Boolean(body.overrideReason?.trim());
      if (conflicts.length > 0) {
        if (!override) throw new AppError(409, "SCHEDULING_CONFLICT", conflicts.join("; "));
        if (!req.user!.permissions.has("scheduling.override")) {
          throw new AppError(403, "FORBIDDEN", "Missing permission: scheduling.override (required to override scheduling conflicts)");
        }
      }

      const slot = await tx.workOrderSchedule.create({
        data: {
          tenantId,
          workOrderId: wo.id,
          technicianId: technician.id,
          scheduledStart: body.scheduledStart,
          scheduledEnd: body.scheduledEnd,
          notes: body.notes || null,
          overrideReason: conflicts.length > 0 ? body.overrideReason!.trim() : null,
          createdBy: req.user!.id,
        },
      });
      const updated = await tx.workOrder.update({ where: { id: wo.id }, data: { status: "SCHEDULED", updatedBy: req.user!.id } });
      return { slot, updated, conflicts };
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "scheduling",
      action: "SLOT_CREATED",
      entityType: "WorkOrder",
      entityId: wo.id,
      after: {
        slotId: result.slot.id,
        technicianId: result.slot.technicianId,
        scheduledStart: result.slot.scheduledStart,
        scheduledEnd: result.slot.scheduledEnd,
        timezone: tz,
        conflictsBypassed: result.conflicts,
      },
      ...requestMeta(req),
    });

    // PART 12: best-effort technician notification
    {
      const [technician, customer, property] = await Promise.all([
        app.prisma.technician.findFirst({ where: { id: result.slot.technicianId, tenantId } }),
        app.prisma.customer.findFirst({ where: { id: wo.customerId, tenantId } }),
        app.prisma.property.findFirst({ where: { id: wo.propertyId, tenantId } }),
      ]);
      await notifyEvent(app, tenantId, {
        code: "WORK_ORDER_SCHEDULED",
        recipient: { email: technician?.email ?? null },
        payload: {
          workOrderNumber: wo.workOrderNumber,
          jobDescription: wo.jobDescription,
          technicianName: technician?.fullName ?? "",
          customerName: customer?.companyName ?? [customer?.firstName, customer?.lastName].filter(Boolean).join(" "),
          propertyName: property?.name ?? "",
          scheduledStart: result.slot.scheduledStart.toISOString(),
          scheduledEnd: result.slot.scheduledEnd.toISOString(),
        },
        sourceType: "WORK_ORDER_SCHEDULE",
        sourceId: result.slot.id,
        userId: req.user!.id,
      });
    }

    reply.status(201);
    return { slot: result.slot, workOrder: result.updated, bypassedConflicts: result.conflicts };
  });

  // ---------------- Reschedule a slot ----------------
  app.post<{ Params: { slotId: string } }>("/slots/:slotId/reschedule", { preHandler: [app.requirePermission("scheduling.update")] }, async (req) => {
    const body = parseBody(
      slotBase.extend({
        /** Mandatory reason for every reschedule (PART 03 §8) */
        reason: z.string().trim().min(1).max(2000),
      }),
      req.body
    );
    const tenantId = req.user!.tenantId;
    if (body.scheduledEnd <= body.scheduledStart) throw new AppError(400, "VALIDATION", "scheduledEnd must be after scheduledStart");

    const before = await app.prisma.workOrderSchedule.findFirst({ where: { id: req.params.slotId, tenantId, supersededAt: null } });
    if (!before) throw new AppError(404, "NOT_FOUND", "Active slot not found");

    const tz = await getCompanyTimezone(app, tenantId);
    const result = await app.prisma.$transaction(async (tx) => {
      await lockTechnician(tx, before.technicianId);

      const technician = await tx.technician.findFirst({ where: { id: before.technicianId, tenantId } });
      if (!technician) throw new AppError(404, "NOT_FOUND", "Technician not found");

      const localDay = localDayRange(body.scheduledStart, tz).start;
      const leaves = await tx.technicianLeave.findMany({
        where: {
          tenantId,
          technicianId: technician.id,
          status: { in: ["PENDING", "APPROVED"] },
          startDate: { lte: addDays(localDay, 1) },
          endDate: { gte: localDay },
        },
      });
      const day = computeDayAvailability(localDay, technician, leaves);
      const overlaps = await findOverlappingSlots(app, tenantId, technician.id, body.scheduledStart, body.scheduledEnd, before.id);
      const conflicts: string[] = [];
      if (!day.available) conflicts.push(`Technician unavailable on ${day.date}: ${day.reason}`);
      if (overlaps.length > 0) conflicts.push(`Overlapping slot(s): ${overlaps.map((o) => o.workOrder.workOrderNumber).join(", ")}`);

      const override = Boolean(body.overrideReason?.trim());
      if (conflicts.length > 0) {
        if (!override) throw new AppError(409, "SCHEDULING_CONFLICT", conflicts.join("; "));
        if (!req.user!.permissions.has("scheduling.override")) {
          throw new AppError(403, "FORBIDDEN", "Missing permission: scheduling.override (required to override scheduling conflicts)");
        }
      }

      // Append: supersede the old slot, create the new one
      await tx.workOrderSchedule.update({ where: { id: before.id }, data: { supersededAt: new Date() } });
      const slot = await tx.workOrderSchedule.create({
        data: {
          tenantId,
          workOrderId: before.workOrderId,
          technicianId: before.technicianId,
          scheduledStart: body.scheduledStart,
          scheduledEnd: body.scheduledEnd,
          notes: body.notes || null,
          overrideReason: conflicts.length > 0 ? body.overrideReason!.trim() : null,
          rescheduleReason: body.reason.trim(),
          createdBy: req.user!.id,
        },
      });
      return { slot, conflicts };
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "scheduling",
      action: "SLOT_RESCHEDULED",
      entityType: "WorkOrder",
      entityId: before.workOrderId,
      before: { slotId: before.id, scheduledStart: before.scheduledStart, scheduledEnd: before.scheduledEnd },
      after: {
        slotId: result.slot.id,
        scheduledStart: result.slot.scheduledStart,
        scheduledEnd: result.slot.scheduledEnd,
        reason: body.reason.trim(),
        timezone: tz,
        conflictsBypassed: result.conflicts,
      },
      ...requestMeta(req),
    });

    return result;
  });

  // Slot history for a work order (audit-friendly view of reschedules)
  app.get<{ Params: { workOrderId: string } }>("/work-orders/:workOrderId/slots", { preHandler: [app.requirePermission("scheduling.view")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    await assertWorkOrder(app.prisma, tenantId, req.params.workOrderId);
    const items = await app.prisma.workOrderSchedule.findMany({
      where: { tenantId, workOrderId: req.params.workOrderId },
      orderBy: { createdAt: "desc" },
      include: { technician: { select: { id: true, code: true, fullName: true } } },
    });
    return { items };
  });
}
