// ============================================================
// /api/service-requests - Module A: Service Requests (PART 03 §4)
//
// - Automatic numbering via the SERVICE_REQUEST sequence
// - Search / filtering / pagination / sorting
// - Controlled review-workflow transitions via the server-side
//   REQUEST_TRANSITIONS map (no arbitrary status moves)
// - Rejection/cancellation require a mandatory reason
// - Conversion to work orders happens in the work-orders module
//   (POST /api/work-orders with serviceRequestId)
// - Activity history from the immutable audit trail
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { allocateDocumentNumber } from "../../services/numbering.js";
import { listQuerySchema, buildOrderBy, pageWindow, parseBody } from "../../services/list-query.js";
import type { Page } from "../../types.js";
import {
  REQUEST_TRANSITIONS,
  findRequestTransition,
  type RequestStatus,
  assertServiceRequest,
  assertPropertyOfCustomer,
} from "./shared.js";

const SORTABLE = {
  requestNumber: "requestNumber",
  requestDate: "requestDate",
  priority: "priority",
  status: "status",
  createdAt: "createdAt",
} as const;

export const REQUEST_SOURCES = ["PHONE", "WHATSAPP", "FACEBOOK", "EMAIL", "WEBSITE", "WALK_IN", "OTHER"] as const;
export const REQUEST_PRIORITIES = ["LOW", "NORMAL", "HIGH", "URGENT", "EMERGENCY"] as const;
export const REQUEST_STATUSES = [
  "NEW",
  "UNDER_REVIEW",
  "AWAITING_CUSTOMER_INFORMATION",
  "INSPECTION_REQUIRED",
  "READY_FOR_OPERATIONAL_APPROVAL",
  "PENDING_COMMERCIAL_APPROVAL",
  "APPROVED_FOR_EXECUTION",
  "CONVERTED_TO_WORK_ORDER",
  "REJECTED",
  "CANCELLED",
] as const;

/** Statuses in which the request may no longer be edited. */
const TERMINAL: RequestStatus[] = ["CONVERTED_TO_WORK_ORDER", "REJECTED", "CANCELLED"];

export const requestListQuery = listQuerySchema.extend({
  q: z.string().trim().max(120).optional(),
  status: z.enum(REQUEST_STATUSES).optional(),
  priority: z.enum(REQUEST_PRIORITIES).optional(),
  source: z.enum(REQUEST_SOURCES).optional(),
  customerId: z.string().optional(),
  propertyId: z.string().optional(),
  categoryId: z.string().optional(),
  coordinatorId: z.string().optional(),
});

const requestBase = z.object({
  customerId: z.string().min(1),
  propertyId: z.string().min(1),
  unit: z.string().trim().max(80).optional().default(""),
  contactPerson: z.string().trim().max(120).optional().default(""),
  contactPhone: z.string().trim().max(30).optional().default(""),
  requestDate: z.coerce.date().optional(),
  preferredVisitDate: z.union([z.coerce.date(), z.literal("")]).optional(),
  source: z.enum(REQUEST_SOURCES),
  categoryId: z.string().min(1),
  serviceId: z.string().optional(),
  serviceDescription: z.string().trim().max(2000).optional().default(""),
  priority: z.enum(REQUEST_PRIORITIES).default("NORMAL"),
  reportedProblem: z.string().trim().max(4000).optional().default(""),
  internalNotes: z.string().trim().max(4000).optional().default(""),
  coordinatorId: z.string().optional(),
});

const createRequestSchema = requestBase.superRefine((v, ctx) => {
  if (v.propertyId && v.customerId && v.propertyId === v.customerId) {
    ctx.addIssue({ code: "custom", path: ["propertyId"], message: "Property and customer cannot be the same identifier" });
  }
});

const updateRequestSchema = requestBase.partial();

const transitionSchema = z.object({
  status: z.enum(REQUEST_STATUSES),
  reason: z.string().trim().max(1000).optional(),
});

async function assertCategory(app: FastifyInstance, tenantId: string, categoryId: string) {
  const category = await app.prisma.serviceCategory.findFirst({ where: { id: categoryId, tenantId } });
  if (!category) throw new AppError(400, "INVALID_REFERENCE", "Service category does not exist in this tenant");
  return category;
}

async function assertServiceOfCategory(app: FastifyInstance, tenantId: string, categoryId: string, serviceId?: string) {
  if (!serviceId) return null;
  const service = await app.prisma.service.findFirst({ where: { id: serviceId, tenantId } });
  if (!service) throw new AppError(400, "INVALID_REFERENCE", "Service type does not exist in this tenant");
  if (service.categoryId !== categoryId) {
    throw new AppError(400, "SERVICE_CATEGORY_MISMATCH", "The selected service type does not belong to the selected category");
  }
  return service;
}

async function assertCoordinator(app: FastifyInstance, tenantId: string, coordinatorId?: string) {
  if (!coordinatorId) return null;
  const user = await app.prisma.user.findFirst({ where: { id: coordinatorId, tenantId, deletedAt: null, isActive: true } });
  if (!user) throw new AppError(400, "INVALID_REFERENCE", "Coordinator is not an active user in this tenant");
  return user;
}

export default async function serviceRequestRoutes(app: FastifyInstance) {
  // ---------------- List ----------------
  app.get("/", { preHandler: [app.requirePermission("service_requests.view")] }, async (req): Promise<Page<unknown>> => {
    const q = requestListQuery.parse(req.query);
    const tenantId = req.user!.tenantId;
    const where: Prisma.ServiceRequestWhereInput = {
      tenantId,
      deletedAt: null,
      ...(q.status ? { status: q.status } : {}),
      ...(q.priority ? { priority: q.priority } : {}),
      ...(q.source ? { source: q.source } : {}),
      ...(q.customerId ? { customerId: q.customerId } : {}),
      ...(q.propertyId ? { propertyId: q.propertyId } : {}),
      ...(q.categoryId ? { categoryId: q.categoryId } : {}),
      ...(q.coordinatorId ? { coordinatorId: q.coordinatorId } : {}),
      ...(q.q
        ? {
            OR: [
              { requestNumber: { contains: q.q, mode: "insensitive" } },
              { contactPerson: { contains: q.q, mode: "insensitive" } },
              { contactPhone: { contains: q.q, mode: "insensitive" } },
              { reportedProblem: { contains: q.q, mode: "insensitive" } },
              { serviceDescription: { contains: q.q, mode: "insensitive" } },
              { customer: { OR: [{ firstName: { contains: q.q, mode: "insensitive" } }, { lastName: { contains: q.q, mode: "insensitive" } }, { companyName: { contains: q.q, mode: "insensitive" } }, { code: { contains: q.q, mode: "insensitive" } }] } },
              { property: { OR: [{ name: { contains: q.q, mode: "insensitive" } }, { code: { contains: q.q, mode: "insensitive" } }] } },
            ],
          }
        : {}),
    };
    const [total, items] = await Promise.all([
      app.prisma.serviceRequest.count({ where }),
      app.prisma.serviceRequest.findMany({
        where,
        include: {
          customer: { select: { id: true, code: true, firstName: true, lastName: true, companyName: true, nameEn: true, customerType: true, primaryPhone: true } },
          property: { select: { id: true, code: true, name: true, compound: true, zone: true, unitNumber: true } },
          category: { select: { id: true, code: true, nameEn: true, nameAr: true } },
          service: { select: { id: true, code: true, nameEn: true } },
          coordinator: { select: { id: true, fullName: true } },
          _count: { select: { inspections: true, workOrders: true } },
        },
        orderBy: buildOrderBy(q, SORTABLE),
        ...pageWindow(q),
      }),
    ]);
    return { items, total, page: q.page, limit: q.limit };
  });

  // ---------------- Get one ----------------
  app.get<{ Params: { id: string } }>("/:id", { preHandler: [app.requirePermission("service_requests.view")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const request = await app.prisma.serviceRequest.findFirst({
      where: { id: req.params.id, tenantId, deletedAt: null },
      include: {
        customer: true,
        property: true,
        category: { select: { id: true, code: true, nameEn: true, nameAr: true } },
        service: { select: { id: true, code: true, nameEn: true, nameAr: true, estimatedDurationMinutes: true } },
        coordinator: { select: { id: true, fullName: true, email: true } },
        inspections: {
          orderBy: { inspectionDate: "desc" },
          include: {
            inspector: { select: { id: true, fullName: true } },
            skills: { include: { skill: { select: { id: true, code: true, nameEn: true } } } },
          },
        },
        workOrders: {
          orderBy: { createdAt: "desc" },
          select: { id: true, workOrderNumber: true, status: true, workOrderType: true, priority: true, plannedStartDate: true, primaryTechnicianId: true },
        },
      },
    });
    if (!request) throw new AppError(404, "NOT_FOUND", "Service request not found");
    return request;
  });

  // ---------------- Activity history (audit trail) ----------------
  app.get<{ Params: { id: string } }>("/:id/activity", { preHandler: [app.requirePermission("service_requests.view")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    await assertServiceRequest(app.prisma, tenantId, req.params.id);
    const items = await app.prisma.auditLog.findMany({
      where: { tenantId, entityType: "ServiceRequest", entityId: req.params.id },
      orderBy: { createdAt: "desc" },
      take: 100,
      include: { user: { select: { id: true, fullName: true, email: true } } },
    });
    return { items };
  });

  // ---------------- Create ----------------
  app.post("/", { preHandler: [app.requirePermission("service_requests.create")] }, async (req, reply) => {
    const body = parseBody(createRequestSchema, req.body);
    const tenantId = req.user!.tenantId;

    const customer = await app.prisma.customer.findFirst({ where: { id: body.customerId, tenantId, status: "ACTIVE" } });
    if (!customer) throw new AppError(400, "INVALID_REFERENCE", "Customer does not exist or is not active in this tenant");
    await assertPropertyOfCustomer(app.prisma, tenantId, body.propertyId, body.customerId);
    await assertCategory(app, tenantId, body.categoryId);
    await assertServiceOfCategory(app, tenantId, body.categoryId, body.serviceId);
    await assertCoordinator(app, tenantId, body.coordinatorId);

    const request = await app.prisma.$transaction(async (tx) => {
      const requestNumber = await allocateDocumentNumber(app, tenantId, "SERVICE_REQUEST");
      return tx.serviceRequest.create({
        data: {
          tenantId,
          requestNumber,
          customerId: body.customerId,
          propertyId: body.propertyId,
          unit: body.unit || null,
          contactPerson: body.contactPerson || null,
          contactPhone: body.contactPhone || null,
          requestDate: body.requestDate ?? new Date(),
          preferredVisitDate: body.preferredVisitDate ? new Date(body.preferredVisitDate) : null,
          source: body.source,
          categoryId: body.categoryId,
          serviceId: body.serviceId ?? null,
          serviceDescription: body.serviceDescription || null,
          priority: body.priority,
          reportedProblem: body.reportedProblem || null,
          internalNotes: body.internalNotes || null,
          coordinatorId: body.coordinatorId ?? null,
          createdBy: req.user!.id,
          updatedBy: req.user!.id,
        },
      });
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "service_requests",
      action: "REQUEST_CREATED",
      entityType: "ServiceRequest",
      entityId: request.id,
      after: { requestNumber: request.requestNumber, customerCode: customer.code, source: request.source, priority: request.priority },
      ...requestMeta(req),
    });

    reply.status(201);
    return request;
  });

  // ---------------- Update editable fields ----------------
  app.patch<{ Params: { id: string } }>("/:id", { preHandler: [app.requirePermission("service_requests.update")] }, async (req) => {
    const body = parseBody(updateRequestSchema, req.body);
    const tenantId = req.user!.tenantId;
    const before = await assertServiceRequest(app.prisma, tenantId, req.params.id);
    if (TERMINAL.includes(before.status)) {
      throw new AppError(409, "REQUEST_TERMINATED", `Requests in status ${before.status} cannot be edited`);
    }

    if (body.customerId !== undefined || body.propertyId !== undefined) {
      const customerId = body.customerId ?? before.customerId;
      const propertyId = body.propertyId ?? before.propertyId;
      const customer = await app.prisma.customer.findFirst({ where: { id: customerId, tenantId, status: "ACTIVE" } });
      if (!customer) throw new AppError(400, "INVALID_REFERENCE", "Customer does not exist or is not active in this tenant");
      await assertPropertyOfCustomer(app.prisma, tenantId, propertyId, customerId);
    }
    if (body.categoryId !== undefined) await assertCategory(app, tenantId, body.categoryId);
    if (body.serviceId !== undefined || body.categoryId !== undefined) {
      await assertServiceOfCategory(app, tenantId, body.categoryId ?? before.categoryId, body.serviceId ?? undefined);
    }
    if (body.coordinatorId !== undefined) await assertCoordinator(app, tenantId, body.coordinatorId || undefined);

    const data: Prisma.ServiceRequestUpdateInput = {
      updatedBy: req.user!.id,
      ...(body.unit !== undefined ? { unit: body.unit || null } : {}),
      ...(body.contactPerson !== undefined ? { contactPerson: body.contactPerson || null } : {}),
      ...(body.contactPhone !== undefined ? { contactPhone: body.contactPhone || null } : {}),
      ...(body.requestDate !== undefined ? { requestDate: body.requestDate } : {}),
      ...(body.preferredVisitDate !== undefined ? { preferredVisitDate: body.preferredVisitDate ? new Date(body.preferredVisitDate) : null } : {}),
      ...(body.serviceDescription !== undefined ? { serviceDescription: body.serviceDescription || null } : {}),
      ...(body.priority !== undefined ? { priority: body.priority } : {}),
      ...(body.reportedProblem !== undefined ? { reportedProblem: body.reportedProblem || null } : {}),
      ...(body.internalNotes !== undefined ? { internalNotes: body.internalNotes || null } : {}),
      ...(body.customerId !== undefined ? { customer: { connect: { id: body.customerId } } } : {}),
      ...(body.propertyId !== undefined ? { property: { connect: { id: body.propertyId } } } : {}),
      ...(body.categoryId !== undefined ? { category: { connect: { id: body.categoryId } } } : {}),
      ...(body.serviceId !== undefined ? { service: body.serviceId ? { connect: { id: body.serviceId } } : { disconnect: true } } : {}),
      ...(body.coordinatorId !== undefined ? { coordinator: body.coordinatorId ? { connect: { id: body.coordinatorId } } : { disconnect: true } } : {}),
    };

    const request = await app.prisma.serviceRequest.update({ where: { id: before.id }, data });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "service_requests",
      action: "REQUEST_UPDATED",
      entityType: "ServiceRequest",
      entityId: request.id,
      before: { priority: before.priority, contactPerson: before.contactPerson, preferredVisitDate: before.preferredVisitDate },
      after: { priority: request.priority, contactPerson: request.contactPerson, preferredVisitDate: request.preferredVisitDate },
      ...requestMeta(req),
    });

    return request;
  });

  // ---------------- Controlled status transition ----------------
  app.post<{ Params: { id: string } }>("/:id/transition", { preHandler: [app.requirePermission("service_requests.review")] }, async (req) => {
    const body = parseBody(transitionSchema, req.body);
    const tenantId = req.user!.tenantId;
    const before = await assertServiceRequest(app.prisma, tenantId, req.params.id);

    // No direct path into CONVERTED_TO_WORK_ORDER (conversion endpoint owns it)
    if (body.status === "CONVERTED_TO_WORK_ORDER") {
      throw new AppError(400, "INVALID_TRANSITION", "Use work-order conversion to convert a request");
    }

    const transition = findRequestTransition(before.status, body.status);
    if (!transition) {
      throw new AppError(409, "INVALID_TRANSITION", `Transition ${before.status} -> ${body.status} is not allowed`);
    }
    // The specific transition may need a stronger permission (reject)
    if (!req.user!.permissions.has(transition.permission)) {
      throw new AppError(403, "FORBIDDEN", `Missing permission: ${transition.permission}`);
    }
    if (transition.requiresReason && !body.reason?.trim()) {
      throw new AppError(400, "REASON_REQUIRED", `A reason is required to move a request to ${body.status}`);
    }

    // PART 04 §9 commercial gate: the commercial handoff can only move
    // to APPROVED_FOR_EXECUTION when the linked quotation is
    // CUSTOMER_APPROVED (and not expired), or through an authorized
    // zero-charge waiver (quotations.waive + reason).
    let commercialWaiver = false;
    if (before.status === "PENDING_COMMERCIAL_APPROVAL" && body.status === "APPROVED_FOR_EXECUTION") {
      const approvedQuotation = await app.prisma.quotation.findFirst({
        where: {
          tenantId,
          serviceRequestId: before.id,
          status: "CUSTOMER_APPROVED",
          deletedAt: null,
        },
        orderBy: { revision: "desc" },
      });
      if (!approvedQuotation || approvedQuotation.validUntil.getTime() <= Date.now()) {
        if (req.user!.permissions.has("quotations.waive") && body.reason?.trim()) {
          commercialWaiver = true; // zero-charge / no-charge authorized waiver
        } else {
          throw new AppError(
            409,
            "QUOTATION_APPROVAL_REQUIRED",
            "The request can only be approved for execution after the customer approves its quotation (or an authorized zero-charge waiver with a reason)"
          );
        }
      }
    }

    const request = await app.prisma.serviceRequest.update({
      where: { id: before.id },
      data: {
        status: body.status,
        statusReason: body.reason?.trim() || null,
        ...(body.status === "REJECTED" ? { rejectionReason: body.reason!.trim() } : {}),
        ...(body.status === "CANCELLED" ? { cancellationReason: body.reason!.trim() } : {}),
        updatedBy: req.user!.id,
      },
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "service_requests",
      action: transition.action,
      entityType: "ServiceRequest",
      entityId: request.id,
      before: { status: before.status },
      after: {
        status: request.status,
        reason: body.reason?.trim() ?? null,
        ...(commercialWaiver ? { commercialWaiver: true, waiverBy: req.user!.id } : {}),
      },
      ...requestMeta(req),
    });

    return request;
  });

  // ---------------- Assign operations coordinator ----------------
  app.post<{ Params: { id: string } }>("/:id/assign", { preHandler: [app.requirePermission("service_requests.assign")] }, async (req) => {
    const body = parseBody(z.object({ coordinatorId: z.string().min(1) }), req.body);
    const tenantId = req.user!.tenantId;
    const before = await assertServiceRequest(app.prisma, tenantId, req.params.id);
    if (TERMINAL.includes(before.status)) {
      throw new AppError(409, "REQUEST_TERMINATED", `Requests in status ${before.status} cannot be edited`);
    }
    const coordinator = await assertCoordinator(app, tenantId, body.coordinatorId);

    const request = await app.prisma.serviceRequest.update({
      where: { id: before.id },
      data: { coordinatorId: body.coordinatorId, updatedBy: req.user!.id },
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "service_requests",
      action: "REQUEST_COORDINATOR_ASSIGNED",
      entityType: "ServiceRequest",
      entityId: request.id,
      before: { coordinatorId: before.coordinatorId },
      after: { coordinatorId: request.coordinatorId, coordinatorName: coordinator?.fullName ?? null },
      ...requestMeta(req),
    });

    return request;
  });

  // Silent: map used by documentation tooling
  void REQUEST_TRANSITIONS;
}
