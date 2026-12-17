// ============================================================
// /api/work-orders/:id/assignments - Module D: Technician
// Assignment (PART 03 §7)
//
// - Reuses PART 02 technician records (no duplicate entity)
// - Eligibility validated server-side: active status, skills,
//   availability, leave, overlapping assignments (§7)
// - Conflicts only bypassable with assignments.override + a
//   mandatory reason (permission, reason, user, timestamp, audit)
// - Reassignment ends the previous row (history preserved forever)
// - Concurrency-safe: advisory lock on the technician id inside the
//   validating transaction (two racing requests cannot both pass)
// - No payroll or payment calculations (§7)
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AssignmentStatus, Prisma, WorkOrderStatus } from "@prisma/client";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { parseBody } from "../../services/list-query.js";
import { assertWorkOrder, collectEligibilityInput, checkAssignmentEligibility, lockTechnician } from "./shared.js";

const ACTIVE_ASSIGNMENT_STATUSES: AssignmentStatus[] = ["PENDING_ACCEPTANCE", "ACCEPTED"];

const createAssignmentSchema = z.object({
  technicianId: z.string().min(1),
  isPrimary: z.boolean().default(true),
  expectedDurationMinutes: z.number().int().min(0).max(60 * 80).optional(),
  notes: z.string().trim().max(2000).optional(),
  /** Mandatory reason when bypassing validation conflicts */
  overrideReason: z.string().trim().max(2000).optional(),
  /** Mandatory reason when this assignment replaces an active one */
  reassignmentReason: z.string().trim().max(2000).optional(),
});

const acceptSchema = z.object({
  notes: z.string().trim().max(2000).optional(),
});

export default async function assignmentRoutes(app: FastifyInstance) {
  // ---------------- Assignment history ----------------
  app.get<{ Params: { id: string } }>("/:id/assignments", { preHandler: [app.requirePermission("assignments.view")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    await assertWorkOrder(app.prisma, tenantId, req.params.id);
    const items = await app.prisma.workOrderAssignment.findMany({
      where: { tenantId, workOrderId: req.params.id },
      orderBy: { assignedAt: "desc" },
      include: { technician: { select: { id: true, code: true, fullName: true, status: true, technicianType: true } } },
    });
    return { items };
  });

  // ---------------- Assign (creates history rows) ----------------
  app.post<{ Params: { id: string } }>("/:id/assignments", { preHandler: [app.requirePermission("assignments.create")] }, async (req, reply) => {
    const body = parseBody(createAssignmentSchema, req.body);
    const tenantId = req.user!.tenantId;
    const wo = await assertWorkOrder(app.prisma, tenantId, req.params.id);

    const assignableStatuses = ["READY_FOR_ASSIGNMENT", "ASSIGNED", "SCHEDULED", "ACCEPTED_BY_TECHNICIAN"];
    if (!assignableStatuses.includes(wo.status)) {
      throw new AppError(409, "WO_NOT_ASSIGNABLE", `Work orders in status ${wo.status} cannot receive assignments`);
    }

    const requiredSkills = await app.prisma.workOrderSkill.findMany({ where: { workOrderId: wo.id }, select: { skillId: true } });
    const window =
      wo.plannedStartDate && wo.plannedCompletionDate
        ? { start: new Date(wo.plannedStartDate), end: new Date(wo.plannedCompletionDate) }
        : null;

    const result = await app.prisma.$transaction(async (tx) => {
      // Serialize concurrent assignments for the same technician (§18:
 // concurrent assignment conflicts must be handled safely)
      await lockTechnician(tx, body.technicianId);

      const eligibility = await collectEligibilityInput(tx, tenantId, body.technicianId, requiredSkills.map((s) => s.skillId), window, wo.id);
      const violations = checkAssignmentEligibility(eligibility);

      const override = Boolean(body.overrideReason?.trim());
      if (violations.length > 0) {
        if (!override) {
          throw new AppError(409, "ASSIGNMENT_CONFLICT", `Assignment validation failed: ${violations.map((v) => v.message).join("; ")}`, );
        }
        if (!req.user!.permissions.has("assignments.override")) {
          throw new AppError(403, "FORBIDDEN", "Missing permission: assignments.override (required to override validation conflicts)");
        }
      }

      // Reassignment: end current active assignments on this WO
      const active = await tx.workOrderAssignment.findMany({
        where: { tenantId, workOrderId: wo.id, status: { in: ACTIVE_ASSIGNMENT_STATUSES } },
      });
      const isReassignment = active.length > 0;
      if (isReassignment && !body.reassignmentReason?.trim()) {
        throw new AppError(400, "REASSIGNMENT_REASON_REQUIRED", "A mandatory reason is required to reassign a work order");
      }
      if (isReassignment) {
        await tx.workOrderAssignment.updateMany({
          where: { id: { in: active.map((a) => a.id) } },
          data: { status: "REASSIGNED", endedAt: new Date() },
        });
      }

      const assignment = await tx.workOrderAssignment.create({
        data: {
          tenantId,
          workOrderId: wo.id,
          technicianId: body.technicianId,
          isPrimary: body.isPrimary,
          assignedBy: req.user!.id,
          expectedDurationMinutes: body.expectedDurationMinutes ?? null,
          notes: body.notes || null,
          overrideReason: violations.length > 0 ? body.overrideReason!.trim() : null,
          status: "PENDING_ACCEPTANCE",
        },
      });

      // Primary technician pointer + status transition (same tx)
      const patch: Prisma.WorkOrderUncheckedUpdateInput = { updatedBy: req.user!.id };
      if (body.isPrimary) patch.primaryTechnicianId = body.technicianId;
      if (wo.status === "READY_FOR_ASSIGNMENT") patch.status = "ASSIGNED";
      const updated = await tx.workOrder.update({ where: { id: wo.id }, data: patch });

      return { assignment, updated, violations, isReassignment };
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "assignments",
      action: result.isReassignment ? "ASSIGNMENT_REASSIGNED" : "ASSIGNMENT_CREATED",
      entityType: "WorkOrder",
      entityId: wo.id,
      after: {
        assignmentId: result.assignment.id,
        technician: result.assignment.technicianId,
        isPrimary: result.assignment.isPrimary,
        overrideReason: result.assignment.overrideReason,
        reassignmentReason: body.reassignmentReason ?? null,
        conflictsBypassed: result.violations.map((v) => v.code),
      },
      ...requestMeta(req),
    });

    reply.status(201);
    return { assignment: result.assignment, workOrder: result.updated, bypassedConflicts: result.violations };
  });

  // ---------------- Record assignment acceptance ----------------
  app.post<{ Params: { id: string; assignmentId: string } }>("/:id/assignments/:assignmentId/accept", { preHandler: [app.requirePermission("assignments.update")] }, async (req) => {
    const body = parseBody(acceptSchema, req.body);
    const tenantId = req.user!.tenantId;
    const wo = await assertWorkOrder(app.prisma, tenantId, req.params.id);

    const result = await app.prisma.$transaction(async (tx) => {
      const assignment = await tx.workOrderAssignment.findFirst({ where: { id: req.params.assignmentId, tenantId, workOrderId: wo.id } });
      if (!assignment) throw new AppError(404, "NOT_FOUND", "Assignment not found");
      if (assignment.status !== "PENDING_ACCEPTANCE") {
        throw new AppError(409, "ALREADY_RESOLVED", `Assignment is ${assignment.status} (only pending assignments can be accepted)`);
      }
      const accepted = await tx.workOrderAssignment.update({
        where: { id: assignment.id },
        data: { status: "ACCEPTED", acceptedAt: new Date(), notes: body.notes || assignment.notes },
      });

      // Immutable execution event + status move (ACCEPTED_BY_TECHNICIAN)
      await tx.executionEvent.create({
        data: {
          tenantId,
          workOrderId: wo.id,
          eventType: "TECHNICIAN_ACCEPTED",
          technicianId: assignment.technicianId,
          userId: req.user!.id,
          notes: body.notes || "Assignment accepted",
        },
      });
      const updated = await tx.workOrder.update({
        where: { id: wo.id },
        data: { status: "ACCEPTED_BY_TECHNICIAN", updatedBy: req.user!.id },
      });
      return { assignment: accepted, workOrder: updated };
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "assignments",
      action: "ASSIGNMENT_ACCEPTED",
      entityType: "WorkOrder",
      entityId: wo.id,
      after: { assignmentId: result.assignment.id, technicianId: result.assignment.technicianId, acceptedAt: result.assignment.acceptedAt },
      ...requestMeta(req),
    });

    return result;
  });
}
