// ============================================================
// /api/inspection-fees - PART 04 Module C: Inspection Fees (§7)
//
// Layer 1 of the Gouna price model (ma'ayana). The fee is COMPANY
// REVENUE regardless of who collects it:
//  - POST /                     create the fee for an inspection
//                               (INF numbering; amount from pricing
//                               settings; one active fee per
//                               inspection enforced)
//  - POST /:id/collect          record collection (COMPANY or
//                               TECHNICIAN; a technician collector
//                               marks them as holding company cash -
//                               the clearing payload for the Accounting
//                               PART; NO journal entries here)
//  - POST /:id/waive            waive with a mandatory reason
//  - POST /:id/cancel           cancel (reason required)
//  - GET  /                     list + filters
//  - GET  /:id                  detail
//
// Deduction does NOT happen here: it is performed transactionally by
// the quotation module when the customer approves a quotation that
// includes the fee line (§7, decision D4) - one-time, no double
// deduction.
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { allocateDocumentNumber } from "../../services/numbering.js";
import { listQuerySchema, buildOrderBy, pageWindow, parseBody } from "../../services/list-query.js";
import type { Page } from "../../types.js";
import { assertInspectionFee, lockTenantKey, resolveFeeAmount } from "./shared.js";
import { recordEvent, processEvent } from "../accounting/engine.js";
import { auditSkippedEvent } from "../accounting/handlers.js";
import { getAccountingSettings } from "../../services/settings.js";

const feeCreateSchema = z.object({
  serviceRequestId: z.string().optional(),
  inspectionId: z.string().optional(),
  workOrderId: z.string().optional(),
  customerId: z.string().min(1),
  propertyId: z.string().min(1),
  categoryId: z.string().min(1),
  serviceId: z.string().optional(),
  currency: z.string().length(3).default("EGP"),
  notes: z.string().trim().max(2000).optional().default(""),
});

const collectSchema = z
  .object({
    collectedBy: z.enum(["COMPANY", "TECHNICIAN"]),
    technicianId: z.string().optional(),
    collectionReference: z.string().trim().max(200).optional().default(""),
    collectedAt: z.coerce.date().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.collectedBy === "TECHNICIAN" && !v.technicianId) {
      ctx.addIssue({ code: "custom", path: ["technicianId"], message: "technicianId is required when the fee is collected by a technician" });
    }
  });

export default async function inspectionFeeRoutes(app: FastifyInstance) {
  // ---------------- List ----------------
  app.get("/", { preHandler: [app.requirePermission("inspection_fees.view")] }, async (req): Promise<Page<unknown>> => {
    const q = listQuerySchema
      .extend({
        q: z.string().trim().max(120).optional(),
        status: z.enum(["PENDING", "COLLECTED", "DEDUCTED", "WAIVED", "CANCELLED"]).optional(),
        customerId: z.string().optional(),
        serviceRequestId: z.string().optional(),
        workOrderId: z.string().optional(),
        collectedBy: z.enum(["COMPANY", "TECHNICIAN"]).optional(),
        technicianId: z.string().optional(),
      })
      .parse(req.query);
    const tenantId = req.user!.tenantId;
    const where = {
      tenantId,
      ...(q.status ? { status: q.status } : {}),
      ...(q.customerId ? { customerId: q.customerId } : {}),
      ...(q.serviceRequestId ? { serviceRequestId: q.serviceRequestId } : {}),
      ...(q.workOrderId ? { workOrderId: q.workOrderId } : {}),
      ...(q.collectedBy ? { collectedBy: q.collectedBy } : {}),
      ...(q.technicianId ? { technicianId: q.technicianId } : {}),
      ...(q.q
        ? {
            OR: [
              { feeNumber: { contains: q.q, mode: "insensitive" as const } },
              { notes: { contains: q.q, mode: "insensitive" as const } },
              { customer: { OR: [{ firstName: { contains: q.q, mode: "insensitive" as const } }, { lastName: { contains: q.q, mode: "insensitive" as const } }, { companyName: { contains: q.q, mode: "insensitive" as const } }, { code: { contains: q.q, mode: "insensitive" as const } }] } },
            ],
          }
        : {}),
    };
    const [total, items] = await Promise.all([
      app.prisma.inspectionFee.count({ where }),
      app.prisma.inspectionFee.findMany({
        where,
        include: {
          customer: { select: { id: true, code: true, firstName: true, lastName: true, companyName: true } },
          property: { select: { id: true, code: true, name: true } },
          category: { select: { id: true, nameEn: true, nameAr: true } },
          service: { select: { id: true, nameEn: true } },
          serviceRequest: { select: { id: true, requestNumber: true } },
          inspection: { select: { id: true, inspectionNumber: true } },
          workOrder: { select: { id: true, workOrderNumber: true, workOrderType: true } },
          technician: { select: { id: true, code: true, fullName: true } },
        },
        orderBy: buildOrderBy(q, { feeNumber: "feeNumber", createdAt: "createdAt" }),
        ...pageWindow(q),
      }),
    ]);
    return { items, total, page: q.page, limit: q.limit };
  });

  // ---------------- Detail ----------------
  app.get<{ Params: { id: string } }>("/:id", { preHandler: [app.requirePermission("inspection_fees.view")] }, async (req) => {
    const fee = await app.prisma.inspectionFee.findFirst({
      where: { id: req.params.id, tenantId: req.user!.tenantId },
      include: {
        customer: true,
        property: { select: { id: true, code: true, name: true, compound: true, zone: true, unitNumber: true } },
        category: { select: { id: true, nameEn: true, nameAr: true } },
        service: { select: { id: true, code: true, nameEn: true } },
        serviceRequest: { select: { id: true, requestNumber: true, status: true } },
        inspection: { select: { id: true, inspectionNumber: true } },
        workOrder: { select: { id: true, workOrderNumber: true, workOrderType: true, status: true } },
        technician: { select: { id: true, code: true, fullName: true, mobile: true } },
      },
    });
    if (!fee) throw new AppError(404, "NOT_FOUND", "Inspection fee not found");
    // PART 05: accounting section (POSTED / PENDING_POLICY / FAILED /
    // SKIPPED_BY_RULE) for the fee detail panel
    const events = await app.prisma.accountingEvent.findMany({
      where: { tenantId: req.user!.tenantId, sourceType: "InspectionFee", sourceId: fee.id },
      orderBy: { createdAt: "asc" },
      include: { journalEntry: { select: { id: true, entryNumber: true, status: true, entryDate: true } } },
    });
    return { ...fee, accounting: events.map((e) => ({ id: e.id, eventType: e.eventType, status: e.status, journalEntry: e.journalEntry ? { id: e.journalEntry.id, entryNumber: e.journalEntry.entryNumber, status: e.journalEntry.status } : null, lastError: e.lastError })) };
  });

  // ---------------- Create ----------------
  app.post("/", { preHandler: [app.requirePermission("inspection_fees.record_collection")] }, async (req, reply) => {
    const body = parseBody(feeCreateSchema, req.body);
    const tenantId = req.user!.tenantId;

    // amount comes from settings ONLY (never invented): per-service
    // override -> per-category default -> global default (D3).
    // null = nothing configured -> explicit rejection (a configured 0
    // is a legitimate "free inspection" and is allowed).
    const { amount, currency: feeCurrency } = await resolveFeeAmount(app.prisma, tenantId, body.serviceId ?? null, body.categoryId);
    if (amount === null) {
      throw new AppError(
        409,
        "INSPECTION_FEE_NOT_CONFIGURED",
        "No inspection fee is configured for this category/service - set it in Settings > Pricing > Inspection fees first (prices are blanks the owner fills; the system never invents amounts)"
      );
    }

    const customer = await app.prisma.customer.findFirst({ where: { id: body.customerId, tenantId, status: "ACTIVE" } });
    if (!customer) throw new AppError(400, "INVALID_REFERENCE", "Customer does not exist or is not active in this tenant");
    const property = await app.prisma.property.findFirst({ where: { id: body.propertyId, tenantId } });
    if (!property || property.customerId !== body.customerId) {
      throw new AppError(400, "PROPERTY_CUSTOMER_MISMATCH", "The selected property does not belong to the selected customer");
    }
    const category = await app.prisma.serviceCategory.findFirst({ where: { id: body.categoryId, tenantId } });
    if (!category) throw new AppError(400, "INVALID_REFERENCE", "Service category does not exist in this tenant");
    if (body.serviceId) {
      const service = await app.prisma.service.findFirst({ where: { id: body.serviceId, tenantId } });
      if (!service || service.categoryId !== body.categoryId) {
        throw new AppError(400, "SERVICE_CATEGORY_MISMATCH", "Service does not belong to the selected category");
      }
    }

    let requestRef: { id: string; requestNumber: string } | null = null;
    if (body.serviceRequestId) {
      const request = await app.prisma.serviceRequest.findFirst({ where: { id: body.serviceRequestId, tenantId, deletedAt: null } });
      if (!request) throw new AppError(404, "NOT_FOUND", "Service request not found");
      requestRef = { id: request.id, requestNumber: request.requestNumber };
    }
    let inspectionRef: { id: string; inspectionNumber: string } | null = null;
    if (body.inspectionId) {
      const inspection = await app.prisma.inspection.findFirst({ where: { id: body.inspectionId, tenantId } });
      if (!inspection) throw new AppError(404, "NOT_FOUND", "Inspection not found");
      inspectionRef = { id: inspection.id, inspectionNumber: inspection.inspectionNumber };
    }
    let woRef: { id: string; workOrderNumber: string; workOrderType: string } | null = null;
    if (body.workOrderId) {
      const wo = await app.prisma.workOrder.findFirst({ where: { id: body.workOrderId, tenantId, deletedAt: null } });
      if (!wo) throw new AppError(404, "NOT_FOUND", "Work order not found");
      if (wo.workOrderType !== "INSPECTION") {
        throw new AppError(400, "NOT_INSPECTION_WO", "Inspection fees attach to work orders of type INSPECTION only (PART 04 §7)");
      }
      woRef = { id: wo.id, workOrderNumber: wo.workOrderNumber, workOrderType: wo.workOrderType };
    }

    const fee = await app.prisma.$transaction(async (tx) => {
      // one active fee per inspection AND per service request (advisory
      // lock + check; the DB partial unique index on inspectionId is
      // the second line of defense). A second fee for the same visit
      // would double-charge the customer.
      if (inspectionRef) {
        await lockTenantKey(tx, `fee-inspection:${tenantId}:${inspectionRef.id}`);
        const active = await tx.inspectionFee.findFirst({
          where: { tenantId, inspectionId: inspectionRef.id, status: { in: ["PENDING", "COLLECTED"] } },
        });
        if (active) {
          throw new AppError(409, "FEE_ALREADY_EXISTS", `An active fee (${active.feeNumber}) already exists for inspection ${inspectionRef.inspectionNumber}`);
        }
      }
      if (requestRef) {
        await lockTenantKey(tx, `fee-request:${tenantId}:${requestRef.id}`);
        const active = await tx.inspectionFee.findFirst({
          where: { tenantId, serviceRequestId: requestRef.id, status: { in: ["PENDING", "COLLECTED"] } },
        });
        if (active) {
          throw new AppError(409, "FEE_ALREADY_EXISTS", `An active fee (${active.feeNumber}) already exists for request ${requestRef.requestNumber}`);
        }
      }
      const feeNumber = await allocateDocumentNumber(app, tenantId, "INSPECTION_FEE");
      return tx.inspectionFee.create({
        data: {
          tenantId,
          feeNumber,
          serviceRequestId: body.serviceRequestId ?? null,
          inspectionId: body.inspectionId ?? null,
          workOrderId: body.workOrderId ?? null,
          customerId: body.customerId,
          propertyId: body.propertyId,
          categoryId: body.categoryId,
          serviceId: body.serviceId ?? null,
          amount,
          currency: body.currency || feeCurrency,
          status: "PENDING",
          notes: body.notes || null,
          createdBy: req.user!.id,
          updatedBy: req.user!.id,
        },
      });
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "inspection_fees",
      action: "FEE_CREATED",
      entityType: "InspectionFee",
      entityId: fee.id,
      after: {
        feeNumber: fee.feeNumber,
        amount: fee.amount.toString(),
        currency: fee.currency,
        serviceRequest: requestRef?.requestNumber ?? null,
        inspection: inspectionRef?.inspectionNumber ?? null,
        workOrder: woRef?.workOrderNumber ?? null,
      },
      ...requestMeta(req),
    });

    reply.status(201);
    return fee;
  });

  // ---------------- Record collection ----------------
  app.post<{ Params: { id: string } }>("/:id/collect", { preHandler: [app.requirePermission("inspection_fees.record_collection")] }, async (req) => {
    const body = parseBody(collectSchema, req.body);
    const tenantId = req.user!.tenantId;
    const before = await assertInspectionFee(app.prisma, tenantId, req.params.id);
    if (before.status !== "PENDING") {
      throw new AppError(409, "FEE_NOT_COLLECTABLE", `Only PENDING fees can be recorded as collected (current: ${before.status})`);
    }

    if (body.collectedBy === "TECHNICIAN") {
      // the technician must be an ACTIVE PART 02 technician of the
      // same tenant (§7) and is recorded as holding company cash
      const technician = await app.prisma.technician.findFirst({ where: { id: body.technicianId!, tenantId, status: "ACTIVE" } });
      if (!technician) throw new AppError(400, "INVALID_REFERENCE", "Technician does not exist or is not ACTIVE in this tenant");
    }

    const settings = await getAccountingSettings(app, tenantId);
    const eventType = body.collectedBy === "TECHNICIAN" ? "INSPECTION_FEE_TECHNICIAN_COLLECTION" : "INSPECTION_FEE_COMPANY_COLLECTION";
    const { fee, eventId } = await app.prisma.$transaction(async (tx) => {
      const fee = await tx.inspectionFee.update({
        where: { id: before.id },
        data: {
          status: "COLLECTED",
          collectedBy: body.collectedBy,
          technicianId: body.collectedBy === "TECHNICIAN" ? body.technicianId! : null,
          collectionReference: body.collectionReference || null,
          collectedAt: body.collectedAt ?? new Date(),
          updatedBy: req.user!.id,
        },
      });
      // PART 05 (Q3): the accounting event is recorded in the SAME
      // transaction as the business change (outbox pattern).
      const eventId = await recordEvent(tx, {
        tenantId,
        eventType,
        sourceType: "InspectionFee",
        sourceId: fee.id,
        sourceNumber: fee.feeNumber,
        payload: { userId: req.user!.id },
        initialStatus: settings.autoPost.inspectionFees ? "PENDING" : "PENDING",
      });
      return { fee, eventId };
    });
    // processed immediately after commit when auto-post is enabled
    // (Settings > Accounting; disabled -> visible PENDING queue, retryable)
    if (settings.autoPost.inspectionFees) {
      await processEvent(app, tenantId, eventId);
    }

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "inspection_fees",
      action: "FEE_COLLECTED",
      entityType: "InspectionFee",
      entityId: fee.id,
      before: { status: before.status },
      after: {
        status: fee.status,
        collectedBy: fee.collectedBy,
        technicianId: fee.technicianId,
        collectedAt: fee.collectedAt,
        // clearing payload note for the Accounting PART (no journal here)
        clearingNote: fee.collectedBy === "TECHNICIAN" ? "Technician holds company cash - clear via the dedicated clearing account (Accounting PART)" : null,
      },
      ...requestMeta(req),
    });

    return fee;
  });

  // ---------------- Waive ----------------
  app.post<{ Params: { id: string } }>("/:id/waive", { preHandler: [app.requirePermission("inspection_fees.waive")] }, async (req) => {
    const body = parseBody(z.object({ reason: z.string().trim().min(1).max(2000) }), req.body);
    const tenantId = req.user!.tenantId;
    const before = await assertInspectionFee(app.prisma, tenantId, req.params.id);
    if (before.status !== "PENDING" && before.status !== "COLLECTED") {
      throw new AppError(409, "FEE_NOT_WAIVABLE", `Only PENDING or COLLECTED fees can be waived (current: ${before.status})`);
    }

    const wasCollected = before.status === "COLLECTED";
    const { fee, eventId } = await app.prisma.$transaction(async (tx) => {
      const fee = await tx.inspectionFee.update({
        where: { id: before.id },
        data: { status: "WAIVED", waivedReason: body.reason, waivedBy: req.user!.id, updatedBy: req.user!.id },
      });
      let eventId: string;
      if (wasCollected) {
        // Q3: waived = no revenue. The collection posting is undone by a
        // mirrored REVERSAL entry (posted entries are never edited).
        eventId = await recordEvent(tx, {
          tenantId,
          eventType: "INSPECTION_FEE_WAIVER_REVERSAL",
          sourceType: "InspectionFee",
          sourceId: fee.id,
          sourceNumber: fee.feeNumber,
          payload: { userId: req.user!.id, reason: body.reason },
        });
      } else {
        // waived before any posting: no posting, event SKIPPED_BY_RULE
        eventId = await recordEvent(tx, {
          tenantId,
          eventType: "INSPECTION_FEE_WAIVED",
          sourceType: "InspectionFee",
          sourceId: fee.id,
          sourceNumber: fee.feeNumber,
          payload: { userId: req.user!.id, reason: body.reason },
          initialStatus: "SKIPPED_BY_RULE",
        });
        await auditSkippedEvent(tx, tenantId, req.user!.id, "INSPECTION_FEE_WAIVED", fee.id, `Fee waived before collection: ${body.reason}`);
      }
      return { fee, eventId };
    });
    if (wasCollected) {
      await processEvent(app, tenantId, eventId);
    }

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "inspection_fees",
      action: "FEE_WAIVED",
      entityType: "InspectionFee",
      entityId: fee.id,
      before: { status: before.status },
      after: { status: fee.status, reason: body.reason },
      ...requestMeta(req),
    });

    return fee;
  });

  // ---------------- Cancel ----------------
  app.post<{ Params: { id: string } }>("/:id/cancel", { preHandler: [app.requirePermission("inspection_fees.waive")] }, async (req) => {
    const body = parseBody(z.object({ reason: z.string().trim().min(1).max(2000) }), req.body);
    const tenantId = req.user!.tenantId;
    const before = await assertInspectionFee(app.prisma, tenantId, req.params.id);
    if (before.status === "DEDUCTED") {
      throw new AppError(409, "FEE_DEDUCTED", "A deducted fee cannot be cancelled - it is part of an approved quotation");
    }

    const wasCollected = before.status === "COLLECTED";
    const { fee, eventId } = await app.prisma.$transaction(async (tx) => {
      const fee = await tx.inspectionFee.update({
        where: { id: before.id },
        data: { status: "CANCELLED", notes: body.reason, updatedBy: req.user!.id },
      });
      let eventId: string | null = null;
      if (wasCollected) {
        // collection undone -> mirrored reversal (ACCOUNTING_RULES.md §2)
        eventId = await recordEvent(tx, {
          tenantId,
          eventType: "INSPECTION_FEE_CANCEL_REVERSAL",
          sourceType: "InspectionFee",
          sourceId: fee.id,
          sourceNumber: fee.feeNumber,
          payload: { userId: req.user!.id, reason: body.reason },
        });
      }
      return { fee, eventId };
    });
    if (wasCollected && eventId) {
      await processEvent(app, tenantId, eventId);
    }

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "inspection_fees",
      action: "FEE_CANCELLED",
      entityType: "InspectionFee",
      entityId: fee.id,
      before: { status: before.status },
      after: { status: fee.status, reason: body.reason },
      ...requestMeta(req),
    });

    return fee;
  });
}
