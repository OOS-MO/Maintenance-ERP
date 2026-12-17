// ============================================================
// /api/quotations - PART 04 Module D: Quotations (§8)
//
// A quotation is the ONLY source of a billable price.
//  - Server-side status machine (QUOTATION_TRANSITIONS)
//  - Totals computed server-side with Decimal - client totals are
//    never read (tampering is structurally impossible)
//  - Immutable after SENT: changes create revision n+1 (supersedesId
//    chain, old row -> SUPERSEDED); revision increment is
//    concurrency-safe (advisory lock + unique (tenant, number, rev))
//  - Lazy expiry on read and on every transition
//  - Internal approval threshold + four-eyes rule (settings)
//  - Human-recorded customer decisions (channel + evidence) - NEVER
//    automatic; WhatsApp/Facebook are out of scope (Omnichannel PART)
//  - Conversion creates/links the work order and populates
//    approvalReference from the real approved quotation
//  - Inspection-fee deduction is one-time and transactional (D4)
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { allocateDocumentNumber } from "../../services/numbering.js";
import { listQuerySchema, buildOrderBy, pageWindow, parseBody } from "../../services/list-query.js";
import { getCurrencySettings, getPricingSettings } from "../../services/settings.js";
import type { Page } from "../../types.js";
import { recordEvent } from "../accounting/engine.js";
import { auditSkippedEvent } from "../accounting/handlers.js";
import { computeQuotationTotals, D, dec, discountPercentOf, jsonSafe, money, roundMoney, type TotalsLine } from "./money.js";
import {
  assertQuotation,
  feeDeductLockKey,
  findQuotationTransition,
  isExpiredQuotation,
  lockTenantKey,
  quotationConvertLockKey,
  quotationLockKey,
  resolveServicePrice,
  QUOTATION_EDITABLE_STATUSES,
  type QuotationStatus,
} from "./shared.js";

const PRIORITIES = ["LOW", "NORMAL", "HIGH", "URGENT", "EMERGENCY"] as const;
const LINE_TYPES = ["SERVICE", "LABOR", "PART", "INSPECTION_FEE", "SURCHARGE", "DISCOUNT", "OTHER"] as const;
const CHANNELS = ["PHONE", "WHATSAPP", "EMAIL", "SMS", "IN_PERSON", "OTHER"] as const;
const QUOTATION_STATUSES = [
  "DRAFT",
  "PENDING_INTERNAL_APPROVAL",
  "READY_TO_SEND",
  "SENT",
  "CUSTOMER_APPROVED",
  "CUSTOMER_REJECTED",
  "EXPIRED",
  "CANCELLED",
  "SUPERSEDED",
  "CONVERTED_TO_WORK_ORDER",
] as const;

const lineSchema = z
  .object({
    lineType: z.enum(LINE_TYPES),
    serviceId: z.string().optional(),
    inventoryItemId: z.string().optional(),
    inspectionFeeId: z.string().optional(),
    description: z.string().trim().min(1).max(500),
    quantity: z.string().regex(/^\d+(\.\d{1,3})?$/, "Quantity must be a non-negative decimal string").default("1"),
    unitPrice: z.string().regex(/^-?\d+(\.\d{1,2})?$/, "Amount must be a decimal string").default("0"),
    taxRate: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(),
    supplierId: z.string().optional(),
    supplierInvoiceFileId: z.string().optional(),
    internalCost: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(),
    /** RANGE services: the technician's communicated final price */
    technicianFinalPrice: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(),
    /** out-of-range override (validated server-side) */
    priceOverride: z.boolean().optional(),
    overrideReason: z.string().trim().max(2000).optional(),
    sortOrder: z.number().int().min(0).max(999).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.lineType === "SERVICE" && !v.serviceId) {
      ctx.addIssue({ code: "custom", path: ["serviceId"], message: "SERVICE lines reference a catalog service" });
    }
    if (v.lineType === "INSPECTION_FEE" && !v.inspectionFeeId) {
      ctx.addIssue({ code: "custom", path: ["inspectionFeeId"], message: "INSPECTION_FEE lines reference an inspection fee" });
    }
    if (v.lineType === "PART" && v.supplierId === undefined && v.supplierInvoiceFileId === undefined) {
      // allowed: free-text part lines; supplier + invoice are optional
    }
    if (v.priceOverride && !v.overrideReason?.trim()) {
      ctx.addIssue({ code: "custom", path: ["overrideReason"], message: "Price overrides require a reason" });
    }
  });

const quotationBaseSchema = z
  .object({
    serviceRequestId: z.string().optional(),
    inspectionFeeId: z.string().optional(),
    customerId: z.string().min(1),
    propertyId: z.string().min(1),
    unit: z.string().trim().max(80).optional().default(""),
    categoryId: z.string().min(1),
    serviceId: z.string().optional(),
    /** link an EXISTING work order (e.g. created via the emergency exception) */
    workOrderId: z.string().optional(),
    /** supplemental quotation for additional work discovered on site (§9) */
    addendumOfWorkOrderId: z.string().optional(),
    priority: z.enum(PRIORITIES).default("NORMAL"),
    scheduledFor: z.union([z.coerce.date(), z.literal("")]).optional(),
    currency: z.string().length(3).default("EGP"),
    exchangeRate: z.string().regex(/^\d+(\.\d{1,8})?$/).optional(),
    validUntil: z.union([z.coerce.date(), z.literal("")]).optional(),
    notesInternal: z.string().trim().max(4000).optional().default(""),
    notesCustomer: z.string().trim().max(4000).optional().default(""),
    terms: z.string().trim().max(4000).optional().default(""),
    warrantyDays: z.number().int().min(0).max(3650).optional(),
    lines: z.array(lineSchema).min(1).max(100),
  })
  .superRefine((v, ctx) => {
    if (v.workOrderId && v.addendumOfWorkOrderId) {
      ctx.addIssue({ code: "custom", path: ["workOrderId"], message: "A quotation is either the main quotation of a work order or an addendum - not both" });
    }
  });

/** PATCH payload: every header field optional, lines optional
 * (ZodEffects has no .partial(), hence this explicit schema). */
const quotationUpdateSchema = z.object({
  serviceRequestId: z.string().optional(),
  inspectionFeeId: z.string().optional(),
  customerId: z.string().optional(),
  propertyId: z.string().optional(),
  unit: z.string().trim().max(80).optional(),
  categoryId: z.string().optional(),
  serviceId: z.string().optional(),
  workOrderId: z.string().optional(),
  addendumOfWorkOrderId: z.string().optional(),
  priority: z.enum(PRIORITIES).optional(),
  scheduledFor: z.union([z.coerce.date(), z.literal("")]).optional(),
  currency: z.string().length(3).optional(),
  exchangeRate: z.string().regex(/^\d+(\.\d{1,8})?$/).optional(),
  validUntil: z.union([z.coerce.date(), z.literal("")]).optional(),
  notesInternal: z.string().trim().max(4000).optional(),
  notesCustomer: z.string().trim().max(4000).optional(),
  terms: z.string().trim().max(4000).optional(),
  warrantyDays: z.number().int().min(0).max(3650).optional(),
  lines: z.array(lineSchema).min(1).max(100).optional(),
});

const QUOTATION_LIST_QUERY = listQuerySchema.extend({
  q: z.string().trim().max(120).optional(),
  status: z.enum(QUOTATION_STATUSES).optional(),
  priority: z.enum(PRIORITIES).optional(),
  customerId: z.string().optional(),
  serviceRequestId: z.string().optional(),
  workOrderId: z.string().optional(),
  categoryId: z.string().optional(),
  minAmount: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(),
  maxAmount: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(),
  dateFrom: z.coerce.date().optional(),
  dateTo: z.coerce.date().optional(),
});

const QUOTATION_INCLUDE = {
  customer: { select: { id: true, code: true, firstName: true, lastName: true, companyName: true, nameEn: true, customerType: true, primaryPhone: true, whatsapp: true, email: true } },
  property: { select: { id: true, code: true, name: true, compound: true, zone: true, unitNumber: true, address: true } },
  category: { select: { id: true, code: true, nameEn: true, nameAr: true } },
  service: { select: { id: true, code: true, nameEn: true, nameAr: true } },
  serviceRequest: { select: { id: true, requestNumber: true, status: true } },
  inspectionFee: { select: { id: true, feeNumber: true, amount: true, currency: true, status: true } },
  workOrder: { select: { id: true, workOrderNumber: true, status: true } },
  addendumOfWorkOrder: { select: { id: true, workOrderNumber: true, status: true } },
  supersedes: { select: { id: true, revision: true, status: true } },
  decisionRecordedByUser: { select: { id: true, fullName: true } },
  internalApprovedByUser: { select: { id: true, fullName: true } },
  lines: { orderBy: { sortOrder: "asc" as const } },
  events: { orderBy: { createdAt: "desc" as const }, include: { user: { select: { id: true, fullName: true } } } },
};

interface PreparedLine {
  lineType: string;
  serviceId: string | null;
  inventoryItemId: string | null;
  inspectionFeeId: string | null;
  description: string;
  quantity: InstanceType<typeof D>;
  unitPrice: InstanceType<typeof D>;
  lineTotal: InstanceType<typeof D>;
  priceSnapshot: unknown;
  supplierId: string | null;
  supplierInvoiceFileId: string | null;
  internalCost: InstanceType<typeof D> | null;
  taxRate: InstanceType<typeof D> | null;
  sortOrder: number;
  /** flags feeding the internal-approval decision */
  hasPriceOverride: boolean;
  discountLine: boolean;
}

/** The automatic inspection-fee deduction (D4) is a price composition,
 * NOT a commercial discount: it must never trigger the discount-limit /
 * override-permission logic (§8 applies to real discounts only). */
function isAutoFeeDeduction(line: { lineType: string; priceSnapshot: unknown }): boolean {
  if (line.lineType !== "DISCOUNT") return false;
  const snap = line.priceSnapshot as Record<string, unknown> | null;
  return Boolean(snap && (snap as Record<string, unknown>).type === "INSPECTION_FEE_DEDUCTION");
}

export default async function quotationRoutes(app: FastifyInstance) {
  const pricing = async (tenantId: string) => getPricingSettings(app, tenantId);

  /** Build + validate all lines from the payload (server-side prices,
   * snapshots, discounts, inspection-fee links). Runs inside the
   * caller's transaction context (prisma = tx). */
  async function prepareLines(
    tx: Prisma.TransactionClient,
    tenantId: string,
    permissions: Set<string>,
    quotation: { priority: string; scheduledFor: Date | null; currency: string; categoryId: string; inspectionFeeId?: string | null; customerId: string; propertyId: string },
    payloadLines: z.infer<typeof lineSchema>[]
  ): Promise<{ lines: PreparedLine[]; hasPriceOverride: boolean }> {
    const settings = await pricing(tenantId);
    const prepared: PreparedLine[] = [];
    let hasPriceOverride = false;
    let autoSort = 0;

    for (const raw of payloadLines) {
      const sortOrder = raw.sortOrder ?? autoSort++;
      const qty = dec(raw.quantity);

      if (raw.lineType === "SERVICE") {
        // resolve a FRESH snapshot from the live price list (§5):
        // quotations never read live prices after creation, so the
        // snapshot must be taken at write time.
        const wantsOverride = raw.priceOverride === true;
        if (wantsOverride) {
          if (!permissions.has("quotations.price.override")) {
            throw new AppError(403, "FORBIDDEN", "Missing permission: quotations.price.override");
          }
          if (!raw.overrideReason?.trim()) {
            throw new AppError(400, "REASON_REQUIRED", "Out-of-range prices require a reason");
          }
          hasPriceOverride = true;
        }
        const resolved = await resolveServicePrice(tx, tenantId, raw.serviceId!, {
          priority: quotation.priority,
          scheduledFor: quotation.scheduledFor,
          technicianFinalPrice: raw.technicianFinalPrice ?? null,
          priceOverride: wantsOverride,
          overrideReason: raw.overrideReason ?? null,
        });
        // the unit price always comes from the resolution (client
        // tampering with unitPrice is structurally ignored)
        const unitPrice = resolved.unitPrice;
        prepared.push({
          lineType: "SERVICE",
          serviceId: raw.serviceId!,
          inventoryItemId: null,
          inspectionFeeId: null,
          description: raw.description,
          quantity: qty,
          unitPrice,
          lineTotal: roundMoney(unitPrice.times(qty), settings.quotations.rounding),
          priceSnapshot: resolved.snapshot,
          supplierId: null,
          supplierInvoiceFileId: null,
          internalCost: raw.internalCost ? dec(raw.internalCost) : null,
          taxRate: raw.taxRate ? dec(raw.taxRate) : null,
          sortOrder,
          hasPriceOverride: wantsOverride,
          discountLine: false,
        });
        continue;
      }

      if (raw.lineType === "INSPECTION_FEE") {
        const fee = await tx.inspectionFee.findFirst({ where: { id: raw.inspectionFeeId!, tenantId } });
        if (!fee) throw new AppError(400, "INVALID_REFERENCE", "Inspection fee not found in this tenant");
        if (!["PENDING", "COLLECTED"].includes(fee.status)) {
          throw new AppError(409, "FEE_NOT_INCLUDABLE", `Fee ${fee.feeNumber} is ${fee.status} - only PENDING or COLLECTED fees can be included in a quotation`);
        }
        if (fee.customerId !== quotation.customerId) {
          throw new AppError(400, "FEE_CUSTOMER_MISMATCH", "The inspection fee belongs to a different customer");
        }
        const unitPrice = dec(fee.amount.toString());
        prepared.push({
          lineType: "INSPECTION_FEE",
          serviceId: null,
          inventoryItemId: null,
          inspectionFeeId: fee.id,
          description: raw.description,
          quantity: new D(1),
          unitPrice,
          lineTotal: money(unitPrice),
          priceSnapshot: { feeNumber: fee.feeNumber, amount: fee.amount.toString(), currency: fee.currency, statusAtInclusion: fee.status },
          supplierId: null,
          supplierInvoiceFileId: null,
          internalCost: null,
          taxRate: raw.taxRate ? dec(raw.taxRate) : null,
          sortOrder,
          hasPriceOverride: false,
          discountLine: false,
        });
        // D4: a deductible fee is subtracted from the repair value via
        // an automatic DISCOUNT line of the same amount. Its sortOrder
        // sits between the fee line and the next line (raw + 0.5 is
        // doubled to a unique integer at persistence time).
        if (settings.inspectionFees.deductible) {
          prepared.push({
            lineType: "DISCOUNT",
            serviceId: null,
            inventoryItemId: null,
            inspectionFeeId: null,
            description: `Inspection fee deduction (${fee.feeNumber})`,
            quantity: new D(1),
            unitPrice: money(unitPrice.neg()),
            lineTotal: money(unitPrice.neg()),
            priceSnapshot: { type: "INSPECTION_FEE_DEDUCTION", feeNumber: fee.feeNumber, amount: fee.amount.toString() },
            supplierId: null,
            supplierInvoiceFileId: null,
            internalCost: null,
            taxRate: null,
            sortOrder: sortOrder + 0.5,
            hasPriceOverride: false,
            discountLine: true,
          });
        }
        continue;
      }

      if (raw.lineType === "DISCOUNT") {
        if (!permissions.has("quotations.discount.apply")) {
          throw new AppError(403, "FORBIDDEN", "Missing permission: quotations.discount.apply");
        }
        const unitPrice = dec(raw.unitPrice);
        if (unitPrice.isPositive()) {
          throw new AppError(400, "DISCOUNT_MUST_BE_NEGATIVE", "Discount lines carry a negative amount");
        }
        prepared.push({
          lineType: "DISCOUNT",
          serviceId: null,
          inventoryItemId: null,
          inspectionFeeId: null,
          description: raw.description,
          quantity: qty,
          unitPrice,
          lineTotal: roundMoney(unitPrice.times(qty), settings.quotations.rounding),
          priceSnapshot: null,
          supplierId: null,
          supplierInvoiceFileId: null,
          internalCost: null,
          taxRate: null,
          sortOrder,
          hasPriceOverride: false,
          discountLine: true,
        });
        continue;
      }

      // PART / LABOR / SURCHARGE / OTHER lines: free amounts, but the
      // same reference validation. (Layer 3: part lines may reference a
      // supplier + invoice photo/PDF; free-text part lines are allowed.)
      if (raw.supplierId) {
        const supplier = await tx.supplier.findFirst({ where: { id: raw.supplierId, tenantId } });
        if (!supplier) throw new AppError(400, "INVALID_REFERENCE", "Supplier does not exist in this tenant");
      }
      if (raw.supplierInvoiceFileId) {
        const file = await tx.storedFile.findFirst({ where: { id: raw.supplierInvoiceFileId, tenantId } });
        if (!file) throw new AppError(400, "INVALID_REFERENCE", "Supplier invoice file not found in this tenant");
      }
      if (raw.inventoryItemId) {
        const item = await tx.inventoryItem.findFirst({ where: { id: raw.inventoryItemId, tenantId } });
        if (!item) throw new AppError(400, "INVALID_REFERENCE", "Inventory item does not exist in this tenant");
      }
      const unitPrice = dec(raw.unitPrice);
      if (unitPrice.isNegative()) {
        throw new AppError(400, "NEGATIVE_LINE", `${raw.lineType} lines cannot be negative - use a DISCOUNT line`);
      }
      prepared.push({
        lineType: raw.lineType,
        serviceId: raw.serviceId ?? null,
        inventoryItemId: raw.inventoryItemId ?? null,
        inspectionFeeId: null,
        description: raw.description,
        quantity: qty,
        unitPrice,
        lineTotal: roundMoney(unitPrice.times(qty), settings.quotations.rounding),
        priceSnapshot: null,
        supplierId: raw.supplierId ?? null,
        supplierInvoiceFileId: raw.supplierInvoiceFileId ?? null,
        internalCost: raw.internalCost ? dec(raw.internalCost) : null,
        taxRate: raw.taxRate ? dec(raw.taxRate) : null,
        sortOrder,
        hasPriceOverride: false,
        discountLine: false,
      });
    }

    // exactly one fee line may be present, and it must match the header
    const feeLines = prepared.filter((l) => l.lineType === "INSPECTION_FEE");
    if (feeLines.length > 1) throw new AppError(400, "MULTIPLE_FEE_LINES", "A quotation may include at most one inspection-fee line");
    if (quotation.inspectionFeeId && feeLines.length === 1 && feeLines[0].inspectionFeeId !== quotation.inspectionFeeId) {
      throw new AppError(400, "FEE_MISMATCH", "The header inspectionFeeId must match the fee line");
    }

    return { lines: prepared, hasPriceOverride };
  }

  /** Recompute + persist totals, the internal-approval flag and the
   * base-currency equivalent. Runs in the transaction. */
  async function recomputeTotals(
    tx: Prisma.TransactionClient,
    tenantId: string,
    quotationId: string,
    options: { hasPriceOverride: boolean; discountAboveLimit: boolean }
  ) {
    const settings = await pricing(tenantId);
    const currencies = await getCurrencySettings(app, tenantId);
    const taxRows = await app.prisma.setting.findMany({ where: { tenantId, module: "tax" } });
    const defaultVatRate = taxRows.find((r) => r.key === "defaultVatRate") ? Number((taxRows.find((r) => r.key === "defaultVatRate")!.value as number)) : 0;

    const lines = await tx.quotationLine.findMany({ where: { quotationId }, orderBy: { sortOrder: "asc" } });
    const totalsLines: TotalsLine[] = lines.map((l) => ({
      lineType: l.lineType,
      lineTotal: dec(l.lineTotal.toString()),
      taxRate: l.taxRate ? dec(l.taxRate.toString()) : null,
    }));
    const totals = computeQuotationTotals(totalsLines, {
      showTax: settings.quotations.showTaxOnQuotation,
      defaultTaxRate: dec(defaultVatRate),
      rounding: settings.quotations.rounding,
    });

    if (totals.grandTotal.isNegative()) {
      throw new AppError(400, "NEGATIVE_TOTAL", "The quotation total cannot be negative - check the discount lines");
    }

    const internalApprovalRequired =
      totals.grandTotal.greaterThan(dec(settings.quotations.autoSendMaxAmount)) ||
      options.hasPriceOverride ||
      options.discountAboveLimit;

    const quotation = await tx.quotation.findUniqueOrThrow({ where: { id: quotationId } });
    // multi-currency (D10): manual exchange rate in this PART; the base
    // equivalent is computed against the enabled base currency.
    let grandTotalBase = totals.grandTotal;
    if (quotation.currency !== currencies.baseCurrency) {
      const rate = quotation.exchangeRate ? dec(quotation.exchangeRate.toString()) : new D(1);
      grandTotalBase = roundMoney(totals.grandTotal.times(rate), settings.quotations.rounding);
    }

    return tx.quotation.update({
      where: { id: quotationId },
      data: {
        subtotal: totals.subtotal,
        surchargeTotal: totals.surchargeTotal,
        partsTotal: totals.partsTotal,
        inspectionFeeTotal: totals.inspectionFeeTotal,
        discountTotal: totals.discountTotal,
        taxTotal: totals.taxTotal,
        grandTotal: totals.grandTotal,
        grandTotalBase,
        internalApprovalRequired,
      },
    });
  }

  /** Whether the current discount exceeds the auto limit (needs
   * quotations.discount.override + reason - enforced at line intake). */
  function discountsAboveLimit(
    totals: Pick<ReturnType<typeof computeQuotationTotals>, "subtotal" | "surchargeTotal" | "discountTotal">,
    settings: Awaited<ReturnType<typeof pricing>>
  ): boolean {
    const pct = discountPercentOf(totals);
    if (pct.greaterThan(dec(settings.quotations.maxDiscountPercent))) return true;
    return totals.discountTotal.greaterThan(dec(settings.quotations.autoSendDiscountLimit));
  }

  // ================= Create (DRAFT) =================
  app.post("/", { preHandler: [app.requirePermission("quotations.create")] }, async (req, reply) => {
    const body = parseBody(quotationBaseSchema, req.body);
    const tenantId = req.user!.tenantId;
    const settings = await pricing(tenantId);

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
    const currencies = await getCurrencySettings(app, tenantId);
    if (!currencies.enabledCurrencies.includes(body.currency)) {
      throw new AppError(400, "CURRENCY_NOT_ENABLED", `Currency ${body.currency} is not enabled`);
    }
    if (body.exchangeRate && dec(body.exchangeRate).lessThanOrEqualTo(0)) {
      throw new AppError(400, "INVALID_EXCHANGE_RATE", "exchangeRate must be positive");
    }
    if (body.serviceRequestId) {
      const request = await app.prisma.serviceRequest.findFirst({ where: { id: body.serviceRequestId, tenantId, deletedAt: null } });
      if (!request) throw new AppError(404, "NOT_FOUND", "Service request not found");
      if (["CONVERTED_TO_WORK_ORDER", "REJECTED", "CANCELLED"].includes(request.status)) {
        throw new AppError(409, "REQUEST_NOT_ELIGIBLE", `Requests in status ${request.status} cannot be quoted`);
      }
      if (request.customerId !== body.customerId || request.propertyId !== body.propertyId) {
        throw new AppError(400, "REQUEST_MISMATCH", "The quotation customer/property must match the service request");
      }
    }
    if (body.workOrderId) {
      const wo = await app.prisma.workOrder.findFirst({ where: { id: body.workOrderId, tenantId, deletedAt: null } });
      if (!wo) throw new AppError(404, "NOT_FOUND", "Work order not found");
      const linked = await app.prisma.quotation.findFirst({ where: { tenantId, workOrderId: wo.id, status: { notIn: ["CANCELLED", "SUPERSEDED"] } } });
      if (linked) throw new AppError(409, "WO_ALREADY_LINKED", `Work order already has quotation ${linked.quotationNumber} rev ${linked.revision}`);
    }
    if (body.addendumOfWorkOrderId) {
      const wo = await app.prisma.workOrder.findFirst({ where: { id: body.addendumOfWorkOrderId, tenantId, deletedAt: null } });
      if (!wo) throw new AppError(404, "NOT_FOUND", "Addendum work order not found");
    }

    const validUntil = body.validUntil
      ? new Date(body.validUntil)
      : new Date(Date.now() + settings.quotations.validityDays * 86_400_000);

    // Lines are resolved server-side BEFORE persisting: prices, fee
    // links and references are read-only lookups (no writes), so they
    // run outside the transaction; only writes happen inside it. This
    // also gives the override audit rows clean access to the flags.
    const { lines, hasPriceOverride } = await prepareLines(app.prisma, tenantId, req.user!.permissions, {
      priority: body.priority,
      scheduledFor: body.scheduledFor ? new Date(body.scheduledFor) : null,
      currency: body.currency,
      categoryId: body.categoryId,
      inspectionFeeId: body.inspectionFeeId ?? null,
      customerId: body.customerId,
      propertyId: body.propertyId,
    }, body.lines);
    const preTotals = computeQuotationTotals(
      lines.filter((l) => !isAutoFeeDeduction(l)).map((l) => ({ lineType: l.lineType, lineTotal: l.lineTotal, taxRate: l.taxRate })),
      { showTax: settings.quotations.showTaxOnQuotation, defaultTaxRate: new D(14), rounding: settings.quotations.rounding }
    );
    const discountAboveLimit = discountsAboveLimit(preTotals, settings);
    if (discountAboveLimit && !req.user!.permissions.has("quotations.discount.override")) {
      throw new AppError(403, "FORBIDDEN", "Missing permission: quotations.discount.override (discount exceeds the configured limit)");
    }
    // §8: a discount above the configured limit additionally REQUIRES a
    // reason on the discount line - recorded in its own audit row (§14).
    const discountReason = body.lines.find((l) => l.lineType === "DISCOUNT")?.overrideReason?.trim() ?? "";
    if (discountAboveLimit && !discountReason) {
      throw new AppError(400, "REASON_REQUIRED", "Discounts above the configured limit require a reason on the discount line");
    }

    const created = await app.prisma.$transaction(async (tx) => {
      const quotationNumber = await allocateDocumentNumber(app, tenantId, "QUOTATION");
      const quotation = await tx.quotation.create({
        data: {
          tenantId,
          quotationNumber,
          revision: 1,
          serviceRequestId: body.serviceRequestId ?? null,
          inspectionFeeId: body.inspectionFeeId ?? null,
          customerId: body.customerId,
          propertyId: body.propertyId,
          unit: body.unit || null,
          categoryId: body.categoryId,
          serviceId: body.serviceId ?? null,
          workOrderId: body.workOrderId ?? null,
          addendumOfWorkOrderId: body.addendumOfWorkOrderId ?? null,
          priority: body.priority,
          scheduledFor: body.scheduledFor ? new Date(body.scheduledFor) : null,
          currency: body.currency,
          exchangeRate: body.exchangeRate ?? null,
          status: "DRAFT",
          validUntil,
          notesInternal: body.notesInternal || null,
          notesCustomer: body.notesCustomer || null,
          terms: body.terms || null,
          warrantyDays: body.warrantyDays ?? null,
          createdBy: req.user!.id,
          updatedBy: req.user!.id,
        },
      });

      for (const line of lines) {
        await tx.quotationLine.create({
          data: {
            tenantId,
            quotationId: quotation.id,
            lineType: line.lineType as never,
            serviceId: line.serviceId,
            inventoryItemId: line.inventoryItemId,
            inspectionFeeId: line.inspectionFeeId,
            description: line.description,
            quantity: line.quantity,
            unitPrice: line.unitPrice,
            lineTotal: line.lineTotal,
            priceSnapshot: (line.priceSnapshot ? jsonSafe(line.priceSnapshot as Record<string, unknown>) : undefined) as never,
            supplierId: line.supplierId,
            supplierInvoiceFileId: line.supplierInvoiceFileId,
            internalCost: line.internalCost,
            taxRate: line.taxRate,
            sortOrder: Math.round(line.sortOrder * 2),
          },
        });
      }

      await tx.quotationEvent.create({
        data: {
          tenantId,
          quotationId: quotation.id,
          type: "QUOTATION_CREATED",
          userId: req.user!.id,
          notes: `${quotationNumber} rev 1`,
        },
      });

      const finalQuotation = await recomputeTotals(tx, tenantId, quotation.id, { hasPriceOverride, discountAboveLimit });
      return finalQuotation;
    });

    // §14: every exception is audited - price overrides and above-limit
    // discounts get their own immutable rows (amount + reason).
    if (hasPriceOverride) {
      await writeAudit(app, {
        tenantId,
        userId: req.user!.id,
        module: "quotations",
        action: "QUOTATION_PRICE_OVERRIDE",
        entityType: "Quotation",
        entityId: created.id,
        after: {
          quotationNumber: created.quotationNumber,
          reason: body.lines.find((l) => l.priceOverride)?.overrideReason ?? null,
        },
        ...requestMeta(req),
      });
    }
    if (discountAboveLimit) {
      await writeAudit(app, {
        tenantId,
        userId: req.user!.id,
        module: "quotations",
        action: "QUOTATION_DISCOUNT_OVERRIDE",
        entityType: "Quotation",
        entityId: created.id,
        after: {
          quotationNumber: created.quotationNumber,
          discountTotal: created.discountTotal.toString(),
          reason: discountReason,
        },
        ...requestMeta(req),
      });
    }

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "quotations",
      action: "QUOTATION_CREATED",
      entityType: "Quotation",
      entityId: created.id,
      after: {
        quotationNumber: created.quotationNumber,
        revision: created.revision,
        grandTotal: created.grandTotal.toString(),
        currency: created.currency,
        customerId: body.customerId,
        internalApprovalRequired: created.internalApprovalRequired,
      },
      ...requestMeta(req),
    });

    reply.status(201);
    return created;
  });

  // ================= List =================
  app.get("/", { preHandler: [app.requirePermission("quotations.view")] }, async (req): Promise<Page<unknown>> => {
    const q = QUOTATION_LIST_QUERY.parse(req.query);
    const tenantId = req.user!.tenantId;
    const where = {
      tenantId,
      deletedAt: null,
      ...(q.status ? { status: q.status } : {}),
      ...(q.priority ? { priority: q.priority } : {}),
      ...(q.customerId ? { customerId: q.customerId } : {}),
      ...(q.serviceRequestId ? { serviceRequestId: q.serviceRequestId } : {}),
      ...(q.workOrderId ? { workOrderId: q.workOrderId } : {}),
      ...(q.categoryId ? { categoryId: q.categoryId } : {}),
      ...(q.minAmount || q.maxAmount
        ? { grandTotal: { ...(q.minAmount ? { gte: dec(q.minAmount) } : {}), ...(q.maxAmount ? { lte: dec(q.maxAmount) } : {}) } }
        : {}),
      ...(q.dateFrom || q.dateTo ? { createdAt: { ...(q.dateFrom ? { gte: q.dateFrom } : {}), ...(q.dateTo ? { lte: new Date(q.dateTo.getTime() + 86_400_000) } : {}) } } : {}),
      ...(q.q
        ? {
            OR: [
              { quotationNumber: { contains: q.q, mode: "insensitive" as const } },
              { notesCustomer: { contains: q.q, mode: "insensitive" as const } },
              { customer: { OR: [{ firstName: { contains: q.q, mode: "insensitive" as const } }, { lastName: { contains: q.q, mode: "insensitive" as const } }, { companyName: { contains: q.q, mode: "insensitive" as const } }, { code: { contains: q.q, mode: "insensitive" as const } }] } },
              { property: { OR: [{ name: { contains: q.q, mode: "insensitive" as const } }, { code: { contains: q.q, mode: "insensitive" as const } }] } },
            ],
          }
        : {}),
    };
    const [total, items] = await Promise.all([
      app.prisma.quotation.count({ where }),
      app.prisma.quotation.findMany({
        where,
        include: {
          customer: { select: { id: true, code: true, firstName: true, lastName: true, companyName: true, customerType: true } },
          property: { select: { id: true, code: true, name: true } },
          category: { select: { id: true, nameEn: true } },
          service: { select: { id: true, nameEn: true } },
          serviceRequest: { select: { id: true, requestNumber: true } },
          workOrder: { select: { id: true, workOrderNumber: true } },
        },
        orderBy: buildOrderBy(q, { quotationNumber: "quotationNumber", createdAt: "createdAt", grandTotal: "grandTotal", validUntil: "validUntil" }),
        ...pageWindow(q),
      }),
    ]);
    // lazy expiry: flag rows whose validUntil passed while still
    // SENT/READY_TO_SEND (read-only view; the flip happens on
    // transition or via the detail endpoint)
    return {
      items: items.map((row) => ({
        ...row,
        isExpired: isExpiredQuotation(row),
      })),
      total,
      page: q.page,
      limit: q.limit,
    };
  });

  // ================= Detail =================
  app.get<{ Params: { id: string } }>("/:id", { preHandler: [app.requirePermission("quotations.view")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const quotation = await app.prisma.quotation.findFirst({
      where: { id: req.params.id, tenantId, deletedAt: null },
      include: QUOTATION_INCLUDE,
    });
    if (!quotation) throw new AppError(404, "NOT_FOUND", "Quotation not found");

    // lazy expiry on read (§8): flip to EXPIRED transactionally, then
    // reload the full detail payload
    let row = quotation;
    if (isExpiredQuotation(row) && ["READY_TO_SEND", "SENT"].includes(row.status)) {
      const flipped = await app.prisma.$transaction(async (tx) => {
        await lockTenantKey(tx, quotationLockKey(tenantId, row.quotationNumber));
        const fresh = await tx.quotation.findFirst({ where: { id: row.id, tenantId } });
        if (fresh && ["READY_TO_SEND", "SENT"].includes(fresh.status)) {
          await tx.quotation.update({ where: { id: fresh.id }, data: { status: "EXPIRED", updatedBy: req.user!.id } });
          await tx.quotationEvent.create({
            data: { tenantId, quotationId: fresh.id, type: "QUOTATION_EXPIRED", userId: req.user!.id, notes: "validUntil passed" },
          });
          return true;
        }
        return false;
      });
      if (flipped) {
        await writeAudit(app, {
          tenantId,
          userId: req.user!.id,
          module: "quotations",
          action: "QUOTATION_EXPIRED",
          entityType: "Quotation",
          entityId: row.id,
          before: { status: row.status },
          after: { status: "EXPIRED" },
          ...requestMeta(req),
        });
        row = await app.prisma.quotation.findFirstOrThrow({
          where: { id: row.id, tenantId },
          include: QUOTATION_INCLUDE,
        });
      }
    }

    return { ...row, isExpired: isExpiredQuotation(row) };
  });

  // ================= Update (editable statuses only) =================
  app.patch<{ Params: { id: string } }>("/:id", { preHandler: [app.requirePermission("quotations.update")] }, async (req) => {
    const body = parseBody(quotationUpdateSchema, req.body);
    const tenantId = req.user!.tenantId;
    const settings = await pricing(tenantId);
    const before = await assertQuotation(app.prisma, tenantId, req.params.id);
    if (!QUOTATION_EDITABLE_STATUSES.has(before.status as QuotationStatus)) {
      throw new AppError(409, "QUOTATION_IMMUTABLE", `Quotations in status ${before.status} cannot be edited - create a new revision instead`);
    }

    const updated = await app.prisma.$transaction(async (tx) => {
      const patch: Record<string, unknown> = { updatedBy: req.user!.id };
      if (body.unit !== undefined) patch.unit = body.unit || null;
      if (body.priority !== undefined) patch.priority = body.priority;
      if (body.scheduledFor !== undefined) patch.scheduledFor = body.scheduledFor ? new Date(body.scheduledFor) : null;
      if (body.currency !== undefined) patch.currency = body.currency;
      if (body.exchangeRate !== undefined) patch.exchangeRate = body.exchangeRate || null;
      if (body.notesInternal !== undefined) patch.notesInternal = body.notesInternal || null;
      if (body.notesCustomer !== undefined) patch.notesCustomer = body.notesCustomer || null;
      if (body.terms !== undefined) patch.terms = body.terms || null;
      if (body.warrantyDays !== undefined) patch.warrantyDays = body.warrantyDays;
      if (body.validUntil !== undefined) patch.validUntil = body.validUntil ? new Date(body.validUntil) : new Date(Date.now() + settings.quotations.validityDays * 86_400_000);
      if (body.serviceId !== undefined) patch.serviceId = body.serviceId ?? null;
      if (body.categoryId !== undefined) patch.categoryId = body.categoryId;
      if (body.customerId !== undefined) patch.customerId = body.customerId;
      if (body.propertyId !== undefined) patch.propertyId = body.propertyId;
      if (body.inspectionFeeId !== undefined) patch.inspectionFeeId = body.inspectionFeeId ?? null;
      if (body.workOrderId !== undefined) patch.workOrderId = body.workOrderId ?? null;
      if (body.addendumOfWorkOrderId !== undefined) patch.addendumOfWorkOrderId = body.addendumOfWorkOrderId ?? null;
      if (body.serviceRequestId !== undefined) patch.serviceRequestId = body.serviceRequestId ?? null;

      // editing while pending internal approval returns it to DRAFT:
      // the approver must re-review the changed content
      if (before.status === "PENDING_INTERNAL_APPROVAL") patch.status = "DRAFT";

      let hasPriceOverride = false;
      if (body.lines) {
        const header = { ...before, priority: (body.priority ?? before.priority) as string, scheduledFor: body.scheduledFor !== undefined ? (body.scheduledFor ? new Date(body.scheduledFor) : null) : before.scheduledFor, inspectionFeeId: body.inspectionFeeId !== undefined ? body.inspectionFeeId : before.inspectionFeeId };
        const { lines, hasPriceOverride: ov } = await prepareLines(tx, tenantId, req.user!.permissions, header, body.lines);
        hasPriceOverride = ov;
        const totalsLines: TotalsLine[] = lines
          .filter((l) => !isAutoFeeDeduction(l))
          .map((l) => ({ lineType: l.lineType, lineTotal: l.lineTotal, taxRate: l.taxRate }));
        const totals = computeQuotationTotals(totalsLines, {
          showTax: settings.quotations.showTaxOnQuotation,
          defaultTaxRate: new D(0),
          rounding: settings.quotations.rounding,
        });
        const aboveLimit = discountsAboveLimit(totals, settings);
        if (aboveLimit && !req.user!.permissions.has("quotations.discount.override")) {
          throw new AppError(403, "FORBIDDEN", "Missing permission: quotations.discount.override (discount exceeds the configured limit)");
        }
        const discountReason = body.lines.find((l) => l.lineType === "DISCOUNT")?.overrideReason?.trim() ?? "";
        if (aboveLimit && !discountReason) {
          throw new AppError(400, "REASON_REQUIRED", "Discounts above the configured limit require a reason on the discount line");
        }
        await tx.quotationLine.deleteMany({ where: { quotationId: before.id } });
        for (const line of lines) {
          await tx.quotationLine.create({
            data: {
              tenantId,
              quotationId: before.id,
              lineType: line.lineType as never,
              serviceId: line.serviceId,
              inventoryItemId: line.inventoryItemId,
              inspectionFeeId: line.inspectionFeeId,
              description: line.description,
              quantity: line.quantity,
              unitPrice: line.unitPrice,
              lineTotal: line.lineTotal,
              priceSnapshot: (line.priceSnapshot ? jsonSafe(line.priceSnapshot as Record<string, unknown>) : undefined) as never,
              supplierId: line.supplierId,
              supplierInvoiceFileId: line.supplierInvoiceFileId,
              internalCost: line.internalCost,
              taxRate: line.taxRate,
              sortOrder: Math.round(line.sortOrder * 2),
            },
          });
        }
        await tx.quotationEvent.create({
          data: { tenantId, quotationId: before.id, type: "QUOTATION_LINES_UPDATED", userId: req.user!.id, notes: `${lines.length} lines` },
        });
        const saved = await tx.quotation.update({ where: { id: before.id }, data: patch });
        // recompute with the real discount limit + approval flags
        return recomputeTotals(tx, tenantId, before.id, {
          hasPriceOverride,
          discountAboveLimit: aboveLimit,
        }).then((finalRow) => ({ saved, finalRow }));
      }
      const saved = await tx.quotation.update({ where: { id: before.id }, data: patch });
      return { saved, finalRow: saved };
    });

    const manualDiscountTotal = body.lines
      ? (await app.prisma.quotationLine.findMany({ where: { quotationId: before.id, lineType: "DISCOUNT" } }))
          .filter((l) => !isAutoFeeDeduction({ lineType: l.lineType, priceSnapshot: l.priceSnapshot }))
          .reduce((sum, l) => sum.plus(l.lineTotal.abs()), new D(0))
      : new D(0);
    if (body.lines && manualDiscountTotal.greaterThan(0) && discountsAboveLimit(
      { subtotal: updated.finalRow.subtotal, surchargeTotal: updated.finalRow.surchargeTotal, discountTotal: manualDiscountTotal },
      settings
    )) {
      await writeAudit(app, {
        tenantId,
        userId: req.user!.id,
        module: "quotations",
        action: "QUOTATION_DISCOUNT_OVERRIDE",
        entityType: "Quotation",
        entityId: before.id,
        after: { discountTotal: updated.finalRow.discountTotal.toString(), reason: body.lines.find((l) => l.lineType === "DISCOUNT")?.overrideReason?.trim() ?? null },
        ...requestMeta(req),
      });
    }

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "quotations",
      action: "QUOTATION_UPDATED",
      entityType: "Quotation",
      entityId: before.id,
      before: { status: before.status, priority: before.priority, grandTotal: before.grandTotal.toString() },
      after: { status: updated.finalRow.status, priority: updated.finalRow.priority, grandTotal: updated.finalRow.grandTotal.toString(), linesReplaced: Boolean(body.lines) },
      ...requestMeta(req),
    });

    return updated.finalRow;
  });

  // ================= Submit for internal approval =================
  app.post<{ Params: { id: string } }>("/:id/submit-internal", { preHandler: [app.requirePermission("quotations.submit_internal")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const before = await assertQuotation(app.prisma, tenantId, req.params.id);
    if (before.status !== "DRAFT") {
      throw new AppError(409, "INVALID_TRANSITION", `Only DRAFT quotations can be submitted (current: ${before.status})`);
    }
    const target: QuotationStatus = before.internalApprovalRequired ? "PENDING_INTERNAL_APPROVAL" : "READY_TO_SEND";
    const transition = findQuotationTransition("DRAFT", target)!;

    const result = await app.prisma.$transaction(async (tx) => {
      const quotation = await tx.quotation.update({ where: { id: before.id }, data: { status: target, updatedBy: req.user!.id } });
      await tx.quotationEvent.create({
        data: { tenantId, quotationId: before.id, type: target === "PENDING_INTERNAL_APPROVAL" ? "QUOTATION_SUBMITTED_INTERNAL" : "QUOTATION_INTERNAL_NOT_REQUIRED", userId: req.user!.id },
      });
      // §9: submitting a quotation for a request on the operational
      // approval desk hands the request to the commercial desk
      if (quotation.serviceRequestId) {
        const request = await tx.serviceRequest.findUnique({ where: { id: quotation.serviceRequestId } });
        if (request && request.status === "READY_FOR_OPERATIONAL_APPROVAL") {
          await tx.serviceRequest.update({
            where: { id: request.id },
            data: { status: "PENDING_COMMERCIAL_APPROVAL", statusReason: `Quotation ${quotation.quotationNumber} rev ${quotation.revision} submitted`, updatedBy: req.user!.id },
          });
        }
      }
      return quotation;
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "quotations",
      action: transition.action,
      entityType: "Quotation",
      entityId: result.id,
      before: { status: before.status },
      after: { status: result.status, internalApprovalRequired: result.internalApprovalRequired },
      ...requestMeta(req),
    });
    return result;
  });

  // ================= Internal approval (four-eyes) =================
  app.post<{ Params: { id: string } }>("/:id/approve-internal", { preHandler: [app.requirePermission("quotations.approve_internal")] }, async (req) => {
    const body = parseBody(z.object({ approve: z.boolean(), reason: z.string().trim().max(2000).optional() }), req.body);
    const tenantId = req.user!.tenantId;
    const settings = await pricing(tenantId);
    const before = await assertQuotation(app.prisma, tenantId, req.params.id);
    if (before.status !== "PENDING_INTERNAL_APPROVAL") {
      throw new AppError(409, "INVALID_TRANSITION", `Only PENDING_INTERNAL_APPROVAL quotations can be decided internally (current: ${before.status})`);
    }
    // four-eyes rule (§8): the approver may not be the creator when
    // segregation of duties is on (default)
    if (settings.quotations.segregationOfDuties && before.createdBy && before.createdBy === req.user!.id) {
      throw new AppError(403, "SEGREGATION_OF_DUTIES", "The creator of a quotation may not approve it internally (segregation of duties)");
    }
    const target: QuotationStatus = body.approve ? "READY_TO_SEND" : "DRAFT";
    const transition = findQuotationTransition("PENDING_INTERNAL_APPROVAL", target)!;
    if (!body.approve && !body.reason?.trim()) {
      throw new AppError(400, "REASON_REQUIRED", "Internal rejection requires a reason");
    }

    const result = await app.prisma.$transaction(async (tx) => {
      const quotation = await tx.quotation.update({
        where: { id: before.id },
        data: {
          status: target,
          ...(body.approve ? { internalApprovedBy: req.user!.id, internalApprovedAt: new Date() } : {}),
          updatedBy: req.user!.id,
        },
      });
      await tx.quotationEvent.create({
        data: {
          tenantId,
          quotationId: before.id,
          type: body.approve ? "QUOTATION_INTERNAL_APPROVED" : "QUOTATION_INTERNAL_REJECTED",
          userId: req.user!.id,
          notes: body.reason || null,
        },
      });
      return quotation;
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "quotations",
      action: transition.action,
      entityType: "Quotation",
      entityId: result.id,
      before: { status: before.status },
      after: { status: result.status, reason: body.reason?.trim() ?? null, approver: req.user!.id },
      ...requestMeta(req),
    });
    return result;
  });

  // ================= Send to the customer =================
  app.post<{ Params: { id: string } }>("/:id/send", { preHandler: [app.requirePermission("quotations.send")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const before = await assertQuotation(app.prisma, tenantId, req.params.id);
    if (before.status !== "READY_TO_SEND") {
      throw new AppError(409, "INVALID_TRANSITION", `Only READY_TO_SEND quotations can be sent (current: ${before.status})`);
    }
    if (isExpiredQuotation(before)) {
      throw new AppError(409, "QUOTATION_EXPIRED", "The quotation validity has passed - create a new revision");
    }

    const result = await app.prisma.$transaction(async (tx) => {
      const quotation = await tx.quotation.update({ where: { id: before.id }, data: { status: "SENT", sentAt: new Date(), updatedBy: req.user!.id } });
      await tx.quotationEvent.create({
        data: { tenantId, quotationId: before.id, type: "QUOTATION_SENT", userId: req.user!.id, notes: "Sent to the customer (channel tracked in the decision)" },
      });
      if (quotation.serviceRequestId) {
        const request = await tx.serviceRequest.findUnique({ where: { id: quotation.serviceRequestId } });
        if (request && request.status === "READY_FOR_OPERATIONAL_APPROVAL") {
          await tx.serviceRequest.update({
            where: { id: request.id },
            data: { status: "PENDING_COMMERCIAL_APPROVAL", statusReason: `Quotation ${quotation.quotationNumber} rev ${quotation.revision} sent`, updatedBy: req.user!.id },
          });
        }
      }
      return quotation;
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "quotations",
      action: "QUOTATION_SENT",
      entityType: "Quotation",
      entityId: result.id,
      before: { status: before.status },
      after: { status: result.status, sentAt: result.sentAt },
      ...requestMeta(req),
    });
    return result;
  });

  // ================= Record the customer decision (human, never automatic) =================
  app.post<{ Params: { id: string } }>("/:id/decision", { preHandler: [app.requirePermission("quotations.customer_decision.record")] }, async (req) => {
    const body = parseBody(
      z.object({
        decision: z.enum(["APPROVED", "REJECTED"]),
        channel: z.enum(CHANNELS),
        contactName: z.string().trim().max(120).optional().default(""),
        reason: z.string().trim().max(2000).optional().default(""),
        evidenceFileId: z.string().optional(),
      }),
      req.body
    );
    const tenantId = req.user!.tenantId;
    const before = await assertQuotation(app.prisma, tenantId, req.params.id);
    if (before.status !== "SENT") {
      throw new AppError(409, "INVALID_TRANSITION", `Decisions can only be recorded for SENT quotations (current: ${before.status})`);
    }
    if (isExpiredQuotation(before)) {
      await app.prisma.$transaction(async (tx) => {
        await tx.quotation.update({ where: { id: before.id }, data: { status: "EXPIRED", updatedBy: req.user!.id } });
        await tx.quotationEvent.create({ data: { tenantId, quotationId: before.id, type: "QUOTATION_EXPIRED", userId: req.user!.id } });
      });
      throw new AppError(409, "QUOTATION_EXPIRED", "The quotation validity has passed - the customer decision cannot be recorded");
    }
    if (body.decision === "REJECTED" && !body.reason.trim()) {
      throw new AppError(400, "REASON_REQUIRED", "A rejection requires a reason");
    }
    if (body.evidenceFileId) {
      const file = await app.prisma.storedFile.findFirst({ where: { id: body.evidenceFileId, tenantId } });
      if (!file) throw new AppError(400, "INVALID_REFERENCE", "Evidence file not found in this tenant");
    }

    const result = await app.prisma.$transaction(async (tx) => {
      const target = body.decision === "APPROVED" ? "CUSTOMER_APPROVED" : "CUSTOMER_REJECTED";
      const quotation = await tx.quotation.update({
        where: { id: before.id },
        data: {
          status: target,
          decisionChannel: body.channel,
          decisionContactName: body.contactName || null,
          decisionReason: body.reason || null,
          decisionEvidenceFileId: body.evidenceFileId ?? null,
          decisionRecordedBy: req.user!.id,
          customerDecisionAt: new Date(),
          updatedBy: req.user!.id,
        },
      });
      await tx.quotationEvent.create({
        data: {
          tenantId,
          quotationId: before.id,
          type: target === "CUSTOMER_APPROVED" ? "QUOTATION_CUSTOMER_APPROVED" : "QUOTATION_CUSTOMER_REJECTED",
          userId: req.user!.id,
          metadata: { channel: body.channel, contactName: body.contactName || null, reason: body.reason || null, evidenceFileId: body.evidenceFileId ?? null },
        },
      });

      if (target === "CUSTOMER_APPROVED") {
        // ---- one-time transactional fee deduction (§7, D4) ----
        const feeLine = await tx.quotationLine.findFirst({ where: { quotationId: quotation.id, lineType: "INSPECTION_FEE" } });
        if (feeLine?.inspectionFeeId) {
          await lockTenantKey(tx, feeDeductLockKey(tenantId, feeLine.inspectionFeeId));
          const fee = await tx.inspectionFee.findUnique({ where: { id: feeLine.inspectionFeeId } });
          if (!fee) throw new AppError(404, "NOT_FOUND", "Inspection fee not found");
          if (fee.status === "DEDUCTED") {
            throw new AppError(409, "FEE_ALREADY_DEDUCTED", `Fee ${fee.feeNumber} was already deducted - double deduction rejected`);
          }
          if (fee.status === "WAIVED" || fee.status === "CANCELLED") {
            // the fee line was included but the fee is no longer
            // collectable - keep quotation approval, skip deduction
          } else if (["PENDING", "COLLECTED"].includes(fee.status)) {
            const existingLink = await tx.quotation.findFirst({ where: { tenantId, inspectionFeeId: fee.id, status: { in: ["CUSTOMER_APPROVED", "CONVERTED_TO_WORK_ORDER"] } } });
            if (existingLink && existingLink.id !== quotation.id) {
              throw new AppError(409, "FEE_ALREADY_DEDUCTED", `Fee ${fee.feeNumber} is already deducted in ${existingLink.quotationNumber} rev ${existingLink.revision}`);
            }
            await tx.inspectionFee.update({
              where: { id: fee.id },
              data: { status: "DEDUCTED", deductedInQuotationId: quotation.id, updatedBy: req.user!.id },
            });
            // PART 05 (Q3): deduction does NOT reverse fee revenue - the
            // event is recorded (same transaction) as SKIPPED_BY_RULE.
            await recordEvent(tx, {
              tenantId,
              eventType: "INSPECTION_FEE_DEDUCTED",
              sourceType: "InspectionFee",
              sourceId: fee.id,
              sourceNumber: fee.feeNumber,
              payload: { quotationNumber: quotation.quotationNumber, userId: req.user!.id },
              initialStatus: "SKIPPED_BY_RULE",
            });
            await auditSkippedEvent(tx, tenantId, req.user!.id, "INSPECTION_FEE_DEDUCTED", fee.id, `Fee deducted into quotation ${quotation.quotationNumber}`);
          }
        }

        // ---- service request handoff (§9) ----
        if (quotation.serviceRequestId) {
          const request = await tx.serviceRequest.findUnique({ where: { id: quotation.serviceRequestId } });
          if (request && request.status === "PENDING_COMMERCIAL_APPROVAL") {
            await tx.serviceRequest.update({
              where: { id: request.id },
              data: {
                status: "APPROVED_FOR_EXECUTION",
                statusReason: `Customer approved quotation ${quotation.quotationNumber} rev ${quotation.revision} (${body.channel})`,
                updatedBy: req.user!.id,
              },
            });
          }
        }

        // ---- supplemental-quotation gate cleared (§9) ----
        if (quotation.addendumOfWorkOrderId) {
          await tx.workOrder.update({
            where: { id: quotation.addendumOfWorkOrderId },
            data: { supplementalRequired: false, updatedBy: req.user!.id },
          });
        }
      } else {
        // customer rejected: request returns to the review desk (§9)
        if (quotation.serviceRequestId) {
          const request = await tx.serviceRequest.findUnique({ where: { id: quotation.serviceRequestId } });
          if (request && request.status === "PENDING_COMMERCIAL_APPROVAL") {
            await tx.serviceRequest.update({
              where: { id: request.id },
              data: {
                status: "UNDER_REVIEW",
                statusReason: `Customer rejected quotation ${quotation.quotationNumber} rev ${quotation.revision}: ${body.reason || "no reason given"}`,
                updatedBy: req.user!.id,
              },
            });
          }
        }
        if (quotation.addendumOfWorkOrderId) {
          await tx.workOrder.update({
            where: { id: quotation.addendumOfWorkOrderId },
            data: { supplementalRequired: false, updatedBy: req.user!.id },
          });
        }
      }

      return tx.quotation.findUniqueOrThrow({ where: { id: quotation.id } });
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "quotations",
      action: body.decision === "APPROVED" ? "QUOTATION_CUSTOMER_APPROVED" : "QUOTATION_CUSTOMER_REJECTED",
      entityType: "Quotation",
      entityId: result.id,
      before: { status: before.status },
      after: {
        status: result.status,
        channel: body.channel,
        contactName: body.contactName || null,
        reason: body.reason || null,
        evidenceFileId: body.evidenceFileId ?? null,
        decidedAt: result.customerDecisionAt,
      },
      ...requestMeta(req),
    });
    return result;
  });

  // ================= Revise (new revision) =================
  app.post<{ Params: { id: string } }>("/:id/revise", { preHandler: [app.requirePermission("quotations.revise")] }, async (req, reply) => {
    const body = parseBody(quotationUpdateSchema, req.body);
    const tenantId = req.user!.tenantId;
    const settings = await pricing(tenantId);
    const before = await assertQuotation(app.prisma, tenantId, req.params.id);
    if (!["SENT", "CUSTOMER_APPROVED", "CUSTOMER_REJECTED", "EXPIRED"].includes(before.status)) {
      throw new AppError(409, "INVALID_TRANSITION", `Only SENT / decided / expired quotations can be revised (current: ${before.status})`);
    }

    const created = await app.prisma.$transaction(async (tx) => {
      // D6: revision increment under the quotation-number lock
      await lockTenantKey(tx, quotationLockKey(tenantId, before.quotationNumber));
      const latest = await tx.quotation.findFirst({
        where: { tenantId, quotationNumber: before.quotationNumber },
        orderBy: { revision: "desc" },
      });
      if (!latest) throw new AppError(404, "NOT_FOUND", "Quotation not found");
      if (latest.status === "CONVERTED_TO_WORK_ORDER" || latest.status === "CANCELLED") {
        throw new AppError(409, "INVALID_TRANSITION", `The latest revision is ${latest.status} and cannot be revised`);
      }
      const revision = latest.revision + 1;

      const revisionRow = await tx.quotation.create({
        data: {
          tenantId,
          quotationNumber: before.quotationNumber,
          revision,
          supersedesId: latest.id,
          serviceRequestId: latest.serviceRequestId,
          inspectionFeeId: body.inspectionFeeId !== undefined ? body.inspectionFeeId : latest.inspectionFeeId,
          customerId: latest.customerId,
          propertyId: latest.propertyId,
          unit: body.unit !== undefined ? body.unit || null : latest.unit,
          categoryId: body.categoryId ?? latest.categoryId,
          serviceId: body.serviceId !== undefined ? body.serviceId ?? null : latest.serviceId,
          workOrderId: latest.workOrderId,
          addendumOfWorkOrderId: latest.addendumOfWorkOrderId,
          priority: body.priority ?? latest.priority,
          scheduledFor: body.scheduledFor !== undefined ? (body.scheduledFor ? new Date(body.scheduledFor) : null) : latest.scheduledFor,
          currency: body.currency ?? latest.currency,
          exchangeRate: body.exchangeRate !== undefined ? body.exchangeRate || null : latest.exchangeRate,
          status: "DRAFT",
          validUntil: body.validUntil ? new Date(body.validUntil) : new Date(Date.now() + settings.quotations.validityDays * 86_400_000),
          notesInternal: body.notesInternal !== undefined ? body.notesInternal || null : latest.notesInternal,
          notesCustomer: body.notesCustomer !== undefined ? body.notesCustomer || null : latest.notesCustomer,
          terms: body.terms !== undefined ? body.terms || null : latest.terms,
          warrantyDays: body.warrantyDays !== undefined ? body.warrantyDays : latest.warrantyDays,
          createdBy: req.user!.id,
          updatedBy: req.user!.id,
        },
      });

      // lines: replace with the payload when provided, else copy
      let hasPriceOverride = false;
      if (body.lines) {
        const header = { ...revisionRow, inspectionFeeId: revisionRow.inspectionFeeId };
        const prepared = await prepareLines(tx, tenantId, req.user!.permissions, header, body.lines);
        hasPriceOverride = prepared.hasPriceOverride;
        const totalsLines: TotalsLine[] = prepared.lines
          .filter((l) => !isAutoFeeDeduction(l))
          .map((l) => ({ lineType: l.lineType, lineTotal: l.lineTotal, taxRate: l.taxRate }));
        const totals = computeQuotationTotals(totalsLines, { showTax: settings.quotations.showTaxOnQuotation, defaultTaxRate: new D(0), rounding: settings.quotations.rounding });
        const aboveLimit = discountsAboveLimit(totals, settings);
        if (aboveLimit && !req.user!.permissions.has("quotations.discount.override")) {
          throw new AppError(403, "FORBIDDEN", "Missing permission: quotations.discount.override (discount exceeds the configured limit)");
        }
        for (const line of prepared.lines) {
          await tx.quotationLine.create({
            data: {
              tenantId,
              quotationId: revisionRow.id,
              lineType: line.lineType as never,
              serviceId: line.serviceId,
              inventoryItemId: line.inventoryItemId,
              inspectionFeeId: line.inspectionFeeId,
              description: line.description,
              quantity: line.quantity,
              unitPrice: line.unitPrice,
              lineTotal: line.lineTotal,
              priceSnapshot: (line.priceSnapshot ? jsonSafe(line.priceSnapshot as Record<string, unknown>) : undefined) as never,
              supplierId: line.supplierId,
              supplierInvoiceFileId: line.supplierInvoiceFileId,
              internalCost: line.internalCost,
              taxRate: line.taxRate,
              sortOrder: Math.round(line.sortOrder * 2),
            },
          });
        }
        const finalRow = await recomputeTotals(tx, tenantId, revisionRow.id, { hasPriceOverride, discountAboveLimit: aboveLimit });
        await tx.quotation.update({ where: { id: revisionRow.id }, data: { internalApprovalRequired: finalRow.internalApprovalRequired } });
      } else {
        const oldLines = await tx.quotationLine.findMany({ where: { quotationId: latest.id }, orderBy: { sortOrder: "asc" } });
        for (const line of oldLines) {
          await tx.quotationLine.create({
            data: {
              tenantId,
              quotationId: revisionRow.id,
              lineType: line.lineType,
              serviceId: line.serviceId,
              inventoryItemId: line.inventoryItemId,
              inspectionFeeId: line.inspectionFeeId,
              description: line.description,
              quantity: line.quantity,
              unitPrice: line.unitPrice,
              lineTotal: line.lineTotal,
              priceSnapshot: line.priceSnapshot as never,
              supplierId: line.supplierId,
              supplierInvoiceFileId: line.supplierInvoiceFileId,
              internalCost: line.internalCost,
              taxRate: line.taxRate,
              sortOrder: line.sortOrder,
            },
          });
        }
        await tx.quotation.update({
          where: { id: revisionRow.id },
          data: {
            subtotal: latest.subtotal,
            surchargeTotal: latest.surchargeTotal,
            partsTotal: latest.partsTotal,
            inspectionFeeTotal: latest.inspectionFeeTotal,
            discountTotal: latest.discountTotal,
            taxTotal: latest.taxTotal,
            grandTotal: latest.grandTotal,
            grandTotalBase: latest.grandTotalBase,
            internalApprovalRequired: latest.internalApprovalRequired,
          },
        });
      }

      // supersede the previous revision (same transaction)
      await tx.quotation.update({ where: { id: latest.id }, data: { status: "SUPERSEDED", updatedBy: req.user!.id } });
      await tx.quotationEvent.create({
        data: { tenantId, quotationId: latest.id, type: "QUOTATION_SUPERSEDED", userId: req.user!.id, notes: `Superseded by revision ${revision}` },
      });
      await tx.quotationEvent.create({
        data: { tenantId, quotationId: revisionRow.id, type: "QUOTATION_REVISION_CREATED", userId: req.user!.id, notes: `Revision ${revision} of ${before.quotationNumber}` },
      });

      return revisionRow;
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "quotations",
      action: "QUOTATION_REVISED",
      entityType: "Quotation",
      entityId: created.id,
      before: { quotationNumber: before.quotationNumber, revision: before.revision, status: before.status },
      after: { quotationNumber: created.quotationNumber, revision: created.revision, status: created.status, supersedesId: created.supersedesId },
      ...requestMeta(req),
    });

    reply.status(201);
    return created;
  });

  // ================= Cancel =================
  app.post<{ Params: { id: string } }>("/:id/cancel", { preHandler: [app.requirePermission("quotations.cancel")] }, async (req) => {
    const body = parseBody(z.object({ reason: z.string().trim().min(1).max(2000) }), req.body);
    const tenantId = req.user!.tenantId;
    const before = await assertQuotation(app.prisma, tenantId, req.params.id);
    if (["CANCELLED", "SUPERSEDED", "CONVERTED_TO_WORK_ORDER"].includes(before.status)) {
      throw new AppError(409, "INVALID_TRANSITION", `Quotations in status ${before.status} cannot be cancelled`);
    }

    const result = await app.prisma.$transaction(async (tx) => {
      const quotation = await tx.quotation.update({ where: { id: before.id }, data: { status: "CANCELLED", updatedBy: req.user!.id } });
      await tx.quotationEvent.create({
        data: { tenantId, quotationId: before.id, type: "QUOTATION_CANCELLED", userId: req.user!.id, notes: body.reason },
      });
      // the commercial desk may return the request to review (§9)
      if (quotation.serviceRequestId) {
        const request = await tx.serviceRequest.findUnique({ where: { id: quotation.serviceRequestId } });
        if (request && request.status === "PENDING_COMMERCIAL_APPROVAL") {
          await tx.serviceRequest.update({
            where: { id: request.id },
            data: { status: "UNDER_REVIEW", statusReason: `Quotation ${quotation.quotationNumber} rev ${quotation.revision} cancelled: ${body.reason}`, updatedBy: req.user!.id },
          });
        }
      }
      return quotation;
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "quotations",
      action: "QUOTATION_CANCELLED",
      entityType: "Quotation",
      entityId: result.id,
      before: { status: before.status },
      after: { status: result.status, reason: body.reason },
      ...requestMeta(req),
    });
    return result;
  });

  // ================= Convert to work order (§8, §9) =================
  app.post<{ Params: { id: string } }>("/:id/convert", { preHandler: [app.requirePermission("quotations.convert")] }, async (req, reply) => {
    const body = parseBody(
      z.object({
        /** link an EXISTING work order instead of creating one (e.g.
         * created via the audited emergency exception) */
        workOrderId: z.string().optional(),
        workOrderType: z.enum(["INSPECTION", "CORRECTIVE_MAINTENANCE", "PREVENTIVE_MAINTENANCE", "EMERGENCY", "FOLLOW_UP"]).default("CORRECTIVE_MAINTENANCE"),
        jobDescription: z.string().trim().max(4000).optional(),
        plannedStartDate: z.union([z.coerce.date(), z.literal("")]).optional(),
        plannedCompletionDate: z.union([z.coerce.date(), z.literal("")]).optional(),
      }),
      req.body
    );
    const tenantId = req.user!.tenantId;

    if (!req.user!.permissions.has("work_orders.create")) {
      throw new AppError(403, "FORBIDDEN", "Missing permission: work_orders.create");
    }

    const result = await app.prisma.$transaction(async (tx) => {
      // idempotent + concurrency-safe: advisory lock on the quotation
      await lockTenantKey(tx, quotationConvertLockKey(tenantId, req.params.id));
      const quotation = await tx.quotation.findFirst({ where: { id: req.params.id, tenantId, deletedAt: null } });
      if (!quotation) throw new AppError(404, "NOT_FOUND", "Quotation not found");
      if (quotation.status === "CONVERTED_TO_WORK_ORDER") {
        const wo = await tx.workOrder.findFirst({ where: { tenantId, quotationId: quotation.id } });
        throw new AppError(409, "ALREADY_CONVERTED", `Quotation ${quotation.quotationNumber} rev ${quotation.revision} is already linked to work order ${wo?.workOrderNumber ?? "?"}`);
      }
      if (isExpiredQuotation(quotation) && quotation.status === "SENT") {
        await tx.quotation.update({ where: { id: quotation.id }, data: { status: "EXPIRED", updatedBy: req.user!.id } });
        throw new AppError(409, "QUOTATION_EXPIRED", "The quotation validity has passed - it cannot be converted");
      }
      if (quotation.status !== "CUSTOMER_APPROVED") {
        throw new AppError(409, "NOT_CUSTOMER_APPROVED", `Only CUSTOMER_APPROVED quotations can be converted (current: ${quotation.status})`);
      }
      const already = await tx.workOrder.findFirst({ where: { tenantId, quotationId: quotation.id, deletedAt: null } });
      if (already) {
        throw new AppError(409, "ALREADY_CONVERTED", `Quotation ${quotation.quotationNumber} rev ${quotation.revision} is already linked to work order ${already.workOrderNumber}`);
      }

      let workOrder;
      if (body.workOrderId) {
        // link an existing work order (e.g. executed without approval)
        workOrder = await tx.workOrder.findFirst({ where: { id: body.workOrderId, tenantId, deletedAt: null } });
        if (!workOrder) throw new AppError(404, "NOT_FOUND", "Work order not found");
        if (workOrder.quotationId) throw new AppError(409, "WO_ALREADY_LINKED", "This work order is already linked to a quotation");
        workOrder = await tx.workOrder.update({
          where: { id: workOrder.id },
          data: {
            quotationId: quotation.id,
            approvalReference: `${quotation.quotationNumber} rev ${quotation.revision}`,
            approvedBy: quotation.decisionRecordedBy,
            approvalDate: quotation.customerDecisionAt,
            updatedBy: req.user!.id,
          },
        });
      } else {
        // create the work order from the quotation
        const workOrderNumber = await allocateDocumentNumber(app, tenantId, "WORK_ORDER");
        if (quotation.serviceRequestId) {
          const request = await tx.serviceRequest.findUnique({ where: { id: quotation.serviceRequestId } });
          if (request && request.status !== "APPROVED_FOR_EXECUTION") {
            throw new AppError(409, "REQUEST_NOT_APPROVED", `The linked request is in status ${request.status} - only APPROVED_FOR_EXECUTION requests can be converted`);
          }
        }
        workOrder = await tx.workOrder.create({
          data: {
            tenantId,
            workOrderNumber,
            serviceRequestId: quotation.serviceRequestId ?? null,
            conversionReason: `Converted from quotation ${quotation.quotationNumber} rev ${quotation.revision}`,
            customerId: quotation.customerId,
            propertyId: quotation.propertyId,
            unit: quotation.unit,
            categoryId: quotation.categoryId,
            serviceId: quotation.serviceId,
            workOrderType: body.workOrderType,
            jobDescription: body.jobDescription || quotation.notesCustomer || `Work approved in quotation ${quotation.quotationNumber} rev ${quotation.revision}`,
            priority: quotation.priority,
            plannedStartDate: body.plannedStartDate ? new Date(body.plannedStartDate) : quotation.scheduledFor,
            plannedCompletionDate: body.plannedCompletionDate ? new Date(body.plannedCompletionDate) : null,
            quotationId: quotation.id,
            approvalReference: `${quotation.quotationNumber} rev ${quotation.revision}`,
            approvedBy: quotation.decisionRecordedBy,
            approvalDate: quotation.customerDecisionAt,
            createdBy: req.user!.id,
            updatedBy: req.user!.id,
          },
        });
        // request flip in the SAME transaction (PART 03 §13 rule 3)
        if (quotation.serviceRequestId) {
          const request = await tx.serviceRequest.findUnique({ where: { id: quotation.serviceRequestId } });
          if (request && request.status === "APPROVED_FOR_EXECUTION") {
            await tx.serviceRequest.update({
              where: { id: request.id },
              data: { status: "CONVERTED_TO_WORK_ORDER", statusReason: `Converted to ${workOrderNumber}`, updatedBy: req.user!.id },
            });
          }
        }
      }

      const updated = await tx.quotation.update({
        where: { id: quotation.id },
        data: { status: "CONVERTED_TO_WORK_ORDER", workOrderId: workOrder.id, updatedBy: req.user!.id },
      });
      await tx.quotationEvent.create({
        data: {
          tenantId,
          quotationId: quotation.id,
          type: "QUOTATION_CONVERTED",
          userId: req.user!.id,
          metadata: { workOrderId: workOrder.id, workOrderNumber: workOrder.workOrderNumber },
        },
      });
      return { quotation: updated, workOrder };
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "quotations",
      action: "QUOTATION_CONVERTED",
      entityType: "Quotation",
      entityId: result.quotation.id,
      before: { status: "CUSTOMER_APPROVED" },
      after: {
        status: result.quotation.status,
        workOrderId: result.workOrder.id,
        workOrderNumber: result.workOrder.workOrderNumber,
        approvalReference: result.workOrder.approvalReference,
      },
      ...requestMeta(req),
    });

    reply.status(201);
    return result;
  });

  // ================= Customer-safe print payload =================
  // NEVER contains internalCost, notesInternal, override reasons or
  // internal-approval data (PART 04 §14).
  app.get<{ Params: { id: string } }>("/:id/print", { preHandler: [app.requirePermission("quotations.export")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const quotation = await app.prisma.quotation.findFirst({
      where: { id: req.params.id, tenantId, deletedAt: null },
      include: {
        customer: { select: { firstName: true, lastName: true, companyName: true, nameEn: true, primaryPhone: true, email: true } },
        property: { select: { name: true, compound: true, zone: true, unitNumber: true, address: true } },
        category: { select: { nameEn: true, nameAr: true } },
        service: { select: { nameEn: true, nameAr: true } },
        lines: { orderBy: { sortOrder: "asc" }, select: { id: true, lineType: true, description: true, quantity: true, unitPrice: true, lineTotal: true, taxRate: true, priceSnapshot: true, sortOrder: true } },
      },
    });
    if (!quotation) throw new AppError(404, "NOT_FOUND", "Quotation not found");

    const companyRows = await app.prisma.setting.findMany({ where: { tenantId, module: "company" } });
    const company: Record<string, unknown> = {};
    for (const row of companyRows) company[row.key] = row.value;

    const lines = quotation.lines.map((l) => {
      const snapshot = (l.priceSnapshot ?? {}) as Record<string, unknown>;
      const safeSnapshot = {
        priceType: snapshot.priceType ?? null,
        basePrice: snapshot.basePrice ?? null,
        minPrice: snapshot.minPrice ?? null,
        maxPrice: snapshot.maxPrice ?? null,
        technicianFinalPrice: snapshot.technicianFinalPrice ?? null,
        surchargeMatches: snapshot.surchargeMatches ?? [],
      };
      return {
        lineType: l.lineType,
        description: l.description,
        quantity: l.quantity.toString(),
        unitPrice: l.unitPrice.toString(),
        lineTotal: l.lineTotal.toString(),
        taxRate: l.taxRate ? l.taxRate.toString() : null,
        priceSnapshot: safeSnapshot,
      };
    });

    return {
      company: { nameEn: company.companyName ?? "", nameAr: company.companyNameAr ?? "", phone: company.phone ?? "", email: company.email ?? "" },
      quotationNumber: quotation.quotationNumber,
      revision: quotation.revision,
      status: quotation.status,
      validUntil: quotation.validUntil,
      issuedAt: quotation.sentAt ?? quotation.createdAt,
      warrantyDays: quotation.warrantyDays,
      notesCustomer: quotation.notesCustomer,
      terms: quotation.terms,
      priority: quotation.priority,
      scheduledFor: quotation.scheduledFor,
      currency: quotation.currency,
      customer: quotation.customer,
      property: quotation.property,
      category: quotation.category,
      service: quotation.service,
      lines,
      totals: {
        subtotal: quotation.subtotal.toString(),
        surchargeTotal: quotation.surchargeTotal.toString(),
        partsTotal: quotation.partsTotal.toString(),
        inspectionFeeTotal: quotation.inspectionFeeTotal.toString(),
        discountTotal: quotation.discountTotal.toString(),
        taxTotal: quotation.taxTotal.toString(),
        grandTotal: quotation.grandTotal.toString(),
      },
    };
  });

}
