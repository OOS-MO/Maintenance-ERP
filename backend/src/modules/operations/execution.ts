// ============================================================
// /api/work-orders/:id/... - Module F: Work Execution Tracking +
// Module G: Completion & Verification (PART 03 §9, §10)
//
// - The operations coordinator updates execution on behalf of the
//   technician (no mobile app in this phase)
// - Execution events are APPEND-ONLY: no route mutates or deletes an
//   event; corrections are new CORRECTION events with a reason
// - Execution events drive the work-order status machine:
//     WORK_STARTED -> IN_PROGRESS, WORK_PAUSED -> ON_HOLD,
//     WORK_RESUMED -> IN_PROGRESS, CUSTOMER_NOT_AVAILABLE ->
//     PENDING_CUSTOMER, ...
// - Completion submission validates the configurable category
//   checklist and sets COMPLETED
// - Verification approve -> VERIFIED; reject (mandatory reason) ->
//   IN_PROGRESS with the completion marked REJECTED
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Prisma, WorkOrderStatus } from "@prisma/client";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { parseBody } from "../../services/list-query.js";
import { assertWorkOrder } from "./shared.js";

// ------------------------- Schemas -------------------------

const EVENT_STATUSES: Record<string, { from: string[]; to: WorkOrderStatus | "" }> = {
  TECHNICIAN_ARRIVED: { from: ["ACCEPTED_BY_TECHNICIAN", "SCHEDULED", "ASSIGNED", "IN_PROGRESS"], to: "" },
  WORK_STARTED: { from: ["ACCEPTED_BY_TECHNICIAN", "SCHEDULED", "ASSIGNED", "PENDING_CUSTOMER", "PENDING_PARTS", "ON_HOLD", "IN_PROGRESS"], to: "IN_PROGRESS" },
  WORK_PAUSED: { from: ["IN_PROGRESS", "ACCEPTED_BY_TECHNICIAN"], to: "ON_HOLD" },
  WORK_RESUMED: { from: ["ON_HOLD", "PENDING_CUSTOMER", "PENDING_PARTS"], to: "IN_PROGRESS" },
  CUSTOMER_NOT_AVAILABLE: { from: ["SCHEDULED", "ACCEPTED_BY_TECHNICIAN", "IN_PROGRESS", "ON_HOLD"], to: "PENDING_CUSTOMER" },
  ADDITIONAL_WORK_REQUIRED: { from: ["IN_PROGRESS", "ACCEPTED_BY_TECHNICIAN", "SCHEDULED", "ON_HOLD", "PENDING_CUSTOMER", "PENDING_PARTS"], to: "" },
  WORK_COMPLETED: { from: ["IN_PROGRESS"], to: "COMPLETED" },
  CORRECTION: { from: ["IN_PROGRESS", "ON_HOLD", "ACCEPTED_BY_TECHNICIAN", "SCHEDULED", "PENDING_CUSTOMER", "PENDING_PARTS", "COMPLETED", "PENDING_VERIFICATION", "VERIFIED", "CLOSED"], to: "" },
};

const eventSchema = z
  .object({
    eventType: z.enum([
      "TECHNICIAN_ARRIVED",
      "WORK_STARTED",
      "WORK_PAUSED",
      "WORK_RESUMED",
      "CUSTOMER_NOT_AVAILABLE",
      "ADDITIONAL_WORK_REQUIRED",
      "WORK_COMPLETED",
      "CORRECTION",
    ]),
    technicianId: z.string().optional(),
    occurredAt: z.coerce.date().optional(),
    notes: z.string().trim().max(4000).optional().default(""),
    /** CORRECTION events must reference the corrected event + reason */
    correctsEventId: z.string().optional(),
    correctionReason: z.string().trim().max(2000).optional(),
    onHoldReason: z.string().trim().max(2000).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.eventType === "CORRECTION") {
      if (!v.correctsEventId) ctx.addIssue({ code: "custom", path: ["correctsEventId"], message: "Corrections must reference the event being corrected" });
      if (!v.correctionReason?.trim()) ctx.addIssue({ code: "custom", path: ["correctionReason"], message: "Corrections require a reason" });
    }
    if (v.eventType === "WORK_PAUSED" && !v.onHoldReason?.trim()) {
      ctx.addIssue({ code: "custom", path: ["onHoldReason"], message: "Pausing work requires an on-hold reason" });
    }
  });

const executionUpdateSchema = z.object({
  technicianId: z.union([z.string(), z.literal("")]).optional(),
  actualArrivalAt: z.union([z.coerce.date(), z.literal("")]).optional(),
  actualStartAt: z.union([z.coerce.date(), z.literal("")]).optional(),
  actualEndAt: z.union([z.coerce.date(), z.literal("")]).optional(),
  workPerformed: z.string().trim().max(8000).optional(),
  findings: z.string().trim().max(4000).optional(),
  workNotes: z.string().trim().max(4000).optional(),
  additionalRecommendations: z.string().trim().max(4000).optional(),
  completionPercentage: z.number().int().min(0).max(100).optional(),
  customerAvailabilityIssues: z.string().trim().max(2000).optional(),
  delayReason: z.string().trim().max(2000).optional(),
  onHoldReason: z.string().trim().max(2000).optional(),
});

const completionSchema = z.object({
  workPerformed: z.string().trim().max(8000).optional().default(""),
  partsReplaced: z.string().trim().max(4000).optional().default(""),
  outstandingIssues: z.string().trim().max(4000).optional().default(""),
  recommendations: z.string().trim().max(4000).optional().default(""),
  testResults: z.string().trim().max(4000).optional().default(""),
  technicianComments: z.string().trim().max(4000).optional().default(""),
  customerComments: z.string().trim().max(4000).optional().default(""),
  checklist: z
    .array(z.object({ id: z.string(), checked: z.boolean(), note: z.string().trim().max(500).optional().default("") }))
    .max(50)
    .optional()
    .default([]),
});

const verificationSchema = z.object({
  observations: z.string().trim().max(4000).optional().default(""),
  correctiveActions: z.string().trim().max(4000).optional().default(""),
});

const rejectionSchema = verificationSchema.extend({
  reason: z.string().trim().min(1).max(2000),
});

export default async function executionRoutes(app: FastifyInstance) {
  // ---------------- Execution record (get / update) ----------------
  app.get<{ Params: { id: string } }>("/:id/execution", { preHandler: [app.requirePermission("execution.view")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const wo = await assertWorkOrder(app.prisma, tenantId, req.params.id);
    const execution = await app.prisma.workExecution.findUnique({ where: { workOrderId: wo.id } });
    return { execution };
  });

  app.patch<{ Params: { id: string } }>("/:id/execution", { preHandler: [app.requirePermission("execution.update")] }, async (req) => {
    const body = parseBody(executionUpdateSchema, req.body);
    const tenantId = req.user!.tenantId;
    const wo = await assertWorkOrder(app.prisma, tenantId, req.params.id);
    if (["CLOSED", "CANCELLED"].includes(wo.status)) {
      throw new AppError(409, "WO_FINISHED", `Work orders in status ${wo.status} cannot receive execution updates`);
    }
    if (body.technicianId) {
      const technician = await app.prisma.technician.findFirst({ where: { id: body.technicianId, tenantId } });
      if (!technician) throw new AppError(400, "INVALID_REFERENCE", "Technician does not exist in this tenant");
    }

    const data: Prisma.WorkExecutionUncheckedUpdateInput = {
      updatedBy: req.user!.id,
      ...(body.technicianId !== undefined ? { technicianId: body.technicianId || null } : {}),
      ...(body.actualArrivalAt !== undefined ? { actualArrivalAt: body.actualArrivalAt ? new Date(body.actualArrivalAt) : null } : {}),
      ...(body.actualStartAt !== undefined ? { actualStartAt: body.actualStartAt ? new Date(body.actualStartAt) : null } : {}),
      ...(body.actualEndAt !== undefined ? { actualEndAt: body.actualEndAt ? new Date(body.actualEndAt) : null } : {}),
      ...(body.workPerformed !== undefined ? { workPerformed: body.workPerformed || null } : {}),
      ...(body.findings !== undefined ? { findings: body.findings || null } : {}),
      ...(body.workNotes !== undefined ? { workNotes: body.workNotes || null } : {}),
      ...(body.additionalRecommendations !== undefined ? { additionalRecommendations: body.additionalRecommendations || null } : {}),
      ...(body.completionPercentage !== undefined ? { completionPercentage: body.completionPercentage } : {}),
      ...(body.customerAvailabilityIssues !== undefined ? { customerAvailabilityIssues: body.customerAvailabilityIssues || null } : {}),
      ...(body.delayReason !== undefined ? { delayReason: body.delayReason || null } : {}),
      ...(body.onHoldReason !== undefined ? { onHoldReason: body.onHoldReason || null } : {}),
    };

    const execution = await app.prisma.workExecution.upsert({
      where: { workOrderId: wo.id },
      update: data,
      create: { tenantId, workOrderId: wo.id, ...data, updatedBy: req.user!.id } as unknown as Prisma.WorkExecutionUncheckedCreateInput,
    });

    // Keep the WO actual-date columns in sync with the execution record
    if (body.actualStartAt !== undefined || body.actualEndAt !== undefined) {
      await app.prisma.workOrder.update({
        where: { id: wo.id },
        data: {
          ...(body.actualStartAt !== undefined ? { actualStartDate: body.actualStartAt ? new Date(body.actualStartAt) : null } : {}),
          ...(body.actualEndAt !== undefined ? { actualCompletionDate: body.actualEndAt ? new Date(body.actualEndAt) : null } : {}),
          updatedBy: req.user!.id,
        },
      });
    }

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "execution",
      action: "EXECUTION_UPDATED",
      entityType: "WorkExecution",
      entityId: execution.id,
      before: { completionPercentage: undefined },
      after: { workOrderId: wo.id, completionPercentage: execution.completionPercentage, updatedFields: Object.keys(body) },
      ...requestMeta(req),
    });

    return execution;
  });

  // ---------------- Execution events (append-only history) ----------------
  app.get<{ Params: { id: string } }>("/:id/events", { preHandler: [app.requirePermission("execution.view")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const wo = await assertWorkOrder(app.prisma, tenantId, req.params.id);
    const items = await app.prisma.executionEvent.findMany({
      where: { tenantId, workOrderId: wo.id },
      orderBy: { occurredAt: "desc" },
      include: {
        user: { select: { id: true, fullName: true } },
        technician: { select: { id: true, code: true, fullName: true } },
        corrections: true,
      },
    });
    return { items };
  });

  app.post<{ Params: { id: string } }>("/:id/events", { preHandler: [app.requirePermission("execution.update")] }, async (req, reply) => {
    const body = parseBody(eventSchema, req.body);
    const tenantId = req.user!.tenantId;
    const wo = await assertWorkOrder(app.prisma, tenantId, req.params.id);
    if (wo.status === "CANCELLED") {
      throw new AppError(409, "WO_CANCELLED", "Cancelled work orders cannot receive execution events");
    }

    const rule = EVENT_STATUSES[body.eventType];
    if (!rule.from.includes(wo.status)) {
      throw new AppError(409, "INVALID_EVENT", `${body.eventType} is not valid while the work order is ${wo.status}`);
    }

    let correctedEvent: { id: string } | null = null;
    if (body.eventType === "CORRECTION") {
      correctedEvent = await app.prisma.executionEvent.findFirst({ where: { id: body.correctsEventId!, tenantId, workOrderId: wo.id } });
      if (!correctedEvent) throw new AppError(404, "NOT_FOUND", "Corrected event not found on this work order");
    }
    if (body.technicianId) {
      const technician = await app.prisma.technician.findFirst({ where: { id: body.technicianId, tenantId } });
      if (!technician) throw new AppError(400, "INVALID_REFERENCE", "Technician does not exist in this tenant");
    }

    const result = await app.prisma.$transaction(async (tx) => {
      const occurredAt = body.occurredAt ?? new Date();
      const event = await tx.executionEvent.create({
        data: {
          tenantId,
          workOrderId: wo.id,
          eventType: body.eventType,
          technicianId: body.technicianId ?? wo.primaryTechnicianId,
          userId: req.user!.id,
          notes: body.notes || null,
          occurredAt,
          correctsEventId: correctedEvent?.id ?? null,
          correctionReason: body.correctionReason?.trim() || null,
        },
      });

      // Execution-record side effects for the tracked timestamps
      const patch: Prisma.WorkExecutionUncheckedUpdateInput = { updatedBy: req.user!.id };
      if (body.eventType === "TECHNICIAN_ARRIVED") patch.actualArrivalAt = occurredAt;
      if (body.eventType === "WORK_STARTED") patch.actualStartAt = occurredAt;
      if (body.eventType === "WORK_COMPLETED") patch.actualEndAt = occurredAt;
      if (body.eventType === "WORK_PAUSED") patch.onHoldReason = body.onHoldReason?.trim() || body.notes || null;
      if (body.eventType === "WORK_RESUMED") patch.onHoldReason = null;

      const execCreate: Prisma.WorkExecutionUncheckedCreateInput = {
        tenantId,
        workOrderId: wo.id,
        ...(body.technicianId ? { technicianId: body.technicianId } : {}),
      };
      for (const [k, v] of Object.entries(patch)) {
        if (k !== "updatedBy") (execCreate as Record<string, unknown>)[k] = v;
      }
      await tx.workExecution.upsert({
        where: { workOrderId: wo.id },
        update: patch,
        create: execCreate,
      });

      // Status machine move (same transaction, §13 rule 3)
      const woPatch: Prisma.WorkOrderUncheckedUpdateInput = { updatedBy: req.user!.id };
      if (body.eventType === "WORK_STARTED") woPatch.actualStartDate = occurredAt;
      if (body.eventType === "WORK_COMPLETED") woPatch.actualCompletionDate = occurredAt;
      let updatedWo = wo;
      if (rule.to) {
        woPatch.status = rule.to;
      }
      updatedWo = await tx.workOrder.update({ where: { id: wo.id }, data: woPatch });
      return { event, workOrder: updatedWo };
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "execution",
      action: `EVENT_${body.eventType}`,
      entityType: "ExecutionEvent",
      entityId: result.event.id,
      after: {
        workOrderId: wo.id,
        eventType: body.eventType,
        occurredAt: result.event.occurredAt,
        notes: body.notes || null,
        correctsEventId: correctedEvent?.id ?? null,
        correctionReason: body.correctionReason?.trim() ?? null,
        resultingStatus: result.workOrder.status,
      },
      ...requestMeta(req),
    });

    reply.status(201);
    return result;
  });

  // ---------------- Completion submission (Module G) ----------------
  app.post<{ Params: { id: string } }>("/:id/completion", { preHandler: [app.requirePermission("execution.complete")] }, async (req, reply) => {
    const body = parseBody(completionSchema, req.body);
    const tenantId = req.user!.tenantId;
    const wo = await assertWorkOrder(app.prisma, tenantId, req.params.id);
    if (wo.status !== "IN_PROGRESS") {
      throw new AppError(409, "NOT_IN_PROGRESS", `Completion can only be submitted while the work order is IN_PROGRESS (current: ${wo.status})`);
    }

    // Configurable checklist per service category (PART 03 §10)
    const template = await app.prisma.completionChecklistItem.findMany({
      where: { tenantId, categoryId: wo.categoryId, isActive: true },
      orderBy: { sortOrder: "asc" },
    });
    const checkedIds = new Set(body.checklist.filter((c) => c.checked).map((c) => c.id));
    const missing = template.filter((item) => !checkedIds.has(item.id));
    if (missing.length > 0) {
      throw new AppError(400, "CHECKLIST_INCOMPLETE", `Completion checklist incomplete: ${missing.map((m) => m.label).join("; ")}`);
    }
    const checklistSnapshot = template.map((item) => {
      const entry = body.checklist.find((c) => c.id === item.id);
      return { id: item.id, label: item.label, checked: entry?.checked ?? false, note: entry?.note || "" };
    });

    const result = await app.prisma.$transaction(async (tx) => {
      const completion = await tx.workCompletion.upsert({
        where: { workOrderId: wo.id },
        update: {
          workPerformed: body.workPerformed || null,
          partsReplaced: body.partsReplaced || null,
          outstandingIssues: body.outstandingIssues || null,
          recommendations: body.recommendations || null,
          testResults: body.testResults || null,
          technicianComments: body.technicianComments || null,
          customerComments: body.customerComments || null,
          checklist: checklistSnapshot,
          completionTimestamp: new Date(),
          submittedBy: req.user!.id,
          status: "SUBMITTED",
          rejectionReason: null,
          createdBy: req.user!.id,
        },
        create: {
          tenantId,
          workOrderId: wo.id,
          workPerformed: body.workPerformed || null,
          partsReplaced: body.partsReplaced || null,
          outstandingIssues: body.outstandingIssues || null,
          recommendations: body.recommendations || null,
          testResults: body.testResults || null,
          technicianComments: body.technicianComments || null,
          customerComments: body.customerComments || null,
          checklist: checklistSnapshot,
          submittedBy: req.user!.id,
          createdBy: req.user!.id,
        },
      });

      // Immutable completion event + status move in the same transaction
      const event = await tx.executionEvent.create({
        data: {
          tenantId,
          workOrderId: wo.id,
          eventType: "WORK_COMPLETED",
          technicianId: wo.primaryTechnicianId,
          userId: req.user!.id,
          notes: body.technicianComments || "Completion report submitted",
        },
      });
      await tx.workExecution.upsert({
        where: { workOrderId: wo.id },
        update: { completionPercentage: 100, actualEndAt: new Date(), workPerformed: body.workPerformed || undefined, updatedBy: req.user!.id },
        create: { tenantId, workOrderId: wo.id, completionPercentage: 100, technicianId: wo.primaryTechnicianId },
      });
      const updatedWo = await tx.workOrder.update({
        where: { id: wo.id },
        data: { status: "COMPLETED", actualCompletionDate: new Date(), updatedBy: req.user!.id },
      });
      return { completion, event, workOrder: updatedWo };
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "execution",
      action: "COMPLETION_SUBMITTED",
      entityType: "WorkCompletion",
      entityId: result.completion.id,
      after: {
        workOrderId: wo.id,
        workOrderNumber: wo.workOrderNumber,
        checklist: checklistSnapshot,
        partsReplaced: body.partsReplaced || null,
        outstandingIssues: body.outstandingIssues || null,
        resultingStatus: result.workOrder.status,
      },
      ...requestMeta(req),
    });

    reply.status(201);
    return result;
  });

  // ---------------- Verification: approve (Module G) ----------------
  app.post<{ Params: { id: string } }>("/:id/verify", { preHandler: [app.requirePermission("verification.approve")] }, async (req) => {
    const body = parseBody(verificationSchema, req.body);
    const tenantId = req.user!.tenantId;
    const wo = await assertWorkOrder(app.prisma, tenantId, req.params.id);
    if (!["COMPLETED", "PENDING_VERIFICATION"].includes(wo.status)) {
      throw new AppError(409, "NOT_SUBMITTED", `Only submitted completions can be verified (current status: ${wo.status})`);
    }
    const completion = await app.prisma.workCompletion.findFirst({ where: { workOrderId: wo.id, tenantId, status: "SUBMITTED" } });
    if (!completion) throw new AppError(409, "COMPLETION_MISSING", "No submitted completion record found for this work order");

    const result = await app.prisma.$transaction(async (tx) => {
      const verification = await tx.workVerification.create({
        data: {
          tenantId,
          workOrderId: wo.id,
          decision: "VERIFIED",
          observations: body.observations || null,
          correctiveActions: body.correctiveActions || null,
          verifiedBy: req.user!.id,
          verifiedAt: new Date(),
        },
      });
      const updatedWo = await tx.workOrder.update({ where: { id: wo.id }, data: { status: "VERIFIED", updatedBy: req.user!.id } });
      return { verification, workOrder: updatedWo };
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "verification",
      action: "WORK_VERIFIED",
      entityType: "WorkVerification",
      entityId: result.verification.id,
      after: { workOrderId: wo.id, decision: "VERIFIED", observations: body.observations || null, resultingStatus: result.workOrder.status },
      ...requestMeta(req),
    });

    return result;
  });

  // ---------------- Verification: reject completion (Module G) ----------------
  app.post<{ Params: { id: string } }>("/:id/reject-completion", { preHandler: [app.requirePermission("verification.reject")] }, async (req) => {
    const body = parseBody(rejectionSchema, req.body);
    const tenantId = req.user!.tenantId;
    const wo = await assertWorkOrder(app.prisma, tenantId, req.params.id);
    if (!["COMPLETED", "PENDING_VERIFICATION"].includes(wo.status)) {
      throw new AppError(409, "NOT_SUBMITTED", `Only submitted completions can be rejected (current status: ${wo.status})`);
    }
    const completion = await app.prisma.workCompletion.findFirst({ where: { workOrderId: wo.id, tenantId, status: "SUBMITTED" } });
    if (!completion) throw new AppError(409, "COMPLETION_MISSING", "No submitted completion record found for this work order");

    const result = await app.prisma.$transaction(async (tx) => {
      const verification = await tx.workVerification.create({
        data: {
          tenantId,
          workOrderId: wo.id,
          decision: "REJECTED",
          observations: body.observations || null,
          correctiveActions: body.correctiveActions || null,
          reason: body.reason.trim(),
          verifiedBy: req.user!.id,
          verifiedAt: new Date(),
        },
      });
      // Completion marked REJECTED (history kept); WO returns to work
      await tx.workCompletion.update({
        where: { id: completion.id },
        data: { status: "REJECTED", rejectionReason: body.reason.trim() },
      });
      const updatedWo = await tx.workOrder.update({ where: { id: wo.id }, data: { status: "IN_PROGRESS", updatedBy: req.user!.id } });
      return { verification, workOrder: updatedWo };
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "verification",
      action: "COMPLETION_REJECTED",
      entityType: "WorkVerification",
      entityId: result.verification.id,
      after: {
        workOrderId: wo.id,
        decision: "REJECTED",
        reason: body.reason.trim(),
        observations: body.observations || null,
        correctiveActions: body.correctiveActions || null,
        resultingStatus: result.workOrder.status,
      },
      ...requestMeta(req),
    });

    return result;
  });
}
