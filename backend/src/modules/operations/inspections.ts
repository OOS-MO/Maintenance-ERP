// ============================================================
// /api/inspections - Module B: Inspection & Triage (PART 03 §5)
//
// - Automatic numbering via the INSPECTION sequence
// - Multiple inspection records per request (complete history kept)
// - Inspection results drive the request status automatically via
//   the INSPECTION_RESULT_REQUEST_STATUS map (review-desk states only)
// - No cost calculation, no financial commitments (§5)
// - Attachments via /api/attachments/INSPECTION/:id (photos)
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { allocateDocumentNumber } from "../../services/numbering.js";
import { listQuerySchema, buildOrderBy, pageWindow, parseBody } from "../../services/list-query.js";
import type { Page } from "../../types.js";
import { assertServiceRequest, INSPECTION_RESULT_REQUEST_STATUS } from "./shared.js";
import { assertCatalogRows } from "../technicians/shared.js";

const SORTABLE = {
  inspectionNumber: "inspectionNumber",
  inspectionDate: "inspectionDate",
  createdAt: "createdAt",
} as const;

export const INSPECTION_TYPES = ["INITIAL", "FOLLOW_UP", "VERIFICATION", "OTHER"] as const;
export const INSPECTION_RESULTS = [
  "NO_INSPECTION_REQUIRED",
  "INSPECTION_COMPLETED",
  "ADDITIONAL_INSPECTION_REQUIRED",
  "CUSTOMER_INFORMATION_REQUIRED",
  "REQUIRES_COMMERCIAL_REVIEW",
  "NOT_SERVICEABLE",
] as const;

export const inspectionListQuery = listQuerySchema.extend({
  q: z.string().trim().max(120).optional(),
  serviceRequestId: z.string().optional(),
  inspectorId: z.string().optional(),
  result: z.enum(INSPECTION_RESULTS).optional(),
  inspectionType: z.enum(INSPECTION_TYPES).optional(),
});

const inspectionBase = z.object({
  serviceRequestId: z.string().min(1),
  inspectorId: z.string().min(1),
  inspectionDate: z.coerce.date().optional(),
  inspectionType: z.enum(INSPECTION_TYPES),
  problemDescription: z.string().trim().max(4000).optional().default(""),
  observedConditions: z.string().trim().max(4000).optional().default(""),
  suspectedCause: z.string().trim().max(2000).optional().default(""),
  recommendedAction: z.string().trim().max(2000).optional().default(""),
  requiredCategoryId: z.string().optional(),
  requiredSkills: z.array(z.string()).max(20).optional().default([]),
  requiredDurationMinutes: z.number().int().min(0).max(60 * 40).optional(),
  requiredMaterials: z.string().trim().max(2000).optional().default(""),
  customerRemarks: z.string().trim().max(2000).optional().default(""),
  internalRemarks: z.string().trim().max(2000).optional().default(""),
  result: z.enum(INSPECTION_RESULTS).optional(),
});

export default async function inspectionRoutes(app: FastifyInstance) {
  // ---------------- List ----------------
  app.get("/", { preHandler: [app.requirePermission("inspections.view")] }, async (req): Promise<Page<unknown>> => {
    const q = inspectionListQuery.parse(req.query);
    const tenantId = req.user!.tenantId;
    const where: Prisma.InspectionWhereInput = {
      tenantId,
      ...(q.serviceRequestId ? { serviceRequestId: q.serviceRequestId } : {}),
      ...(q.inspectorId ? { inspectorId: q.inspectorId } : {}),
      ...(q.result ? { result: q.result } : {}),
      ...(q.inspectionType ? { inspectionType: q.inspectionType } : {}),
      ...(q.q
        ? {
            OR: [
              { inspectionNumber: { contains: q.q, mode: "insensitive" } },
              { problemDescription: { contains: q.q, mode: "insensitive" } },
              { observedConditions: { contains: q.q, mode: "insensitive" } },
              { recommendedAction: { contains: q.q, mode: "insensitive" } },
            ],
          }
        : {}),
    };
    const [total, items] = await Promise.all([
      app.prisma.inspection.count({ where }),
      app.prisma.inspection.findMany({
        where,
        include: {
          serviceRequest: { select: { id: true, requestNumber: true, status: true, priority: true } },
          inspector: { select: { id: true, fullName: true } },
          requiredCategory: { select: { id: true, code: true, nameEn: true } },
          skills: { include: { skill: { select: { id: true, code: true, nameEn: true } } } },
        },
        orderBy: buildOrderBy(q, SORTABLE),
        ...pageWindow(q),
      }),
    ]);
    return { items, total, page: q.page, limit: q.limit };
  });

  // ---------------- Get one ----------------
  app.get<{ Params: { id: string } }>("/:id", { preHandler: [app.requirePermission("inspections.view")] }, async (req) => {
    const inspection = await app.prisma.inspection.findFirst({
      where: { id: req.params.id, tenantId: req.user!.tenantId },
      include: {
        serviceRequest: {
          select: { id: true, requestNumber: true, status: true, priority: true, customer: { select: { id: true, code: true, firstName: true, lastName: true, companyName: true } }, property: { select: { id: true, code: true, name: true } } },
        },
        inspector: { select: { id: true, fullName: true, email: true } },
        requiredCategory: { select: { id: true, code: true, nameEn: true, nameAr: true } },
        skills: { include: { skill: { select: { id: true, code: true, nameEn: true } } } },
      },
    });
    if (!inspection) throw new AppError(404, "NOT_FOUND", "Inspection not found");
    return inspection;
  });

  // ---------------- Create ----------------
  app.post("/", { preHandler: [app.requirePermission("inspections.create")] }, async (req, reply) => {
    const body = parseBody(inspectionBase, req.body);
    const tenantId = req.user!.tenantId;

    const request = await assertServiceRequest(app.prisma, tenantId, body.serviceRequestId);
    if (["CONVERTED_TO_WORK_ORDER", "REJECTED", "CANCELLED"].includes(request.status)) {
      throw new AppError(409, "REQUEST_TERMINATED", `Inspections cannot be added to a request in status ${request.status}`);
    }
    const inspector = await app.prisma.user.findFirst({ where: { id: body.inspectorId, tenantId, deletedAt: null, isActive: true } });
    if (!inspector) throw new AppError(400, "INVALID_REFERENCE", "Inspector is not an active user in this tenant");
    if (body.requiredCategoryId) {
      const category = await app.prisma.serviceCategory.findFirst({ where: { id: body.requiredCategoryId, tenantId } });
      if (!category) throw new AppError(400, "INVALID_REFERENCE", "Required service category does not exist in this tenant");
    }
    if (body.requiredSkills?.length) {
      await assertCatalogRows(app, app.prisma.skill, tenantId, body.requiredSkills);
    }

    const created = await app.prisma.$transaction(async (tx) => {
      const inspectionNumber = await allocateDocumentNumber(app, tenantId, "INSPECTION");
      const inspection = await tx.inspection.create({
        data: {
          tenantId,
          inspectionNumber,
          serviceRequestId: body.serviceRequestId,
          inspectorId: body.inspectorId,
          inspectionDate: body.inspectionDate ?? new Date(),
          inspectionType: body.inspectionType,
          problemDescription: body.problemDescription || null,
          observedConditions: body.observedConditions || null,
          suspectedCause: body.suspectedCause || null,
          recommendedAction: body.recommendedAction || null,
          requiredCategoryId: body.requiredCategoryId ?? null,
          requiredDurationMinutes: body.requiredDurationMinutes ?? null,
          requiredMaterials: body.requiredMaterials || null,
          customerRemarks: body.customerRemarks || null,
          internalRemarks: body.internalRemarks || null,
          result: body.result ?? null,
          createdBy: req.user!.id,
          updatedBy: req.user!.id,
          ...(body.requiredSkills?.length ? { skills: { create: body.requiredSkills.map((skillId) => ({ skillId })) } } : {}),
        },
      });

      // Inspection result drives the request status (documented rule):
      // only from review-desk states, never past an authorized decision.
      if (body.result) {
        const target = INSPECTION_RESULT_REQUEST_STATUS[body.result];
        const reviewDesk = ["NEW", "UNDER_REVIEW", "AWAITING_CUSTOMER_INFORMATION", "INSPECTION_REQUIRED"];
        if (target && reviewDesk.includes(request.status)) {
          await tx.serviceRequest.update({
            where: { id: request.id },
            data: { status: target, statusReason: `Inspection ${inspectionNumber}: ${body.result}`, updatedBy: req.user!.id },
          });
        }
      }
      return inspection;
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "inspections",
      action: "INSPECTION_CREATED",
      entityType: "Inspection",
      entityId: created.id,
      after: {
        inspectionNumber: created.inspectionNumber,
        requestNumber: request.requestNumber,
        inspectionType: created.inspectionType,
        result: created.result,
      },
      ...requestMeta(req),
    });

    reply.status(201);
    return created;
  });

  // ---------------- Update ----------------
  app.patch<{ Params: { id: string } }>("/:id", { preHandler: [app.requirePermission("inspections.update")] }, async (req) => {
    const body = parseBody(inspectionBase.partial(), req.body);
    const tenantId = req.user!.tenantId;
    const before = await app.prisma.inspection.findFirst({ where: { id: req.params.id, tenantId } });
    if (!before) throw new AppError(404, "NOT_FOUND", "Inspection not found");

    if (body.inspectorId !== undefined) {
      const inspector = await app.prisma.user.findFirst({ where: { id: body.inspectorId, tenantId, deletedAt: null, isActive: true } });
      if (!inspector) throw new AppError(400, "INVALID_REFERENCE", "Inspector is not an active user in this tenant");
    }
    if (body.requiredCategoryId !== undefined && body.requiredCategoryId) {
      const category = await app.prisma.serviceCategory.findFirst({ where: { id: body.requiredCategoryId, tenantId } });
      if (!category) throw new AppError(400, "INVALID_REFERENCE", "Required service category does not exist in this tenant");
    }
    if (body.requiredSkills?.length) {
      await assertCatalogRows(app, app.prisma.skill, tenantId, body.requiredSkills);
    }

    const updated = await app.prisma.$transaction(async (tx) => {
      const inspection = await tx.inspection.update({
        where: { id: before.id },
        data: {
          updatedBy: req.user!.id,
          ...(body.inspectionDate !== undefined ? { inspectionDate: body.inspectionDate } : {}),
          ...(body.inspectionType !== undefined ? { inspectionType: body.inspectionType } : {}),
          ...(body.problemDescription !== undefined ? { problemDescription: body.problemDescription || null } : {}),
          ...(body.observedConditions !== undefined ? { observedConditions: body.observedConditions || null } : {}),
          ...(body.suspectedCause !== undefined ? { suspectedCause: body.suspectedCause || null } : {}),
          ...(body.recommendedAction !== undefined ? { recommendedAction: body.recommendedAction || null } : {}),
          ...(body.requiredCategoryId !== undefined ? { requiredCategoryId: body.requiredCategoryId || null } : {}),
          ...(body.requiredDurationMinutes !== undefined ? { requiredDurationMinutes: body.requiredDurationMinutes ?? null } : {}),
          ...(body.requiredMaterials !== undefined ? { requiredMaterials: body.requiredMaterials || null } : {}),
          ...(body.customerRemarks !== undefined ? { customerRemarks: body.customerRemarks || null } : {}),
          ...(body.internalRemarks !== undefined ? { internalRemarks: body.internalRemarks || null } : {}),
          ...(body.result !== undefined ? { result: body.result ?? null } : {}),
          ...(body.inspectorId !== undefined ? { inspectorId: body.inspectorId } : {}),
        },
      });

      if (body.requiredSkills !== undefined) {
        await tx.inspectionSkill.deleteMany({ where: { inspectionId: inspection.id } });
        if (body.requiredSkills.length > 0) {
          await tx.inspectionSkill.createMany({ data: body.requiredSkills.map((skillId) => ({ inspectionId: inspection.id, skillId })) });
        }
      }

      // Result edits re-drive the request status while it still sits on
      // a review desk (same rule as creation).
      if (body.result !== undefined && body.result) {
        const request = await tx.serviceRequest.findUnique({ where: { id: inspection.serviceRequestId } });
        if (request) {
          const target = INSPECTION_RESULT_REQUEST_STATUS[body.result];
          const reviewDesk = ["NEW", "UNDER_REVIEW", "AWAITING_CUSTOMER_INFORMATION", "INSPECTION_REQUIRED"];
          if (target && reviewDesk.includes(request.status)) {
            await tx.serviceRequest.update({
              where: { id: request.id },
              data: { status: target, statusReason: `Inspection ${inspection.inspectionNumber}: ${body.result}`, updatedBy: req.user!.id },
            });
          }
        }
      }
      return tx.inspection.findUniqueOrThrow({
        where: { id: inspection.id },
        include: { skills: { include: { skill: true } } },
      });
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "inspections",
      action: "INSPECTION_UPDATED",
      entityType: "Inspection",
      entityId: updated.id,
      before: { result: before.result, recommendedAction: before.recommendedAction },
      after: { result: updated.result, recommendedAction: updated.recommendedAction },
      ...requestMeta(req),
    });

    return updated;
  });

  // ---------------- Approve result (supervisor sign-off) ----------------
  app.post<{ Params: { id: string } }>("/:id/approve", { preHandler: [app.requirePermission("inspections.approve")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const before = await app.prisma.inspection.findFirst({ where: { id: req.params.id, tenantId } });
    if (!before) throw new AppError(404, "NOT_FOUND", "Inspection not found");
    if (!before.result) throw new AppError(409, "RESULT_MISSING", "Record an inspection result before approving");

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "inspections",
      action: "INSPECTION_APPROVED",
      entityType: "Inspection",
      entityId: before.id,
      after: { inspectionNumber: before.inspectionNumber, result: before.result },
      ...requestMeta(req),
    });

    return { ok: true };
  });
}
