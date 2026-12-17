// ============================================================
// /api/dashboard/commercial - PART 04 Module G: Commercial Reports
// (§11) - lightweight; full BI is a later PART.
//
//  - Quotation funnel (counts + values by status)
//  - Approval rate, average quotation value, time-to-approval
//  - Inspection fees: collected vs waived vs deducted, by collector
//    (company vs technician - prepared for the Accounting clearing)
//  - Price-range usage: technician final prices differing from the
//    published base price + out-of-range overrides
//  - Top services by quotation value; price-list coverage (% priced)
//  - Unapproved executed jobs (audited emergency exception, §9)
//
// NO revenue recognition, no accounting, no invoicing. Every number
// comes from the database; empty states are explicit.
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { parseBody } from "../../services/list-query.js";
import { getPricingSettings } from "../../services/settings.js";

export default async function commercialReportsRoutes(app: FastifyInstance) {
  app.get("/", { preHandler: [app.requirePermission("commercial_dashboard.view")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const now = new Date();

    // ---- quotation funnel: counts + values per status ----
    const funnelRows = await app.prisma.quotation.groupBy({
      by: ["status"],
      where: { tenantId, deletedAt: null },
      _count: { id: true },
      _sum: { grandTotal: true },
    });
    const funnel = Object.fromEntries(
      funnelRows.map((r) => [r.status, { count: r._count.id, value: r._sum.grandTotal?.toString() ?? "0" }])
    );

    // ---- approval rate / average value / time-to-approval ----
    const [decidedCount, approvedCount, valueAgg, sentRows] = await Promise.all([
      app.prisma.quotation.count({ where: { tenantId, customerDecisionAt: { not: null } } }),
      app.prisma.quotation.count({ where: { tenantId, status: "CUSTOMER_APPROVED" } }),
      app.prisma.quotation.aggregate({
        where: { tenantId, deletedAt: null, status: { notIn: ["DRAFT", "PENDING_INTERNAL_APPROVAL", "CANCELLED"] } },
        _avg: { grandTotal: true },
      }),
      app.prisma.quotation.findMany({
        where: { tenantId, customerDecisionAt: { not: null }, sentAt: { not: null } },
        select: { sentAt: true, customerDecisionAt: true },
      }),
    ]);
    const timeToApprovalMs = sentRows
      .map((r) => r.customerDecisionAt!.getTime() - r.sentAt!.getTime())
      .filter((ms) => ms >= 0);
    const avgTimeToApprovalHours =
      timeToApprovalMs.length > 0 ? timeToApprovalMs.reduce((a, b) => a + b, 0) / timeToApprovalMs.length / 3_600_000 : null;

    // ---- inspection fees: by status and by collector ----
    const feeStatusRows = await app.prisma.inspectionFee.groupBy({
      by: ["status"],
      where: { tenantId },
      _count: { id: true },
      _sum: { amount: true },
    });
    const fees = Object.fromEntries(
      feeStatusRows.map((r) => [r.status, { count: r._count.id, amount: r._sum.amount?.toString() ?? "0" }])
    );
    const feeCollectorRows = await app.prisma.inspectionFee.groupBy({
      by: ["collectedBy"],
      where: { tenantId, status: { in: ["COLLECTED", "DEDUCTED"] } },
      _count: { id: true },
      _sum: { amount: true },
    });
    const feesByCollector = Object.fromEntries(
      feeCollectorRows.map((r) => [
        r.collectedBy ?? "UNCOLLECTED",
        { count: r._count.id, amount: r._sum.amount?.toString() ?? "0" },
      ])
    );

    // ---- price-range usage + overrides ----
    const serviceLines = await app.prisma.quotationLine.findMany({
      where: { tenantId, lineType: "SERVICE", quotation: { status: { notIn: ["DRAFT", "PENDING_INTERNAL_APPROVAL", "CANCELLED", "SUPERSEDED"] } } },
      select: { priceSnapshot: true, unitPrice: true },
    });
    let finalPriceDiffering = 0;
    let overrides = 0;
    for (const line of serviceLines) {
      const snap = (line.priceSnapshot ?? {}) as Record<string, unknown>;
      if (snap.priceOverride === true) overrides += 1;
      const base = typeof snap.basePrice === "string" ? snap.basePrice : null;
      const finalPrice = typeof snap.technicianFinalPrice === "string" ? snap.technicianFinalPrice : null;
      if (finalPrice !== null && base !== null && new Prisma.Decimal(finalPrice).minus(base).abs().greaterThan(0)) finalPriceDiffering += 1;
      if (finalPrice === null && base !== null) finalPriceDiffering += 1; // price resolved without technician entry
    }

    // ---- top services by quotation value (approved/converted) ----
    const topServiceRows = await app.prisma.quotationLine.groupBy({
      by: ["serviceId"],
      where: {
        tenantId,
        lineType: "SERVICE",
        quotation: { status: { in: ["CUSTOMER_APPROVED", "CONVERTED_TO_WORK_ORDER"] } },
      },
      _sum: { lineTotal: true },
      _count: { id: true },
      orderBy: { _sum: { lineTotal: "desc" } },
      take: 10,
    });
    const serviceIds = topServiceRows.map((r) => r.serviceId).filter((id): id is string => id !== null);
    const serviceRows = await app.prisma.service.findMany({
      where: { id: { in: serviceIds } },
      select: { id: true, code: true, nameEn: true, nameAr: true },
    });
    const serviceMap = new Map(serviceRows.map((s) => [s.id, s]));
    const topServices = topServiceRows.map((r) => ({
      service: serviceMap.get(r.serviceId ?? "") ?? null,
      quotationLineCount: r._count.id,
      totalValue: r._sum.lineTotal?.toString() ?? "0",
    }));

    // ---- price-list coverage: % of ACTIVE services with a live price ----
    const [activeServices, pricedServices] = await Promise.all([
      app.prisma.service.count({ where: { tenantId, status: "ACTIVE" } }),
      app.prisma.service.count({
        where: {
          tenantId,
          status: "ACTIVE",
          prices: { some: { status: "ACTIVE", effectiveFrom: { lte: now }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] } },
        },
      }),
    ]);

    // ---- unapproved executed jobs (audited emergency exception §9) ----
    const unapprovedExecuted = await app.prisma.workOrder.findMany({
      where: { tenantId, deletedAt: null, executedWithoutApproval: true },
      select: {
        id: true, workOrderNumber: true, status: true, priority: true,
        executedWithoutApprovalReason: true, actualStartDate: true,
        customer: { select: { firstName: true, lastName: true, companyName: true } },
        quotationId: true,
      },
      orderBy: { actualStartDate: "desc" },
      take: 50,
    });

    // ---- supplemental quotations pending decision (§9) ----
    const pendingSupplementals = await app.prisma.quotation.findMany({
      where: { tenantId, addendumOfWorkOrderId: { not: null }, customerDecisionAt: null, status: { in: ["DRAFT", "PENDING_INTERNAL_APPROVAL", "READY_TO_SEND", "SENT"] } },
      select: { id: true, quotationNumber: true, revision: true, status: true, addendumOfWorkOrder: { select: { id: true, workOrderNumber: true } } },
      take: 50,
    });

    const settings = await getPricingSettings(app, tenantId);

    return {
      funnel,
      approval: {
        decidedCount,
        approvedCount,
        approvalRate: decidedCount > 0 ? approvedCount / decidedCount : null,
        averageQuotationValue: valueAgg._avg.grandTotal ? valueAgg._avg.grandTotal.toString() : null,
        averageTimeToApprovalHours: avgTimeToApprovalHours,
      },
      inspectionFees: {
        byStatus: fees,
        byCollector: feesByCollector,
        // clearing payload for the Accounting PART (no journals here)
        clearingNote:
          "Fees collected by technicians are company cash held by the technician - the Accounting PART clears them through the dedicated clearing account",
        deductible: settings.inspectionFees.deductible,
      },
      priceRangeUsage: { finalPriceDiffering, overrides },
      topServices,
      priceListCoverage: {
        activeServices,
        pricedServices,
        coveragePercent: activeServices > 0 ? (pricedServices / activeServices) * 100 : null,
      },
      unapprovedExecutedJobs: unapprovedExecuted.map((wo) => ({
        ...wo,
        hasQuotation: wo.quotationId !== null,
        quotationId: undefined,
      })),
      pendingSupplementalQuotations: pendingSupplementals,
    };
  });

  // Variance report (§9): quoted vs reported parts for a work order.
  // Completion-report parts are free text in PART 03; PART 04 links
  // them (optionally) to quotation lines for comparison. No stock, no
  // accounting.
  app.get<{ Params: { workOrderId: string } }>("/variance/:workOrderId", { preHandler: [app.requirePermission("commercial_dashboard.view")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const wo = await app.prisma.workOrder.findFirst({
      where: { id: req.params.workOrderId, tenantId, deletedAt: null },
      include: { completion: true },
    });
    if (!wo) throw new AppError(404, "NOT_FOUND", "Work order not found");
    const quotations = await app.prisma.quotation.findMany({
      where: { tenantId, OR: [{ workOrderId: wo.id }, { addendumOfWorkOrderId: wo.id }] },
      include: { lines: { where: { lineType: "PART" }, orderBy: { sortOrder: "asc" } } },
    });
    const quotedParts = quotations.flatMap((q) =>
      q.lines.map((l) => ({
        quotationNumber: q.quotationNumber,
        revision: q.revision,
        description: l.description,
        quantity: l.quantity.toString(),
        unitPrice: l.unitPrice.toString(),
        lineTotal: l.lineTotal.toString(),
      }))
    );
    return {
      workOrder: { id: wo.id, workOrderNumber: wo.workOrderNumber },
      quotedParts,
      reportedPartsText: wo.completion?.partsReplaced ?? null,
      note: "Quoted parts come from the quotation PART lines; the PART 03 completion report keeps free-text parts. Reconciliation is manual in PART 04 (no stock movements).",
    };
  });

  // view-only access is audited for the sensitive "unapproved executed
  // jobs" list when the caller filters it explicitly
  app.post("/unapproved-executed", { preHandler: [app.requirePermission("commercial_dashboard.view")] }, async (req) => {
    const body = parseBody(z.object({ acknowledge: z.boolean().default(false) }), req.body);
    if (body.acknowledge) {
      await writeAudit(app, {
        tenantId: req.user!.tenantId,
        userId: req.user!.id,
        module: "commercial_dashboard",
        action: "UNAPPROVED_EXECUTIONS_REVIEWED",
        entityType: "CommercialDashboard",
        ...requestMeta(req),
      });
    }
    return { ok: true };
  });
}
