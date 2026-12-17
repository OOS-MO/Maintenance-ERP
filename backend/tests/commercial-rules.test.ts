// ============================================================
// PART 04 - pure unit tests: rules engine (§6), money helpers (§8,
// §12) and timezone-aware numbering periods (T7).
// These exercise pure functions; HTTP + database suites live in
// pricing.test.ts / quotations.test.ts / part04-*.test.ts.
// ============================================================
import { describe, it, expect } from "vitest";
import { D, dec, roundMoney, computeQuotationTotals, discountPercentOf } from "../src/modules/commercial/money.js";
import { evaluateSurcharges, combinePercents, localCalendar, isSameLocalDay, type ActiveRule, type RuleContext } from "../src/modules/commercial/rules-engine.js";
import { resetPeriod } from "../src/services/numbering.js";

const CAIRO = "Africa/Cairo";
const TOKYO = "Asia/Tokyo"; // UTC+9: boundaries differ clearly from UTC

function ctx(overrides: Partial<RuleContext> = {}): RuleContext {
  return {
    priority: "NORMAL",
    at: new Date("2026-07-15T12:00:00Z"), // Wednesday
    timezone: CAIRO,
    categoryId: "cat-1",
    compoundId: null,
    customerId: null,
    defaults: {
      urgentPercent: 30,
      urgentPriorities: ["URGENT"],
      sameDayOnly: true,
      eveningPercent: 0,
      eveningFrom: "18:00",
      eveningTo: "23:59",
      fridayPercent: 0,
      holidayPercent: 0,
      holidays: [],
      capPercent: null,
    },
    ...overrides,
  };
}

describe("rules engine (PART 04 §6)", () => {
  it("zero-rule case: no surcharges without rules and no matching defaults", () => {
    const result = evaluateSurcharges([], ctx());
    expect(result.totalPercent).toBe(0);
    expect(result.matches).toHaveLength(0);
  });

  it("settings default: urgent priority applies +30% (configured value, not a constant)", () => {
    const result = evaluateSurcharges([], ctx({ priority: "URGENT", at: new Date() }));
    expect(result.totalPercent).toBe(30);
    expect(result.matches[0].code).toBe("URGENT_SAME_DAY");
    expect(result.matches[0].ruleId).toBeNull(); // settings-derived
  });

  it("urgent same-day default is skipped when scheduled for a future day (sameDayOnly)", () => {
    const result = evaluateSurcharges([], ctx({ priority: "URGENT", at: new Date(Date.now() + 5 * 86_400_000) }));
    expect(result.totalPercent).toBe(0);
  });

  it("explicit priority rules win over the settings default and stack by SUM", () => {
    const rules: ActiveRule[] = [
      {
        id: "r1", code: "EMERGENCY_FEE", nameEn: "Emergency", nameAr: null, type: "PRIORITY_SURCHARGE",
        condition: { priorities: ["EMERGENCY"] }, adjustmentType: "PERCENT", value: 25, appliesTo: "SERVICE_TOTAL", stacking: "SUM", capPercent: null,
      },
      {
        id: "r2", code: "EMERGENCY_FEE_2", nameEn: "Emergency 2", nameAr: null, type: "PRIORITY_SURCHARGE",
        condition: { priorities: ["EMERGENCY"] }, adjustmentType: "PERCENT", value: 15, appliesTo: "SERVICE_TOTAL", stacking: "SUM", capPercent: null,
      },
    ];
    const result = evaluateSurcharges(rules, ctx({ priority: "EMERGENCY" }));
    expect(result.totalPercent).toBe(40); // 25 + 15, SUM stacking
    expect(result.matches).toHaveLength(2);
  });

  it("MAX stacking keeps only the largest percent", () => {
    const rules: ActiveRule[] = [
      {
        id: "r1", code: "EVE_A", nameEn: "A", nameAr: null, type: "TIME_WINDOW_SURCHARGE",
        condition: { timeFrom: "00:00", timeTo: "23:59" }, adjustmentType: "PERCENT", value: 20, appliesTo: "SERVICE_TOTAL", stacking: "MAX", capPercent: null,
      },
      {
        id: "r2", code: "EVE_B", nameEn: "B", nameAr: null, type: "TIME_WINDOW_SURCHARGE",
        condition: { timeFrom: "00:00", timeTo: "23:59" }, adjustmentType: "PERCENT", value: 35, appliesTo: "SERVICE_TOTAL", stacking: "MAX", capPercent: null,
      },
    ];
    const result = evaluateSurcharges(rules, ctx());
    expect(result.totalPercent).toBe(35); // MAX of 20 and 35
  });

  it("per-rule cap limits the total, then the global settings cap", () => {
    const rules: ActiveRule[] = [
      {
        id: "r1", code: "BIG", nameEn: "Big", nameAr: null, type: "PRIORITY_SURCHARGE",
        condition: { priorities: ["URGENT"] }, adjustmentType: "PERCENT", value: 50, appliesTo: "SERVICE_TOTAL", stacking: "SUM", capPercent: 10,
      },
    ];
    const cappedByRule = evaluateSurcharges(rules, ctx({ priority: "URGENT", at: new Date() }));
    expect(cappedByRule.totalPercent).toBe(10);
    expect(cappedByRule.cappedBy).toBe("RULE_CAP");

    const cappedBySettings = evaluateSurcharges([], ctx({
      priority: "URGENT",
      at: new Date(),
      defaults: { ...ctx().defaults, capPercent: 5 },
    }));
    expect(cappedBySettings.totalPercent).toBe(5);
    expect(cappedBySettings.cappedBy).toBe("SETTINGS_CAP");
  });

  it("evening / Friday / holiday settings defaults apply in the company timezone", () => {
    // 2026-07-17 is a Friday; 19:30 Cairo (16:30 UTC) is evening
    const fridayEvening = new Date("2026-07-17T16:30:00Z");
    const result = evaluateSurcharges([], ctx({
      at: fridayEvening,
      defaults: {
        urgentPercent: 0, urgentPriorities: [], sameDayOnly: true,
        eveningPercent: 10, eveningFrom: "18:00", eveningTo: "23:59",
        fridayPercent: 15, holidayPercent: 25,
        holidays: ["2026-07-20"], capPercent: null,
      },
    }));
    // evening (10) and Friday (15) are both TIME_WINDOW defaults; the
    // defaults stack with MAX semantics among themselves
    expect(result.totalPercent).toBe(15);
    const codes = result.matches.map((m) => m.code).sort();
    expect(codes).toEqual(["EVENING", "FRIDAY"]);

    const holiday = evaluateSurcharges([], ctx({
      at: new Date("2026-07-20T10:00:00Z"), // Monday but a configured holiday
      defaults: {
        urgentPercent: 0, urgentPriorities: [], sameDayOnly: true,
        eveningPercent: 0, eveningFrom: "18:00", eveningTo: "23:59",
        fridayPercent: 0, holidayPercent: 25,
        holidays: ["2026-07-20"], capPercent: null,
      },
    }));
    expect(holiday.totalPercent).toBe(25);
  });

  it("timezone boundary: the same UTC instant is evening in Tokyo but not in Cairo", () => {
    const at = new Date("2026-07-15T21:30:00Z"); // 15 Jul 21:30 UTC
    const cairo = localCalendar(at, CAIRO); // 16 Jul 00:30 EEST (UTC+3)
    const tokyo = localCalendar(at, TOKYO); // 16 Jul 06:30 JST (UTC+9)

    expect(cairo.minutes).toBe(30); // 00:30 local
    expect(tokyo.minutes).toBe(6 * 60 + 30);

    const cairoEvening = evaluateSurcharges([], ctx({
      at,
      defaults: { ...ctx().defaults, eveningPercent: 10 },
    }));
    expect(cairoEvening.totalPercent).toBe(0); // 00:30 in Cairo is NOT evening

    const tokyoEvening = evaluateSurcharges([], ctx({
      at,
      timezone: TOKYO,
      defaults: { ...ctx().defaults, eveningPercent: 10, eveningFrom: "06:00", eveningTo: "07:00" },
    }));
    expect(tokyoEvening.totalPercent).toBe(10); // 06:30 in Tokyo IS inside the window
  });

  it("isSameLocalDay compares calendar days in the configured timezone", () => {
    const a = new Date("2026-07-15T21:00:00Z"); // 16 Jul 00:00 Cairo
    const b = new Date("2026-07-16T05:00:00Z"); // 16 Jul 08:00 Cairo
    expect(isSameLocalDay(a, b, CAIRO)).toBe(true);
    expect(isSameLocalDay(a, new Date("2026-07-16T21:00:00Z"), CAIRO)).toBe(false);
  });

  it("fixed-amount rules contribute a flat surcharge, percent stays zero", () => {
    const rules: ActiveRule[] = [
      {
        id: "r1", code: "FLAT", nameEn: "Flat", nameAr: null, type: "PRIORITY_SURCHARGE",
        condition: { priorities: ["URGENT"] }, adjustmentType: "FIXED", value: 50, appliesTo: "SERVICE_TOTAL", stacking: "SUM", capPercent: null,
      },
    ];
    const result = evaluateSurcharges(rules, ctx({ priority: "URGENT" }));
    expect(result.totalPercent).toBe(0);
    expect(result.matches[0].fixedAmount).toBe(50);
  });

  it("condition clauses: dayOfWeek, categoryIds, compoundIds and customerIds all filter", () => {
    const rule: ActiveRule = {
      id: "r1", code: "VILLA_AC", nameEn: "Villa AC", nameAr: null, type: "CATEGORY_MULTIPLIER",
      condition: { dayOfWeek: [3], categoryIds: ["cat-1"], compoundIds: ["c1"], customerIds: ["cu1"] },
      adjustmentType: "PERCENT", value: 10, appliesTo: "SERVICE_TOTAL", stacking: "SUM", capPercent: null,
    };
    const c = ctx({ compoundId: "c1", customerId: "cu1" });
    expect(evaluateSurcharges([rule], c).matches).toHaveLength(1);
    expect(evaluateSurcharges([rule], { ...c, categoryId: "cat-2" }).matches).toHaveLength(0);
    expect(evaluateSurcharges([rule], { ...c, at: new Date("2026-07-16T12:00:00Z") }).matches).toHaveLength(0); // Thursday
    expect(evaluateSurcharges([rule], { ...c, compoundId: "c2" }).matches).toHaveLength(0);
    expect(evaluateSurcharges([rule], { ...c, customerId: "cu2" }).matches).toHaveLength(0);
  });
});

describe("money helpers (PART 04 §8 - Decimal, never floating point)", () => {
  it("0.1 + 0.2 style precision is exact with Decimal", () => {
    expect(dec("0.1").plus(dec("0.2")).toString()).toBe("0.3");
    expect(dec("0.1").plus(dec("0.2")).equals(dec("0.3"))).toBe(true);
  });

  it("rounds HALF_UP to 2 decimals", () => {
    expect(roundMoney(dec("10.005")).toFixed(2)).toBe("10.01");
    expect(roundMoney(dec("10.004")).toFixed(2)).toBe("10.00");
    expect(roundMoney(dec("10.015")).toFixed(2)).toBe("10.02");
    expect(roundMoney(dec("10")).toFixed(2)).toBe("10.00");
  });

  it("supports alternative rounding policies", () => {
    expect(roundMoney(dec("10.005"), "DOWN").toFixed(2)).toBe("10.00");
    expect(roundMoney(dec("10.015"), "HALF_EVEN").toFixed(2)).toBe("10.02");
    expect(roundMoney(dec("10.025"), "HALF_EVEN").toFixed(2)).toBe("10.02");
  });

  it("handles large amounts without precision loss", () => {
    const big = dec("99999999999999.99");
    expect(big.plus(dec("0.01")).toFixed(2)).toBe("100000000000000.00");
  });

  it("computes quotation totals exactly (tax informational)", () => {
    const totals = computeQuotationTotals(
      [
        { lineType: "SERVICE", lineTotal: dec("100.00"), taxRate: null },
        { lineType: "PART", lineTotal: dec("50.50"), taxRate: null },
        { lineType: "INSPECTION_FEE", lineTotal: dec("150.00"), taxRate: null },
        { lineType: "SURCHARGE", lineTotal: dec("30.00"), taxRate: null },
        { lineType: "DISCOUNT", lineTotal: dec("-150.00"), taxRate: null },
      ],
      { showTax: true, defaultTaxRate: dec("14"), rounding: "HALF_UP" }
    );
    expect(totals.subtotal.toFixed(2)).toBe("300.50");
    expect(totals.surchargeTotal.toFixed(2)).toBe("30.00");
    expect(totals.partsTotal.toFixed(2)).toBe("50.50");
    expect(totals.inspectionFeeTotal.toFixed(2)).toBe("150.00");
    expect(totals.discountTotal.toFixed(2)).toBe("150.00");
    // tax applies only to positive lines: 300.50 + 30.00 = 330.50 × 14%
    expect(totals.taxTotal.toFixed(2)).toBe("46.27");
    expect(totals.grandTotal.toFixed(2)).toBe("226.77"); // 300.50+30-150+46.27
  });

  it("tax display off -> zero tax", () => {
    const totals = computeQuotationTotals([{ lineType: "SERVICE", lineTotal: dec("100"), taxRate: null }], {
      showTax: false,
      defaultTaxRate: dec("14"),
      rounding: "HALF_UP",
    });
    expect(totals.taxTotal.toNumber()).toBe(0);
    expect(totals.grandTotal.toString()).toBe("100");
  });

  it("discount percentage is measured against subtotal + surcharges", () => {
    const pct = discountPercentOf({ subtotal: dec("100"), surchargeTotal: dec("50"), discountTotal: dec("25") });
    expect(pct.toFixed(2)).toBe("16.67");
    expect(discountPercentOf({ subtotal: dec("0"), surchargeTotal: dec("0"), discountTotal: dec("10") }).toNumber()).toBe(0);
  });
});

describe("timezone-aware numbering periods (T7, PART 04 §3)", () => {
  it("YEARLY/MONTHLY periods are computed in the configured timezone", () => {
    // 2027-01-01 00:30 Cairo == 2026-12-31 22:30 UTC: UTC would say 2026
    const cairoNewYear = new Date("2026-12-31T22:30:00.000Z");
    expect(resetPeriod("YEARLY", cairoNewYear, CAIRO)).toBe("2027");
    expect(resetPeriod("YEARLY", cairoNewYear, "UTC")).toBe("2026");
    expect(resetPeriod("MONTHLY", cairoNewYear, CAIRO)).toBe("2027-01");
    expect(resetPeriod("MONTHLY", cairoNewYear, "UTC")).toBe("2026-12");
  });

  it("Tokyo boundary differs from UTC by 9 hours", () => {
    const tokyoNewYear = new Date("2026-12-31T15:00:00.000Z"); // 2027-01-01 00:00 JST
    expect(resetPeriod("YEARLY", tokyoNewYear, TOKYO)).toBe("2027");
    expect(resetPeriod("YEARLY", tokyoNewYear, "UTC")).toBe("2026");
  });

  it("NEVER policy never resets", () => {
    expect(resetPeriod("NEVER", new Date(), CAIRO)).toBe("NEVER");
  });
});
