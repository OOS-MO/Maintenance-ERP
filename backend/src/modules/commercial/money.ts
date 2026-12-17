// ============================================================
// Money helpers for the PART 04 commercial layer.
//
// MANDATORY (PART 04 §8, §12): every monetary computation uses
// decimal arithmetic (Prisma.Decimal / decimal.js) - never floating
// point. Amounts arrive as strings and are parsed to Decimal.
// Rounding policy comes from pricing settings (HALF_UP default) and is
// applied once, at total-computation time, to 2 decimals.
// ============================================================
import { Prisma } from "@prisma/client";

export type Decimal = Prisma.Decimal;
export const D = Prisma.Decimal;

export type RoundingPolicy = "HALF_UP" | "HALF_EVEN" | "DOWN";

/** Parse a client amount (string) into Decimal - the ONLY sanctioned
 * entry point for money values from requests. */
export function dec(value: string | number | Decimal | null | undefined): Decimal {
  if (value === null || value === undefined || value === "") return new D(0);
  return new D(value);
}

export function isNonNegative(v: Decimal): boolean {
  return v.isZero() || v.isPositive();
}

/** Round to 2 decimals using the configured policy. */
export function roundMoney(value: Decimal, policy: RoundingPolicy = "HALF_UP"): Decimal {
  const mode = policy === "HALF_UP" ? D.ROUND_HALF_UP : policy === "HALF_EVEN" ? D.ROUND_HALF_EVEN : D.ROUND_DOWN;
  return value.toDecimalPlaces(2, mode);
}

/** Serialize for storage (Prisma accepts Decimal or string). */
export function money(value: Decimal): Decimal {
  return value.toDecimalPlaces(2, D.ROUND_HALF_UP);
}

// ------------------------------------------------------------
// Quotation totals (pure, unit-tested)
// ------------------------------------------------------------

export interface TotalsLine {
  lineType: string;
  lineTotal: Decimal; // signed: DISCOUNT lines are negative
  taxRate: Decimal | null; // null = quotation-level default rate
}

export interface ComputedTotals {
  subtotal: Decimal;
  surchargeTotal: Decimal;
  partsTotal: Decimal;
  inspectionFeeTotal: Decimal;
  discountTotal: Decimal;
  taxTotal: Decimal;
  grandTotal: Decimal;
}

/** Pure total computation (PART 04 §8):
 *  subtotal        = SERVICE + LABOR + OTHER + PART + INSPECTION_FEE lines
 *  surchargeTotal  = SURCHARGE lines
 *  discountTotal   = |DISCOUNT lines|
 *  taxTotal        = showTax ? Σ lineTotal × taxRate (net) : 0
 *  grandTotal      = subtotal + surchargeTotal − discountTotal + taxTotal
 * Tax is INFORMATIONAL in this PART (no tax accounts). */
export function computeQuotationTotals(
  lines: TotalsLine[],
  options: { showTax: boolean; defaultTaxRate: Decimal; rounding: RoundingPolicy }
): ComputedTotals {
  const zero = new D(0);
  let subtotal = zero;
  let surchargeTotal = zero;
  let partsTotal = zero;
  let inspectionFeeTotal = zero;
  let discountTotal = zero;
  let taxTotal = zero;

  for (const line of lines) {
    const total = line.lineTotal; // already rounded per line
    switch (line.lineType) {
      case "SERVICE":
      case "LABOR":
      case "OTHER":
        subtotal = subtotal.plus(total);
        break;
      case "PART":
        partsTotal = partsTotal.plus(total);
        subtotal = subtotal.plus(total);
        break;
      case "INSPECTION_FEE":
        inspectionFeeTotal = inspectionFeeTotal.plus(total);
        subtotal = subtotal.plus(total);
        break;
      case "SURCHARGE":
        surchargeTotal = surchargeTotal.plus(total);
        break;
      case "DISCOUNT":
        discountTotal = discountTotal.plus(total.abs());
        break;
      default:
        break;
    }
    if (options.showTax && total.isPositive()) {
      const rate = line.taxRate ?? options.defaultTaxRate;
      taxTotal = taxTotal.plus(total.times(rate).div(100));
    }
  }

  subtotal = roundMoney(subtotal, options.rounding);
  surchargeTotal = roundMoney(surchargeTotal, options.rounding);
  partsTotal = roundMoney(partsTotal, options.rounding);
  inspectionFeeTotal = roundMoney(inspectionFeeTotal, options.rounding);
  discountTotal = roundMoney(discountTotal, options.rounding);
  taxTotal = roundMoney(taxTotal, options.rounding);

  const net = subtotal.plus(surchargeTotal).minus(discountTotal);
  const grandTotal = roundMoney(net.plus(taxTotal), options.rounding);

  return { subtotal, surchargeTotal, partsTotal, inspectionFeeTotal, discountTotal, taxTotal, grandTotal };
}

/** Effective discount percentage of a quotation (0 when nothing to
 * discount against). Pure. */
export function discountPercentOf(totals: Pick<ComputedTotals, "subtotal" | "surchargeTotal" | "discountTotal">): Decimal {
  const base = totals.subtotal.plus(totals.surchargeTotal);
  if (base.isZero()) return new D(0);
  return totals.discountTotal.div(base).times(100);
}

/** Decimal-safe JSON value for Prisma Json fields. */
export function jsonSafe(value: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(
    JSON.stringify(value, (_k, v) => {
      if (v && typeof v === "object" && typeof v.toJSON === "function") return v.toJSON();
      return v;
    })
  ) as Record<string, unknown>;
}
