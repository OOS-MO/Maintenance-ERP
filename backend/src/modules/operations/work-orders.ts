// ============================================================
// /api/work-orders - Module C: Work Orders (PART 03 §6)
//
// - Automatic numbering via the WORK_ORDER sequence
// - Creation paths:
//   * CONVERTED from an eligible (APPROVED_FOR_EXECUTION) service
//     request - requires work_orders.create + service_requests.convert
//   * STANDALONE with a mandatory documented justification -
//     requires work_orders.create (both permissions, the reason is
//     audited)
// - Duplicate conversion prevented unless an additional linked WO is
//   explicitly created with a documented reason (§6)
// - Controlled status transitions via WORK_ORDER_TRANSITIONS - every
//   move validated by the backend, reason required where flagged
// - CLOSE requires a completion record AND a VERIFIED decision
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { allocateDocumentNumber } from "../../services/numbering.js";
import { listQuerySchema, buildOrderBy, pageWindow, parseBody } from "../../services/list-query.js";
import type { Page } from "../../types.js";
import { assertWorkOrder, assertPropertyOfCustomer, findWorkOrderTransition, WORK_ORDER_TRANSITIONS } from "./shared.js";
import { assertCatalogRows } from "../technicians/shared.js";

const SORTABLE = {
  workOrderNumber: "workOrderNumber",
  status: "status",
  priority: "priority",
  plannedStartDate: "plannedStartDate",
  plannedCompletionDate: "plannedCompletionDate",
  createdAt: "createdAt",
} as const;

export const WORK_ORDER_TYPES = ["INSPECTION", "CORRECTIVE_MAINTENANCE", "PREVENTIVE_MAINTENANCE", "EMERGENCY", "FOLLOW_UP"] as const;
export const WORK_ORDER_STATUSES = [
  "DRAFT",
  "PENDING_APPROVAL",
  "APPROVED",
  "READY_FOR_ASSIGNMENT",
  "ASSIGNED",
  "SCHEDULED",
  "ACCEPTED_BY_TECHNICIAN",
  "IN_PROGRESS",
  "ON_HOLD",
  "PENDING_CUSTOMER",
  "PENDING_PARTS",
  "COMPLETED",
  "PENDING_VERIFICATION",
  "VERIFIED",
  "CLOSED",
  "CANCELLED",
] as const;
export const PRIORITIES = ["LOW", "NORMAL", "HIGH", "URGENT", "EMERGENCY"] as const;

const WO_EDITABLE_STATUSES = new Set(["DRAFT", "PENDING_APPROVAL", "APPROVED", "READY_FOR_ASSIGNMENT", "ASSIGNED", "SCHEDULED", "ACCEPTED_BY_TECHNICIAN", "IN_PROGRESS", "ON_HOLD", "PENDING_CUSTOMER", "PENDING_PARTS"]);

export const workOrderListQuery = listQuerySchema.extend({
  q: z.string().trim().max(120).optional(),
  status: z.enum(WORK_ORDER_STATUSES).optional(),
  priority: z.enum(PRIORITIES).optional(),
  workOrderType: z.enum(WORK_ORDER_TYPES).optional(),
  customerId: z.string().optional(),
  propertyId: z.string().optional(),
  technicianId: z.string().optional(),
  coordinatorId: z.string().optional(),
  serviceRequestId: z.string().optional(),
  categoryId: z.string().optional(),
  unassigned: z.enum(["true", "false"]).optional(),
  overdue: z.enum(["true", "false"]).optional(),
});

const workOrderBase = z
  .object({
    serviceRequestId: z.string().optional(),
    /** Mandatory documented reason when creating an ADDITIONAL work
     * order from an already-converted request (§6). */
    additionalReason: z.string().trim().max(2000).optional(),
    /** Mandatory justification for standalone creation (§6). */
    standaloneReason: z.string().trim().max(2000).optional(),
    customerId: z.string().min(1),
    propertyId: z.string().min(1),
    unit: z.string().trim().max(80).optional().default(""),
    categoryId: z.string().min(1),
    serviceId: z.string().optional(),
    workOrderType: z.enum(WORK_ORDER_TYPES),
    jobDescription: z.string().trim().min(3).max(4000),
    jobScope: z.string().trim().max(4000).optional().default(""),
    priority: z.enum(PRIORITIES).default("NORMAL"),
    plannedStartDate: z.union([z.coerce.date(), z.literal("")]).optional(),
    plannedCompletionDate: z.union([z.coerce.date(), z.literal("")]).optional(),
    coordinatorId: z.string().optional(),
    requiredSkills: z.array(z.string()).max(20).optional().default([]),
    safetyInstructions: z.string().trim().max(4000).optional().default(""),
    customerAccessInstructions: z.string().trim().max(4000).optional().default(""),
    internalNotes: z.string().trim().max(4000).optional().default(""),
    approvalReference: z.string().trim().max(200).optional().default(""),
  })
  .superRefine((v, ctx) => {
    if (!v.serviceRequestId && !v.standaloneReason?.trim()) {
      ctx.addIssue({ code: "custom", path: ["standaloneReason"], message: "Standalone work orders require a documented justification" });
    }
  });

const updateWorkOrderSchema = z.object({
  unit: z.string().trim().max(80).optional(),
  jobDescription: z.string().trim().min(3).max(4000).optional(),
  jobScope: z.string().trim().max(4000).optional(),
  priority: z.enum(PRIORITIES).optional(),
  plannedStartDate: z.union([z.coerce.date(), z.literal("")]).optional(),
  plannedCompletionDate: z.union([z.coerce.date(), z.literal("")]).optional(),
  coordinatorId: z.union([z.string(), z.literal("")]).optional(),
  requiredSkills: z.array(z.string()).max(20).optional(),
  safetyInstructions: z.string().trim().max(4000).optional(),
  customerAccessInstructions: z.string().trim().max(4000).optional(),
  internalNotes: z.string().trim().max(4000).optional(),
});

const transitionSchema = z.object({
  status: z.enum(WORK_ORDER_STATUSES),
  reason: z.string().trim().max(2000).optional(),
  approvalReference: z.string().trim().max(200).optional(),
});

const WO_DETAIL_INCLUDE = {
  customer: { select: { id: true, code: true, firstName: true, lastName: true, companyName: true, nameEn: true, customerType: true, primaryPhone: true, whatsapp: true } },
  property: { select: { id: true, code: true, name: true, compound: true, zone: true, unitNumber: true, address: true, accessInstructions: true } },
  category: { select: { id: true, code: true, nameEn: true, nameAr: true } },
  service: { select: { id: true, code: true, nameEn: true, estimatedDurationMinutes: true } },
  serviceRequest: { select: { id: true, requestNumber: true, status: true, priority: true, reportedProblem: true } },
  primaryTechnician: { select: { id: true, code: true, fullName: true, mobile: true, status: true } },
  coordinator: { select: { id: true, fullName: true, email: true } },
  approver: { select: { id: true, fullName: true } },
  skills: { include: { skill: { select: { id: true, code: true, nameEn: true } } } },
  assignments: {
    orderBy: { assignedAt: "desc" as const },
    include: {
      technician: { select: { id: true, code: true, fullName: true, status: true, technicianType: true } },
    },
  },
  scheduleSlots: {
    orderBy: { createdAt: "desc" as const },
    include: { technician: { select: { id: true, code: true, fullName: true } } },
  },
  execution: true,
  events: {
    orderBy: { occurredAt: "desc" as const },
    include: {
      user: { select: { id: true, fullName: true } },
      technician: { select: { id: true, fullName: true } },
    },
  },
  completion: true,
  verifications: {
    orderBy: { verifiedAt: "desc" as const },
  },
  // PART 04 - commercial panel (§9): the linked quotation + approval
  // evidence + revision history; addendum (supplemental) quotations
  quotation: {
    select: {
      id: true, quotationNumber: true, revision: true, status: true,
      currency: true, grandTotal: true, validUntil: true,
      decisionChannel: true, decisionContactName: true, customerDecisionAt: true,
      decisionEvidenceFileId: true, decisionRecordedBy: true, warrantyDays: true,
      internalApprovalRequired: true,
    },
  },
  quotations: {
    orderBy: { revision: "desc" as const },
    select: { id: true, revision: true, status: true, grandTotal: true, currency: true, createdAt: true },
  },
  addendumQuotations: {
    orderBy: { createdAt: "desc" as const },
    select: { id: true, quotationNumber: true, revision: true, status: true, grandTotal: true, currency: true, customerDecisionAt: true },
  },
} satisfies Prisma.WorkOrderInclude;

export default async function workOrderRoutes(app: FastifyInstance) {
  // ---------------- List ----------------
  app.get("/", { preHandler: [app.requirePermission("work_orders.view")] }, async (req): Promise<Page<unknown>> => {
    const q = workOrderListQuery.parse(req.query);
    const tenantId = req.user!.tenantId;
    const now = new Date();
    const where: Prisma.WorkOrderWhereInput = {
      tenantId,
      deletedAt: null,
      ...(q.status ? { status: q.status } : {}),
      ...(q.priority ? { priority: q.priority } : {}),
      ...(q.workOrderType ? { workOrderType: q.workOrderType } : {}),
      ...(q.customerId ? { customerId: q.customerId } : {}),
      ...(q.propertyId ? { propertyId: q.propertyId } : {}),
      ...(q.coordinatorId ? { coordinatorId: q.coordinatorId } : {}),
      ...(q.serviceRequestId ? { serviceRequestId: q.serviceRequestId } : {}),
      ...(q.categoryId ? { categoryId: q.categoryId } : {}),
      ...(q.technicianId ? { primaryTechnicianId: q.technicianId } : {}),
      ...(q.unassigned === "true" ? { primaryTechnicianId: null, status: { in: ["DRAFT", "PENDING_APPROVAL", "APPROVED", "READY_FOR_ASSIGNMENT"] } } : {}),
      ...(q.overdue === "true"
        ? { plannedCompletionDate: { lt: now }, status: { in: ["READY_FOR_ASSIGNMENT", "ASSIGNED", "SCHEDULED", "ACCEPTED_BY_TECHNICIAN", "IN_PROGRESS", "ON_HOLD", "PENDING_CUSTOMER", "PENDING_PARTS"] } }
        : {}),
      ...(q.q
        ? {
            OR: [
              { workOrderNumber: { contains: q.q, mode: "insensitive" } },
              { jobDescription: { contains: q.q, mode: "insensitive" } },
              { customer: { OR: [{ firstName: { contains: q.q, mode: "insensitive" } }, { lastName: { contains: q.q, mode: "insensitive" } }, { companyName: { contains: q.q, mode: "insensitive" } }, { code: { contains: q.q, mode: "insensitive" } }] } },
              { property: { OR: [{ name: { contains: q.q, mode: "insensitive" } }, { code: { contains: q.q, mode: "insensitive" } }] } },
              { serviceRequest: { requestNumber: { contains: q.q, mode: "insensitive" } } },
            ],
          }
        : {}),
    };
    const [total, items] = await Promise.all([
      app.prisma.workOrder.count({ where }),
      app.prisma.workOrder.findMany({
        where,
        include: {
          customer: { select: { id: true, code: true, firstName: true, lastName: true, companyName: true, customerType: true } },
          property: { select: { id: true, code: true, name: true } },
          category: { select: { id: true, code: true, nameEn: true } },
          serviceRequest: { select: { id: true, requestNumber: true } },
          primaryTechnician: { select: { id: true, code: true, fullName: true } },
          coordinator: { select: { id: true, fullName: true } },
          // PART 04: gate visibility (status only - totals stay behind quotations.view)
          quotation: { select: { id: true, status: true, quotationNumber: true, revision: true } },
        },
        orderBy: buildOrderBy(q, SORTABLE),
        ...pageWindow(q),
      }),
    ]);
    return { items, total, page: q.page, limit: q.limit };
  });

  // ---------------- Get one ----------------
  app.get<{ Params: { id: string } }>("/:id", { preHandler: [app.requirePermission("work_orders.view")] }, async (req) => {
    const wo = await app.prisma.workOrder.findFirst({
      where: { id: req.params.id, tenantId: req.user!.tenantId, deletedAt: null },
      include: WO_DETAIL_INCLUDE,
    });
    if (!wo) throw new AppError(404, "NOT_FOUND", "Work order not found");
    return wo;
  });

  // ---------------- Activity history (audit trail) ----------------
  app.get<{ Params: { id: string } }>("/:id/activity", { preHandler: [app.requirePermission("work_orders.view")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    await assertWorkOrder(app.prisma, tenantId, req.params.id);
    const items = await app.prisma.auditLog.findMany({
      where: { tenantId, entityType: "WorkOrder", entityId: req.params.id },
      orderBy: { createdAt: "desc" },
      take: 200,
      include: { user: { select: { id: true, fullName: true, email: true } } },
    });
    return { items };
  });

  // ---------------- Create (converted or standalone) ----------------
  app.post("/", { preHandler: [app.requirePermission("work_orders.create")] }, async (req, reply) => {
    const body = parseBody(workOrderBase, req.body);
    const tenantId = req.user!.tenantId;

    const customer = await app.prisma.customer.findFirst({ where: { id: body.customerId, tenantId, status: "ACTIVE" } });
    if (!customer) throw new AppError(400, "INVALID_REFERENCE", "Customer does not exist or is not active in this tenant");
    await assertPropertyOfCustomer(app.prisma, tenantId, body.propertyId, body.customerId);
    const category = await app.prisma.serviceCategory.findFirst({ where: { id: body.categoryId, tenantId } });
    if (!category) throw new AppError(400, "INVALID_REFERENCE", "Service category does not exist in this tenant");
    if (body.serviceId) {
      const service = await app.prisma.service.findFirst({ where: { id: body.serviceId, tenantId } });
      if (!service || service.categoryId !== body.categoryId) {
        throw new AppError(400, "SERVICE_CATEGORY_MISMATCH", "Service type does not belong to the selected category");
      }
    }
    if (body.coordinatorId) {
      const coordinator = await app.prisma.user.findFirst({ where: { id: body.coordinatorId, tenantId, deletedAt: null, isActive: true } });
      if (!coordinator) throw new AppError(400, "INVALID_REFERENCE", "Coordinator is not an active user in this tenant");
    }
    if (body.requiredSkills?.length) {
      await assertCatalogRows(app, app.prisma.skill, tenantId, body.requiredSkills);
    }

    let requestRow: { id: string; requestNumber: string; status: string } | null = null;
    let converted = false;
    if (body.serviceRequestId) {
      // Conversion path: the caller must ALSO hold service_requests.convert
      if (!req.user!.permissions.has("service_requests.convert")) {
        throw new AppError(403, "FORBIDDEN", "Missing permission: service_requests.convert");
      }
      const request = await app.prisma.serviceRequest.findFirst({ where: { id: body.serviceRequestId, tenantId, deletedAt: null } });
      if (!request) throw new AppError(404, "NOT_FOUND", "Service request not found");
      if (request.status !== "APPROVED_FOR_EXECUTION") {
        throw new AppError(409, "REQUEST_NOT_APPROVED", `Only APPROVED_FOR_EXECUTION requests can be converted (current: ${request.status})`);
      }
      // Duplicate prevention (§6): an additional linked WO needs an
      // explicitly documented reason from an authorized user.
      const existing = await app.prisma.workOrder.findFirst({ where: { tenantId, serviceRequestId: request.id, deletedAt: null } });
      if (existing && !body.additionalReason?.trim()) {
        throw new AppError(409, "DUPLICATE_WORK_ORDER", `A work order (${existing.workOrderNumber}) already exists for this request - provide an additionalReason to create another linked work order`);
      }
      requestRow = { id: request.id, requestNumber: request.requestNumber, status: request.status };
      converted = true;
    }

    const wo = await app.prisma.$transaction(async (tx) => {
      const workOrderNumber = await allocateDocumentNumber(app, tenantId, "WORK_ORDER");
      const created = await tx.workOrder.create({
        data: {
          tenantId,
          workOrderNumber,
          serviceRequestId: body.serviceRequestId ?? null,
          conversionReason: body.serviceRequestId ? body.additionalReason || body.standaloneReason || null : body.standaloneReason || null,
          customerId: body.customerId,
          propertyId: body.propertyId,
          unit: body.unit || null,
          categoryId: body.categoryId,
          serviceId: body.serviceId ?? null,
          workOrderType: body.workOrderType,
          jobDescription: body.jobDescription,
          jobScope: body.jobScope || null,
          priority: body.priority,
          plannedStartDate: body.plannedStartDate ? new Date(body.plannedStartDate) : null,
          plannedCompletionDate: body.plannedCompletionDate ? new Date(body.plannedCompletionDate) : null,
          coordinatorId: body.coordinatorId ?? null,
          safetyInstructions: body.safetyInstructions || null,
          customerAccessInstructions: body.customerAccessInstructions || null,
          internalNotes: body.internalNotes || null,
          approvalReference: body.approvalReference || null,
          createdBy: req.user!.id,
          updatedBy: req.user!.id,
          ...(body.requiredSkills?.length ? { skills: { create: body.requiredSkills.map((skillId) => ({ skillId })) } } : {}),
        },
      });
      // Atomic: the request flips to CONVERTED_TO_WORK_ORDER in the
      // same transaction that creates the WO (PART 03 §13 rule 3).
      if (converted && requestRow) {
        await tx.serviceRequest.update({
          where: { id: requestRow.id },
          data: { status: "CONVERTED_TO_WORK_ORDER", statusReason: `Converted to ${workOrderNumber}`, updatedBy: req.user!.id },
        });
      }
      return created;
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "work_orders",
      action: converted ? "WO_CREATED_FROM_REQUEST" : "WO_CREATED_STANDALONE",
      entityType: "WorkOrder",
      entityId: wo.id,
      after: {
        workOrderNumber: wo.workOrderNumber,
        requestNumber: requestRow?.requestNumber ?? null,
        standaloneReason: converted ? null : body.standaloneReason,
        additionalReason: converted ? body.additionalReason ?? null : null,
        workOrderType: wo.workOrderType,
        priority: wo.priority,
      },
      ...requestMeta(req),
    });

    reply.status(201);
    return wo;
  });

  // ---------------- Update editable fields ----------------
  app.patch<{ Params: { id: string } }>("/:id", { preHandler: [app.requirePermission("work_orders.update")] }, async (req) => {
    const body = parseBody(updateWorkOrderSchema, req.body);
    const tenantId = req.user!.tenantId;
    const before = await assertWorkOrder(app.prisma, tenantId, req.params.id);
    if (!WO_EDITABLE_STATUSES.has(before.status)) {
      throw new AppError(409, "WO_NOT_EDITABLE", `Work orders in status ${before.status} cannot be edited`);
    }
    if (body.coordinatorId) {
      const coordinator = await app.prisma.user.findFirst({ where: { id: body.coordinatorId, tenantId, deletedAt: null, isActive: true } });
      if (!coordinator) throw new AppError(400, "INVALID_REFERENCE", "Coordinator is not an active user in this tenant");
    }
    if (body.requiredSkills?.length) {
      await assertCatalogRows(app, app.prisma.skill, tenantId, body.requiredSkills);
    }

    const wo = await app.prisma.$transaction(async (tx) => {
      const updated = await tx.workOrder.update({
        where: { id: before.id },
        data: {
          updatedBy: req.user!.id,
          ...(body.unit !== undefined ? { unit: body.unit || null } : {}),
          ...(body.jobDescription !== undefined ? { jobDescription: body.jobDescription } : {}),
          ...(body.jobScope !== undefined ? { jobScope: body.jobScope || null } : {}),
          ...(body.priority !== undefined ? { priority: body.priority } : {}),
          ...(body.plannedStartDate !== undefined ? { plannedStartDate: body.plannedStartDate ? new Date(body.plannedStartDate) : null } : {}),
          ...(body.plannedCompletionDate !== undefined ? { plannedCompletionDate: body.plannedCompletionDate ? new Date(body.plannedCompletionDate) : null } : {}),
          ...(body.safetyInstructions !== undefined ? { safetyInstructions: body.safetyInstructions || null } : {}),
          ...(body.customerAccessInstructions !== undefined ? { customerAccessInstructions: body.customerAccessInstructions || null } : {}),
          ...(body.internalNotes !== undefined ? { internalNotes: body.internalNotes || null } : {}),
          ...(body.coordinatorId !== undefined ? { coordinatorId: body.coordinatorId || null } : {}),
        },
      });
      if (body.requiredSkills !== undefined) {
        await tx.workOrderSkill.deleteMany({ where: { workOrderId: updated.id } });
        if (body.requiredSkills.length > 0) {
          await tx.workOrderSkill.createMany({ data: body.requiredSkills.map((skillId) => ({ workOrderId: updated.id, skillId })) });
        }
      }
      return updated;
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "work_orders",
      action: "WO_UPDATED",
      entityType: "WorkOrder",
      entityId: wo.id,
      before: { priority: before.priority, plannedStartDate: before.plannedStartDate, plannedCompletionDate: before.plannedCompletionDate },
      after: { priority: wo.priority, plannedStartDate: wo.plannedStartDate, plannedCompletionDate: wo.plannedCompletionDate },
      ...requestMeta(req),
    });

    return wo;
  });

  // ---------------- Controlled status transition ----------------
  app.post<{ Params: { id: string } }>("/:id/transition", { preHandler: [app.requirePermission("work_orders.update")] }, async (req) => {
    const body = parseBody(transitionSchema, req.body);
    const tenantId = req.user!.tenantId;
    const before = await assertWorkOrder(app.prisma, tenantId, req.params.id);

    const transition = findWorkOrderTransition(before.status, body.status);
    if (!transition) {
      throw new AppError(409, "INVALID_TRANSITION", `Transition ${before.status} -> ${body.status} is not allowed`);
    }
    if (!req.user!.permissions.has(transition.permission)) {
      throw new AppError(403, "FORBIDDEN", `Missing permission: ${transition.permission}`);
    }
    if (transition.requiresReason && !body.reason?.trim()) {
      throw new AppError(400, "REASON_REQUIRED", `A reason is required to move a work order to ${body.status}`);
    }

    // Closure safeguard (PART 03 §10): CLOSED requires completion AND a
    // VERIFIED decision, unless the authorized cancellation path was
    // used (CANCELLED has its own required reason).
    if (body.status === "CLOSED") {
      const [completion, verified] = await Promise.all([
        app.prisma.workCompletion.findFirst({ where: { workOrderId: before.id, tenantId, status: "SUBMITTED" } }),
        app.prisma.workVerification.findFirst({ where: { workOrderId: before.id, tenantId, decision: "VERIFIED" } }),
      ]);
      if (!completion || !verified) {
        throw new AppError(409, "CLOSURE_REQUIREMENTS_MISSING", "A work order can only be closed after a completion record and a VERIFIED decision exist");
      }
    }
    if (body.status === "APPROVED" && !body.approvalReference?.trim() && !before.approvalReference) {
      // Approval reference is optional but recorded when supplied
    }

    const wo = await app.prisma.workOrder.update({
      where: { id: before.id },
      data: {
        status: body.status,
        updatedBy: req.user!.id,
        ...(body.status === "APPROVED" ? { approvedBy: req.user!.id, approvalDate: new Date(), ...(body.approvalReference ? { approvalReference: body.approvalReference } : {}) } : {}),
        ...(body.status === "CANCELLED" ? { cancellationReason: body.reason!.trim() } : {}),
      },
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "work_orders",
      action: transition.action,
      entityType: "WorkOrder",
      entityId: wo.id,
      before: { status: before.status },
      after: { status: wo.status, reason: body.reason?.trim() ?? null, approvalReference: body.approvalReference ?? null },
      ...requestMeta(req),
    });

    return wo;
  });

  // Silence unused linter for the exported rule table (docs tooling)
  void WORK_ORDER_TRANSITIONS;
}
