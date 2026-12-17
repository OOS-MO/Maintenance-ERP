// ============================================================
// Pricing rules engine (PART 04 §6) - PURE, DETERMINISTIC, unit-tested.
//
// Evaluation order (documented decision D12, PART04_PRE_IMPLEMENTATION_
// REVIEW.md §4):
//   1. service price (FIXED base price, or the technician's final
//      price recorded within the RANGE bounds)
//   2. priority surcharge (explicit PricingRule rows first; then the
//      settings-derived Gouna default: urgentPercent on urgent
//      priorities, same-day only when sameDayOnly)
//   3. time-window surcharge (explicit rules first; then settings
//      defaults: evening / Friday / holiday)
//   4. per-rule cap, then the global settings cap
//   5. discount, tax display - applied by the caller (money.ts)
//
// Explicit rule rows never stack with the settings default of the
// same type (the configured rule wins). Multiple explicit rules of
// the same type stack per the rule's stacking policy (SUM adds the
// percents, MAX keeps the largest). All day/time boundaries are
// evaluated in the company timezone.
// ============================================================
import type { SurchargesSettings } from "../../services/settings.js";

export interface ActiveRule {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string | null;
  type: "PRIORITY_SURCHARGE" | "TIME_WINDOW_SURCHARGE" | "CATEGORY_MULTIPLIER" | "CUSTOMER_SURCHARGE";
  condition: unknown;
  adjustmentType: "PERCENT" | "FIXED";
  value: number;
  appliesTo: "SERVICE_TOTAL" | "PARTS" | "LINE";
  stacking: "SUM" | "MAX";
  capPercent: number | null;
}

export interface RuleContext {
  priority: string;
  /** the instant the job is (or will be) executed/priced for */
  at: Date;
  timezone: string;
  categoryId: string | null;
  compoundId: string | null;
  customerId: string | null;
  /** settings defaults (Gouna plan, configurable) */
  defaults: SurchargesSettings;
}

export interface SurchargeMatch {
  ruleId: string | null; // null = settings-derived default
  code: string;
  nameEn: string;
  nameAr: string | null;
  type: ActiveRule["type"];
  percent: number;
  /** fixed-amount rules carry the amount, percent rules carry null */
  fixedAmount: number | null;
  appliesTo: ActiveRule["appliesTo"];
  stacking: "SUM" | "MAX";
}

export interface SurchargeResult {
  matches: SurchargeMatch[];
  totalPercent: number;
  cappedBy: string | null;
}

// ------------------------- Zod-validated condition shape -------------------------

export interface RuleCondition {
  priorities?: string[];
  dayOfWeek?: number[]; // ISO weekday 1..7 (Mon..Sun)
  timeFrom?: string; // "HH:MM" in company timezone
  timeTo?: string;
  holidayOnly?: boolean;
  categoryIds?: string[];
  compoundIds?: string[];
  customerIds?: string[];
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Lenient condition reader: unknown/invalid fields are ignored
 * (validation happened at write time via Zod; this keeps evaluation
 * total and deterministic even on legacy rows). */
function readCondition(rule: ActiveRule): RuleCondition {
  if (!isPlainObject(rule.condition)) return {};
  const c = rule.condition;
  const arr = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.filter((x) => typeof x === "string") : undefined);
  return {
    priorities: arr(c.priorities),
    dayOfWeek: Array.isArray(c.dayOfWeek) ? c.dayOfWeek.filter((x) => typeof x === "number") : undefined,
    timeFrom: typeof c.timeFrom === "string" ? c.timeFrom : undefined,
    timeTo: typeof c.timeTo === "string" ? c.timeTo : undefined,
    holidayOnly: typeof c.holidayOnly === "boolean" ? c.holidayOnly : undefined,
    categoryIds: arr(c.categoryIds),
    compoundIds: arr(c.compoundIds),
    customerIds: arr(c.customerIds),
  };
}

// ------------------------- Company-timezone calendar helpers -------------------------

/** Local calendar facts for `at` in `timezone`. Pure. */
export function localCalendar(at: Date, timezone: string): {
  isoDay: number; // 1..7 Mon..Sun
  date: string; // yyyy-mm-dd
  minutes: number; // minutes since local midnight
} {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    weekday: "short",
  });
  const parts = fmt.formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const year = get("year");
  const month = get("month");
  const day = get("day");
  const hour = get("hour");
  const minute = get("minute");
  const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const isoDay = weekdays.findIndex((w) => w === get("weekday")) + 1 || 1;
  const minutes = (Number(hour) % 24) * 60 + Number(minute);
  return { isoDay, date: `${year}-${month}-${day}`, minutes };
}

function hhmmToMinutes(v: string): number {
  const [h, m] = v.split(":").map(Number);
  return h * 60 + m;
}

/** Same LOCAL calendar day in the company timezone. Pure. */
export function isSameLocalDay(a: Date, b: Date, timezone: string): boolean {
  return localCalendar(a, timezone).date === localCalendar(b, timezone).date;
}

// ------------------------- Rule matching -------------------------

function ruleApplies(rule: ActiveRule, ctx: RuleContext): boolean {
  const c = readCondition(rule);
  const cal = localCalendar(ctx.at, ctx.timezone);
  const holiday = ctx.defaults.holidays.includes(cal.date);

  if (c.priorities && !c.priorities.includes(ctx.priority)) return false;
  if (c.dayOfWeek && !c.dayOfWeek.includes(cal.isoDay)) return false;
  if (c.holidayOnly && !holiday) return false;
  if (c.timeFrom && cal.minutes < hhmmToMinutes(c.timeFrom)) return false;
  if (c.timeTo && cal.minutes > hhmmToMinutes(c.timeTo)) return false;
  if (c.categoryIds && (!ctx.categoryId || !c.categoryIds.includes(ctx.categoryId))) return false;
  if (c.compoundIds && (!ctx.compoundId || !c.compoundIds.includes(ctx.compoundId))) return false;
  if (c.customerIds && (!ctx.customerId || !c.customerIds.includes(ctx.customerId))) return false;
  return true;
}

function matchOf(rule: ActiveRule): SurchargeMatch {
  return {
    ruleId: rule.id,
    code: rule.code,
    nameEn: rule.nameEn,
    nameAr: rule.nameAr,
    type: rule.type,
    percent: rule.adjustmentType === "PERCENT" ? rule.value : 0,
    fixedAmount: rule.adjustmentType === "FIXED" ? rule.value : null,
    appliesTo: rule.appliesTo,
    stacking: rule.stacking,
  };
}

/**
 * Pure surcharge evaluation. `rules` must already be filtered to the
 * tenant's ACTIVE rows within their effective period.
 */
export function evaluateSurcharges(rules: ActiveRule[], ctx: RuleContext): SurchargeResult {
  const matches: SurchargeMatch[] = [];

  // ---- explicit rules by type ----
  const byType = new Map<ActiveRule["type"], SurchargeMatch[]>();
  for (const rule of rules) {
    if (!ruleApplies(rule, ctx)) continue;
    const bucket = byType.get(rule.type) ?? [];
    bucket.push(matchOf(rule));
    byType.set(rule.type, bucket);
  }

  // Priority surcharge: explicit rules, else the settings default
  const priorityMatches = byType.get("PRIORITY_SURCHARGE") ?? [];
  if (priorityMatches.length === 0 && ctx.defaults.urgentPercent > 0 && (ctx.defaults.urgentPriorities as string[]).includes(ctx.priority)) {
    const sameDay = !ctx.defaults.sameDayOnly || isSameLocalDay(ctx.at, new Date(), ctx.timezone);
    if (sameDay) {
      priorityMatches.push({
        ruleId: null,
        code: "URGENT_SAME_DAY",
        nameEn: "Urgent same-day visit",
        nameAr: "زيارة عاجلة في نفس اليوم",
        type: "PRIORITY_SURCHARGE",
        percent: ctx.defaults.urgentPercent,
        fixedAmount: null,
        appliesTo: "SERVICE_TOTAL",
        stacking: "SUM",
      });
    }
  }
  matches.push(...priorityMatches);

  // Time-window surcharge: explicit rules, else the settings defaults
  const timeMatches = byType.get("TIME_WINDOW_SURCHARGE") ?? [];
  if (timeMatches.length === 0) {
    const cal = localCalendar(ctx.at, ctx.timezone);
    const holiday = ctx.defaults.holidays.includes(cal.date);
    const addDefault = (code: string, en: string, ar: string, percent: number) => {
      if (percent > 0) {
        timeMatches.push({
          ruleId: null,
          code,
          nameEn: en,
          nameAr: ar,
          type: "TIME_WINDOW_SURCHARGE",
          percent,
          fixedAmount: null,
          appliesTo: "SERVICE_TOTAL",
          stacking: "MAX",
        });
      }
    };
    if (holiday) addDefault("HOLIDAY", "Holiday", "عطلة رسمية", ctx.defaults.holidayPercent);
    if (cal.isoDay === 5) addDefault("FRIDAY", "Friday", "جمعة", ctx.defaults.fridayPercent);
    if (cal.minutes >= hhmmToMinutes(ctx.defaults.eveningFrom) && cal.minutes <= hhmmToMinutes(ctx.defaults.eveningTo)) {
      addDefault("EVENING", "Evening hours", "ساعات مسائية", ctx.defaults.eveningPercent);
    }
  }
  matches.push(...timeMatches);

  // Category multiplier / customer surcharge: explicit rows only
  matches.push(...(byType.get("CATEGORY_MULTIPLIER") ?? []));
  matches.push(...(byType.get("CUSTOMER_SURCHARGE") ?? []));

  // ---- combine percent surcharges per stacking policy ----
  // (fixed-amount rules pass through as their own lines; percent rules
  // are combined per stacking group into the total percent)
  const totalPercent = combinePercents(matches);

  // ---- caps: smallest per-rule cap of the matched rules, then the
  // global settings cap (decision D12) ----
  let cappedBy: string | null = null;
  let capped = totalPercent;
  const ruleCaps = matches.filter((m) => m.ruleId !== null).map((m) => rules.find((r) => r.id === m.ruleId)?.capPercent ?? null);
  const smallestRuleCap = ruleCaps.filter((c): c is number => c !== null).sort((a, b) => a - b)[0];
  if (smallestRuleCap !== undefined && capped > smallestRuleCap) {
    capped = smallestRuleCap;
    cappedBy = "RULE_CAP";
  }
  if (ctx.defaults.capPercent !== null && capped > ctx.defaults.capPercent) {
    capped = ctx.defaults.capPercent;
    cappedBy = "SETTINGS_CAP";
  }

  return { matches, totalPercent: capped, cappedBy };
}

/** Combine the percent surcharges: within the same stacking group
 * every rule contributes; SUM adds percents, MAX keeps the largest.
 * (Documented: stacking is evaluated per match; the default SUM group
 * accumulates, MAX rules never exceed their own value.) */
export function combinePercents(matches: SurchargeMatch[]): number {
  let total = 0;
  for (const m of matches) {
    if (m.fixedAmount !== null || m.percent === 0) continue;
    if (m.stacking === "MAX") {
      total = Math.max(total, m.percent);
    } else {
      total += m.percent;
    }
  }
  return total;
}
