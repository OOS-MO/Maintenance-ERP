// ============================================================
// Commercial module - shared rules (PART 04)
//
// - Quotation status transition map (same server-side pattern as
//   PART 03 REQUEST_TRANSITIONS / WORK_ORDER_TRANSITIONS)
// - Price resolution service: resolveServicePrice() returns an
//   immutable SNAPSHOT that is copied into the quotation line -
//   quotations never read live prices after creation (§5)
// - Transaction-scoped advisory locks (overlap prevention D2,
//   revision safety D6)
// ============================================================
import type { Prisma, PrismaClient } from "@prisma/client";
import { AppError } from "../../plugins/errors.js";
import { getCurrencySettings, getLocalizationSettings, getPricingSettings, type SurchargesSettings } from "../../services/settings.js";
import { D, dec, type Decimal } from "./money.js";
import { evaluateSurcharges, localCalendar, type ActiveRule } from "./rules-engine.js";

// ------------------------- Quotation status machine -------------------------

export type QuotationStatus =
  | "DRAFT"
  | "PENDING_INTERNAL_APPROVAL"
  | "READY_TO_SEND"
  | "SENT"
  | "CUSTOMER_APPROVED"
  | "CUSTOMER_REJECTED"
  | "EXPIRED"
  | "CANCELLED"
  | "SUPERSEDED"
  | "CONVERTED_TO_WORK_ORDER";

export interface QuotationTransition {
  to: QuotationStatus;
  permission: string;
  action: string;
  requiresReason?: boolean;
}

/** Server-enforced status machine (PART 04 §8). Anything not in the
 * map is rejected. Note: DRAFT → READY_TO_SEND is the "internal
 * approval NOT required" path taken by submit-internal itself. */
export const QUOTATION_TRANSITIONS: Record<QuotationStatus, QuotationTransition[]> = {
  DRAFT: [
    { to: "PENDING_INTERNAL_APPROVAL", permission: "quotations.submit_internal", action: "QUOTATION_SUBMITTED_INTERNAL" },
    { to: "READY_TO_SEND", permission: "quotations.submit_internal", action: "QUOTATION_INTERNAL_NOT_REQUIRED" },
    { to: "CANCELLED", permission: "quotations.cancel", action: "QUOTATION_CANCELLED", requiresReason: true },
  ],
  PENDING_INTERNAL_APPROVAL: [
    { to: "READY_TO_SEND", permission: "quotations.approve_internal", action: "QUOTATION_INTERNAL_APPROVED" },
    { to: "DRAFT", permission: "quotations.approve_internal", action: "QUOTATION_INTERNAL_REJECTED", requiresReason: true },
    { to: "CANCELLED", permission: "quotations.cancel", action: "QUOTATION_CANCELLED", requiresReason: true },
  ],
  READY_TO_SEND: [
    { to: "SENT", permission: "quotations.send", action: "QUOTATION_SENT" },
    { to: "CANCELLED", permission: "quotations.cancel", action: "QUOTATION_CANCELLED", requiresReason: true },
    // lazy expiry on transition
    { to: "EXPIRED", permission: "quotations.update", action: "QUOTATION_EXPIRED" },
  ],
  SENT: [
    { to: "CUSTOMER_APPROVED", permission: "quotations.customer_decision.record", action: "QUOTATION_CUSTOMER_APPROVED" },
    { to: "CUSTOMER_REJECTED", permission: "quotations.customer_decision.record", action: "QUOTATION_CUSTOMER_REJECTED", requiresReason: true },
    { to: "EXPIRED", permission: "quotations.update", action: "QUOTATION_EXPIRED" },
    { to: "CANCELLED", permission: "quotations.cancel", action: "QUOTATION_CANCELLED", requiresReason: true },
    { to: "SUPERSEDED", permission: "quotations.revise", action: "QUOTATION_SUPERSEDED" },
  ],
  CUSTOMER_APPROVED: [
    { to: "CONVERTED_TO_WORK_ORDER", permission: "quotations.convert", action: "QUOTATION_CONVERTED" },
    { to: "SUPERSEDED", permission: "quotations.revise", action: "QUOTATION_SUPERSEDED" },
    { to: "CANCELLED", permission: "quotations.cancel", action: "QUOTATION_CANCELLED", requiresReason: true },
  ],
  CUSTOMER_REJECTED: [
    { to: "SUPERSEDED", permission: "quotations.revise", action: "QUOTATION_SUPERSEDED" },
    { to: "CANCELLED", permission: "quotations.cancel", action: "QUOTATION_CANCELLED", requiresReason: true },
  ],
  EXPIRED: [{ to: "SUPERSEDED", permission: "quotations.revise", action: "QUOTATION_SUPERSEDED" }],
  CANCELLED: [],
  SUPERSEDED: [],
  CONVERTED_TO_WORK_ORDER: [],
};

export function findQuotationTransition(from: QuotationStatus, to: QuotationStatus): QuotationTransition | null {
  return QUOTATION_TRANSITIONS[from].find((t) => t.to === to) ?? null;
}

/** Statuses in which the quotation body/lines may be edited (§8):
 * after SENT the quotation is immutable - changes create a revision. */
export const QUOTATION_EDITABLE_STATUSES = new Set<QuotationStatus>(["DRAFT", "PENDING_INTERNAL_APPROVAL"]);

/** Lazy expiry (§8): evaluated on read and on every transition. */
export function isExpiredQuotation(q: { status: string; validUntil: Date }): boolean {
  if (["EXPIRED", "CANCELLED", "SUPERSEDED", "CONVERTED_TO_WORK_ORDER", "CUSTOMER_APPROVED", "CUSTOMER_REJECTED"].includes(q.status)) {
    return false; // terminal states keep their historical meaning
  }
  return q.validUntil.getTime() <= Date.now();
}

// ------------------------- Advisory locks (D2/D6) -------------------------

export async function lockTenantKey(tx: Prisma.TransactionClient, key: string) {
  await tx.$queryRaw`SELECT 1 AS ok FROM pg_advisory_xact_lock(hashtext(${key}::text)::bigint)`;
}

/** Lock the (tenant, service) price-period space (overlap prevention). */
export const priceLockKey = (tenantId: string, serviceId: string) => `price:${tenantId}:${serviceId}`;

/** Lock a quotation number for revision increments (D6). */
export const quotationLockKey = (tenantId: string, quotationNumber: string) => `quotation:${tenantId}:${quotationNumber}`;

/** Lock a single quotation for conversion (duplicate-conversion guard). */
export const quotationConvertLockKey = (tenantId: string, quotationId: string) => `quotation-convert:${tenantId}:${quotationId}`;

/** Lock one inspection fee for one-time deduction (§7). */
export const feeDeductLockKey = (tenantId: string, feeId: string) => `fee-deduct:${tenantId}:${feeId}`;

// ------------------------- Fetch helpers -------------------------

export async function assertQuotation(prisma: PrismaClient | Prisma.TransactionClient, tenantId: string, id: string) {
  const quotation = await prisma.quotation.findFirst({ where: { id, tenantId, deletedAt: null } });
  if (!quotation) throw new AppError(404, "NOT_FOUND", "Quotation not found");
  return quotation;
}

/** The live commercial document of a work order (§9): either the WO was
 * created from a quotation (WorkOrder.quotationId, set at conversion)
 * or a quotation was linked to an existing WO (Quotation.workOrderId,
 * e.g. the emergency exception). Superseded / cancelled / expired
 * revisions never gate execution - the ACTIVE revision governs. */
export async function findBillableQuotation(
  prisma: PrismaClient | Prisma.TransactionClient,
  tenantId: string,
  wo: { id: string; quotationId: string | null }
) {
  if (wo.quotationId) {
    return prisma.quotation.findFirst({
      where: { id: wo.quotationId, tenantId, deletedAt: null, status: { notIn: ["CANCELLED", "SUPERSEDED", "EXPIRED"] } },
    });
  }
  return prisma.quotation.findFirst({
    where: { tenantId, workOrderId: wo.id, deletedAt: null, status: { notIn: ["CANCELLED", "SUPERSEDED", "EXPIRED"] } },
    orderBy: { revision: "desc" },
  });
}

export async function assertInspectionFee(prisma: PrismaClient | Prisma.TransactionClient, tenantId: string, id: string) {
  const fee = await prisma.inspectionFee.findFirst({ where: { id, tenantId } });
  if (!fee) throw new AppError(404, "NOT_FOUND", "Inspection fee not found");
  return fee;
}

// ------------------------- Price resolution (§5) -------------------------

export interface PriceSnapshot {
  serviceId: string;
  serviceCode: string;
  serviceNameEn: string;
  priceListId: string;
  priceType: "FIXED" | "RANGE" | "ON_INSPECTION" | "NOT_PRICED";
  basePrice: string | null;
  minPrice: string | null;
  maxPrice: string | null;
  warrantyDays: number | null;
  includesVat: boolean;
  currency: string;
  resolvedAt: string;
  resolvedAtLocal: string;
  timezone: string;
  priority: string;
  scheduledFor: string | null;
  technicianFinalPrice: string | null;
  priceOverride: boolean;
  overrideReason: string | null;
  surchargePercent: number;
  surchargeMatches: Array<{ code: string; nameEn: string; nameAr: string | null; percent: number; type: string }>;
  surchargeAmount: string;
  finalUnitPrice: string;
  pricedUrgent: boolean;
}

export interface ResolvedPrice {
  snapshot: PriceSnapshot;
  /** effective unit price before discount (Decimal) */
  unitPrice: Decimal;
  pricedUrgent: boolean;
}

/**
 * Resolve the effective price of a service at a moment in time, in the
 * company timezone, for the given priority and planned window, and
 * return an immutable SNAPSHOT (all inputs + rule results + final
 * amounts) that the caller copies into the quotation line (§5).
 * Quotations never read live prices after creation.
 */
export async function resolveServicePrice(
  prisma: PrismaClient | Prisma.TransactionClient,
  tenantId: string,
  serviceId: string,
  options: {
    priority: string;
    scheduledFor?: Date | null;
    at?: Date;
    /** the technician's communicated final price (RANGE services) */
    technicianFinalPrice?: string | null;
    /** override data validated by the caller (permission + reason) */
    priceOverride?: boolean;
    overrideReason?: string | null;
  }
): Promise<ResolvedPrice> {
  const at = options.at ?? new Date();
  const service = await prisma.service.findFirst({
    where: { id: serviceId, tenantId },
    include: { category: { select: { id: true, code: true } } },
  });
  if (!service) throw new AppError(400, "INVALID_REFERENCE", "Service does not exist in this tenant");

  const [localization, pricing] = await Promise.all([
    getLocalizationSettingsFor(prisma, tenantId),
    getPricingSettingsFor(prisma, tenantId),
  ]);
  const timezone = localization.timezone;

  const price = await prisma.servicePrice.findFirst({
    where: {
      tenantId,
      serviceId,
      status: "ACTIVE",
      effectiveFrom: { lte: at },
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: at } }],
    },
    orderBy: { effectiveFrom: "desc" },
  });

  const cal = localCalendar(at, timezone);
  const localStamp = `${cal.date}`;

  if (!price) {
    throw new AppError(409, "PRICE_NOT_CONFIGURED", `No active price is configured for service ${service.code} - fill the price list first (PART 04 §4: prices are blanks to be filled by the owner)`);
  }

  // ---- surcharges (rules first, settings defaults otherwise) ----
  const ruleRows = await prisma.pricingRule.findMany({
    where: {
      tenantId,
      status: "ACTIVE",
      effectiveFrom: { lte: at },
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: at } }],
    },
    orderBy: { createdAt: "asc" },
  });
  const activeRules: ActiveRule[] = ruleRows.map((r) => ({
    id: r.id,
    code: r.code,
    nameEn: r.nameEn,
    nameAr: r.nameAr,
    type: r.type,
    condition: r.condition,
    adjustmentType: r.adjustmentType,
    value: r.value.toNumber(),
    appliesTo: r.appliesTo,
    stacking: r.stacking,
    capPercent: r.capPercent ? r.capPercent.toNumber() : null,
  }));

  const surcharges = evaluateSurcharges(activeRules, {
    priority: options.priority,
    at: options.scheduledFor ?? at,
    timezone,
    categoryId: service.categoryId,
    compoundId: null,
    customerId: null,
    defaults: pricing.surcharges,
  });

  // ---- base unit price from the price list ----
  let unitPrice: Decimal;
  let finalPrice: string | null = null;
  const base = price.basePrice ? dec(price.basePrice) : null;
  const min = price.minPrice ? dec(price.minPrice) : null;
  const max = price.maxPrice ? dec(price.maxPrice) : null;

  if (price.priceType === "FIXED") {
    unitPrice = base ?? new D(0);
  } else if (price.priceType === "RANGE") {
    const tech = options.technicianFinalPrice !== undefined && options.technicianFinalPrice !== null && options.technicianFinalPrice !== ""
      ? dec(options.technicianFinalPrice)
      : null;
    if (tech === null) {
      throw new AppError(400, "TECHNICIAN_PRICE_REQUIRED", "This service has a price range - record the technician's final price within the range");
    }
    if (min && tech.lessThan(min) || max && tech.greaterThan(max)) {
      if (options.priceOverride) {
        unitPrice = tech; // caller validated permission + reason
      } else {
        throw new AppError(
          409,
          "PRICE_OUT_OF_RANGE",
          `The technician's final price is outside the published range [${min ?? "−∞"}, ${max ?? "∞"}] - a user holding quotations.price.override must supply a reason`
        );
      }
    } else {
      unitPrice = tech;
    }
    finalPrice = unitPrice.toString();
  } else if (price.priceType === "ON_INSPECTION") {
    // price determined on site; the coordinator types the final line
    unitPrice = new D(0);
    finalPrice = null;
  } else {
    throw new AppError(409, "PRICE_NOT_CONFIGURED", `Service ${service.code} is marked NOT_PRICED - it cannot be quoted yet`);
  }

  // ---- surcharge amount (percent of the service price) ----
  let surchargeAmount = new D(0);
  for (const m of surcharges.matches) {
    if (m.fixedAmount !== null) surchargeAmount = surchargeAmount.plus(dec(m.fixedAmount));
  }
  if (surcharges.totalPercent > 0) {
    surchargeAmount = surchargeAmount.plus(unitPrice.times(surcharges.totalPercent).div(100));
  }
  surchargeAmount = surchargeAmount.toDecimalPlaces(2, D.ROUND_HALF_UP);

  const finalUnitPrice = unitPrice.plus(surchargeAmount).toDecimalPlaces(2, D.ROUND_HALF_UP);
  const pricedUrgent =
    surcharges.matches.some((m) => m.type === "PRIORITY_SURCHARGE") ||
    (pricing.surcharges.urgentPriorities as string[]).includes(options.priority);

  const snapshot: PriceSnapshot = {
    serviceId: service.id,
    serviceCode: service.code,
    serviceNameEn: service.nameEn,
    priceListId: price.id,
    priceType: price.priceType,
    basePrice: price.basePrice ? price.basePrice.toString() : null,
    minPrice: price.minPrice ? price.minPrice.toString() : null,
    maxPrice: price.maxPrice ? price.maxPrice.toString() : null,
    warrantyDays: price.warrantyDays,
    includesVat: price.includesVat,
    currency: price.currency,
    resolvedAt: at.toISOString(),
    resolvedAtLocal: localStamp,
    timezone,
    priority: options.priority,
    scheduledFor: options.scheduledFor ? options.scheduledFor.toISOString() : null,
    technicianFinalPrice: finalPrice,
    priceOverride: options.priceOverride ?? false,
    overrideReason: options.overrideReason ?? null,
    surchargePercent: surcharges.totalPercent,
    surchargeMatches: surcharges.matches.map((m) => ({ code: m.code, nameEn: m.nameEn, nameAr: m.nameAr, percent: m.percent, type: m.type })),
    surchargeAmount: surchargeAmount.toString(),
    finalUnitPrice: finalUnitPrice.toString(),
    pricedUrgent,
  };

  return { snapshot, unitPrice: finalUnitPrice, pricedUrgent };
}

// settings readers that accept a transaction client (the shared
// service reads through FastifyInstance only)
async function getLocalizationSettingsFor(prisma: PrismaClient | Prisma.TransactionClient, tenantId: string) {
  const rows = await prisma.setting.findMany({ where: { tenantId, module: "localization" } });
  const raw: Record<string, unknown> = {};
  for (const row of rows) raw[row.key] = row.value;
  const tz = typeof raw.timezone === "string" ? raw.timezone : "Africa/Cairo";
  return { timezone: tz };
}

async function getPricingSettingsFor(prisma: PrismaClient | Prisma.TransactionClient, tenantId: string) {
  const rows = await prisma.setting.findMany({ where: { tenantId, module: "pricing" } });
  const raw: Record<string, unknown> = {};
  for (const row of rows) raw[row.key] = row.value;
  // fall back to the same documented defaults as getPricingSettings
  const surcharges =
    (raw.surcharges as {
      urgentPercent: number;
      urgentPriorities: string[];
      sameDayOnly: boolean;
      eveningPercent: number;
      eveningFrom: string;
      eveningTo: string;
      fridayPercent: number;
      holidayPercent: number;
      holidays: string[];
      capPercent: number | null;
    } | undefined) ??
    {
      urgentPercent: 30,
      urgentPriorities: ["URGENT"] as SurchargesSettings["urgentPriorities"],
      sameDayOnly: true,
      eveningPercent: 0,
      eveningFrom: "18:00",
      eveningTo: "23:59",
      fridayPercent: 0,
      holidayPercent: 0,
      holidays: [] as string[],
      capPercent: null,
    };
  return { surcharges: surcharges as SurchargesSettings };
}

/** Inspection-fee amount for a service/category, or null = not configured. */
export async function resolveFeeAmount(
  prisma: PrismaClient | Prisma.TransactionClient,
  tenantId: string,
  serviceId: string | null,
  categoryId: string
): Promise<{ amount: Decimal | null; currency: string }> {
  const settings = await getPricingSettingsFor(prisma, tenantId);
  const rows = await prisma.setting.findMany({ where: { tenantId, module: "pricing" } });
  const raw: Record<string, unknown> = {};
  for (const row of rows) raw[row.key] = row.value;
  const fees = (raw.inspectionFees as { defaultAmount: number | null; byCategory: Record<string, number>; byService: Record<string, number>; currency: string } | undefined) ?? {
    defaultAmount: null,
    byCategory: {},
    byService: {},
    currency: "EGP",
  };
  void settings;
  const amount = resolveInspectionFeeAmountFromRaw(fees, serviceId, categoryId);
  return { amount: amount === null ? null : dec(amount), currency: fees.currency };
}

function resolveInspectionFeeAmountFromRaw(
  fees: { defaultAmount: number | null; byCategory: Record<string, number>; byService: Record<string, number> },
  serviceId: string | null,
  categoryId: string
): number | null {
  if (serviceId && serviceId in fees.byService) return fees.byService[serviceId];
  if (categoryId in fees.byCategory) return fees.byCategory[categoryId];
  return fees.defaultAmount;
}

/** Load pricing settings through the standard service (non-transaction
 * callers) - re-exported for routes. */
export { getPricingSettings, getCurrencySettings, getLocalizationSettings };

export type { Prisma };
