// ============================================================
// /api/technicians/leaves - Operational leave & availability
// exceptions (PART 02 §6). NOT statutory HR leave.
//
// - Date-range records, inclusive end date
// - Overlapping PENDING/APPROVED records for the same technician are
//   rejected (where appropriate)
// - Approval workflow: PENDING -> APPROVED / REJECTED; CANCELLED
// - Approving an UNAVAILABLE-type leave that covers "today" sets the
//   technician status to UNAVAILABLE (verified by automated tests);
//   other approved leaves covering today set ON_LEAVE. Cancelling or
//   rejecting reverts to ACTIVE when no other approved leave covers
//   today.
// ============================================================
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { parseBody } from "../../services/list-query.js";
import type { Page } from "../../types.js";
import { startOfDay, addDays, assertTechnician } from "./shared.js";

const LEAVE_TYPES = ["REGULAR_DAY_OFF", "ANNUAL_LEAVE", "EMERGENCY_LEAVE", "SICK_LEAVE", "UNAVAILABLE"] as const;
const LEAVE_STATUSES = ["PENDING", "APPROVED", "REJECTED", "CANCELLED"] as const;

const dateOnly = z.coerce.date();

const createLeaveSchema = z
  .object({
    startDate: dateOnly,
    endDate: dateOnly,
    leaveType: z.enum(LEAVE_TYPES),
    reason: z.string().trim().max(1000).optional().default(""),
    status: z.enum(["PENDING", "APPROVED"]).optional().default("PENDING"),
  })
  .superRefine((v, ctx) => {
    if (startOfDay(v.endDate) < startOfDay(v.startDate)) {
      ctx.addIssue({ code: "custom", path: ["endDate"], message: "End date must not be before the start date" });
    }
  });

const updateLeaveSchema = z
  .object({
    startDate: dateOnly.optional(),
    endDate: dateOnly.optional(),
    leaveType: z.enum(LEAVE_TYPES).optional(),
    reason: z.string().trim().max(1000).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.startDate && v.endDate && startOfDay(v.endDate) < startOfDay(v.startDate)) {
      ctx.addIssue({ code: "custom", path: ["endDate"], message: "End date must not be before the start date" });
    }
  });

function overlaps(a: { startDate: Date; endDate: Date }, b: { startDate: Date; endDate: Date }) {
  return startOfDay(a.startDate) <= startOfDay(b.endDate) && startOfDay(a.endDate) >= startOfDay(b.startDate);
}

function coversToday(leave: { startDate: Date; endDate: Date }) {
  const today = startOfDay(new Date());
  return startOfDay(leave.startDate) <= today && today <= startOfDay(leave.endDate);
}

const LEAVE_INCLUDE = { technician: { select: { id: true, code: true, fullName: true, status: true } } };

export default async function leaveRoutes(app: FastifyInstance) {
  // ---------------- List (leave management page) ----------------
  app.get("/leaves", { preHandler: [app.requirePermission("technicians.read")] }, async (req): Promise<Page<unknown>> => {
    const q = z
      .object({
        technicianId: z.string().max(40).optional(),
        status: z.enum(LEAVE_STATUSES).optional(),
        leaveType: z.enum(LEAVE_TYPES).optional(),
        from: z.string().optional(),
        to: z.string().optional(),
        page: z.coerce.number().int().min(1).default(1),
        limit: z.coerce.number().int().min(1).max(200).default(20),
      })
      .parse(req.query);
    const where = {
      tenantId: req.user!.tenantId,
      ...(q.technicianId ? { technicianId: q.technicianId } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.leaveType ? { leaveType: q.leaveType } : {}),
      ...(q.from || q.to
        ? {
            // any record intersecting the requested window
            AND: [
              ...(q.to ? [{ startDate: { lte: addDays(startOfDay(new Date(q.to)), 0) } }] : []),
              ...(q.from ? [{ endDate: { gte: startOfDay(new Date(q.from)) } }] : []),
            ],
          }
        : {}),
    };
    const [total, items] = await Promise.all([
      app.prisma.technicianLeave.count({ where }),
      app.prisma.technicianLeave.findMany({
        where,
        include: LEAVE_INCLUDE,
        orderBy: [{ startDate: "asc" }, { createdAt: "asc" }],
        skip: (q.page - 1) * q.limit,
        take: q.limit,
      }),
    ]);
    return { items, total, page: q.page, limit: q.limit };
  });

  // ---------------- Create ----------------
  app.post<{ Params: { id: string } }>("/:id/leaves", { preHandler: [app.requirePermission("technicians.leave.manage")] }, async (req, reply) => {
    const body = parseBody(createLeaveSchema, req.body);
    const tenantId = req.user!.tenantId;
    const technician = await assertTechnician(app, tenantId, req.params.id);

    // Conflict detection: a technician cannot have two overlapping
    // open (PENDING or APPROVED) availability exceptions.
    const openLeaves = await app.prisma.technicianLeave.findMany({
      where: { tenantId, technicianId: technician.id, status: { in: ["PENDING", "APPROVED"] } },
    });
    const conflict = openLeaves.find((l) => overlaps(l, body));
    if (conflict) {
      throw new AppError(
        409,
        "LEAVE_CONFLICT",
        `Conflicting ${conflict.status.toLowerCase()} leave ${conflict.leaveType} already covers ${conflict.startDate.toISOString().slice(0, 10)} to ${conflict.endDate.toISOString().slice(0, 10)}`
      );
    }

    const leave = await app.prisma.technicianLeave.create({
      data: {
        tenantId,
        technicianId: technician.id,
        startDate: startOfDay(body.startDate),
        endDate: startOfDay(body.endDate),
        leaveType: body.leaveType,
        reason: body.reason || null,
        status: body.status,
        approvedBy: body.status === "APPROVED" ? req.user!.id : null,
        approvalDate: body.status === "APPROVED" ? new Date() : null,
        createdBy: req.user!.id,
        updatedBy: req.user!.id,
      },
    });

    // Direct approval of an UNAVAILABLE record covering today marks the
    // technician as operationally unavailable.
    if (leave.status === "APPROVED" && coversToday(leave)) {
      await app.prisma.technician.update({
        where: { id: technician.id },
        data: { status: leave.leaveType === "UNAVAILABLE" ? "UNAVAILABLE" : "ON_LEAVE", updatedBy: req.user!.id },
      });
    }

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "technicians",
      action: "LEAVE_CREATED",
      entityType: "TechnicianLeave",
      entityId: leave.id,
      after: { technicianId: technician.id, leaveType: leave.leaveType, startDate: leave.startDate, endDate: leave.endDate, status: leave.status },
      ...requestMeta(req),
    });

    reply.status(201);
    return { ...leave, technician: { id: technician.id, code: technician.code, fullName: technician.fullName } };
  });

  // ---------------- Update (PENDING only) ----------------
  app.patch<{ Params: { leaveId: string } }>("/leaves/:leaveId", { preHandler: [app.requirePermission("technicians.leave.manage")] }, async (req) => {
    const body = parseBody(updateLeaveSchema, req.body);
    const tenantId = req.user!.tenantId;
    const before = await app.prisma.technicianLeave.findFirst({ where: { id: req.params.leaveId, tenantId } });
    if (!before) throw new AppError(404, "NOT_FOUND", "Leave record not found");
    if (before.status !== "PENDING") {
      throw new AppError(409, "LEAVE_NOT_EDITABLE", `Only pending leave records can be edited (current status: ${before.status})`);
    }

    const next = {
      startDate: body.startDate !== undefined ? startOfDay(body.startDate) : before.startDate,
      endDate: body.endDate !== undefined ? startOfDay(body.endDate) : before.endDate,
      leaveType: body.leaveType ?? before.leaveType,
    };
    if (next.endDate < next.startDate) {
      throw new AppError(400, "VALIDATION", "endDate: End date must not be before the start date");
    }
    const openLeaves = await app.prisma.technicianLeave.findMany({
      where: { tenantId, technicianId: before.technicianId, status: { in: ["PENDING", "APPROVED"] }, id: { not: before.id } },
    });
    if (openLeaves.some((l) => overlaps(l, next))) {
      throw new AppError(409, "LEAVE_CONFLICT", "The updated range conflicts with another open leave record");
    }

    const leave = await app.prisma.technicianLeave.update({
      where: { id: before.id },
      data: {
        startDate: next.startDate,
        endDate: next.endDate,
        leaveType: next.leaveType,
        reason: body.reason !== undefined ? body.reason || null : undefined,
        updatedBy: req.user!.id,
      },
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "technicians",
      action: "LEAVE_UPDATED",
      entityType: "TechnicianLeave",
      entityId: leave.id,
      before: { startDate: before.startDate, endDate: before.endDate, leaveType: before.leaveType },
      after: { startDate: leave.startDate, endDate: leave.endDate, leaveType: leave.leaveType },
      ...requestMeta(req),
    });

    return leave;
  });

  // ---------------- Approve / reject / cancel ----------------
  async function transition(req: FastifyRequest<{ Params: { leaveId: string } }>, target: "APPROVED" | "REJECTED" | "CANCELLED") {
    const tenantId = req.user!.tenantId;
    const before = await app.prisma.technicianLeave.findFirst({
      where: { id: req.params.leaveId, tenantId },
      include: { technician: { select: { id: true, code: true, fullName: true, status: true } } },
    });
    if (!before) throw new AppError(404, "NOT_FOUND", "Leave record not found");

    const allowed: Record<typeof target, string[]> = {
      APPROVED: ["PENDING"],
      REJECTED: ["PENDING"],
      CANCELLED: ["PENDING", "APPROVED"],
    };
    if (!allowed[target].includes(before.status)) {
      throw new AppError(409, "INVALID_TRANSITION", `Cannot ${target.toLowerCase()} a ${before.status.toLowerCase()} leave record`);
    }

    const leave = await app.prisma.$transaction(async (tx) => {
      const updated = await tx.technicianLeave.update({
        where: { id: before.id },
        data: {
          status: target,
          approvedBy: target === "APPROVED" ? req.user!.id : before.approvedBy,
          approvalDate: target === "APPROVED" ? new Date() : before.approvalDate,
          updatedBy: req.user!.id,
        },
      });

      // Operational status side-effects (documented + tested):
      // approval of a leave covering today sets ON_LEAVE/UNAVAILABLE;
      // cancelling/rejecting such a leave restores ACTIVE unless
      // another approved leave still covers today.
      const techStatus = before.technician.status;
      if (target === "APPROVED" && coversToday(updated)) {
        await tx.technician.update({
          where: { id: before.technicianId },
          data: { status: updated.leaveType === "UNAVAILABLE" ? "UNAVAILABLE" : "ON_LEAVE", updatedBy: req.user!.id },
        });
      } else if (target !== "APPROVED" && (techStatus === "ON_LEAVE" || techStatus === "UNAVAILABLE")) {
        const other = await tx.technicianLeave.findFirst({
          where: {
            tenantId,
            technicianId: before.technicianId,
            status: "APPROVED",
            id: { not: before.id },
            startDate: { lte: startOfDay(new Date()) },
            endDate: { gte: startOfDay(new Date()) },
          },
        });
        if (!other) {
          await tx.technician.update({
            where: { id: before.technicianId },
            data: { status: "ACTIVE", updatedBy: req.user!.id },
          });
        }
      }
      return updated;
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "technicians",
      action: `LEAVE_${target}`,
      entityType: "TechnicianLeave",
      entityId: leave.id,
      before: { status: before.status },
      after: { status: leave.status },
      ...requestMeta(req),
    });

    return leave;
  }

  app.post("/leaves/:leaveId/approve", { preHandler: [app.requirePermission("technicians.leave.manage")] }, async (req) => transition(req as never, "APPROVED"));
  app.post("/leaves/:leaveId/reject", { preHandler: [app.requirePermission("technicians.leave.manage")] }, async (req) => transition(req as never, "REJECTED"));
  app.post("/leaves/:leaveId/cancel", { preHandler: [app.requirePermission("technicians.leave.manage")] }, async (req) => transition(req as never, "CANCELLED"));
}
