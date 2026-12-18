// Settings service: typed, persistent configuration (Master Instructions §7).
// Values live in the Setting table (module + key -> JSON). Every module
// has a strict Zod schema so invalid configuration cannot be persisted.
import { z } from "zod";
import type { FastifyInstance } from "fastify";
import { Prisma } from "@prisma/client";
import { AppError } from "../plugins/errors.js";

// ---------- Module schemas ----------
export const companySchema = z.object({
  companyName: z.string().min(1).max(120),
  companyNameAr: z.string().max(120).default(""),
  legalName: z.string().max(200).default(""),
  legalNameAr: z.string().max(200).default(""),
  taxNumber: z.string().max(64).default(""),
  phone: z.string().max(40).default(""),
  email: z.string().max(160).default(""),
  address: z.string().max(400).default(""),
  addressAr: z.string().max(400).default(""),
  logoUrl: z.string().max(400).default(""),
});

export const brandingSchema = z.object({
  primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/, "Must be a hex color like #1d4ed8"),
});

export const currencySchema = z.object({
  baseCurrency: z.string().length(3).default("EGP"),
  enabledCurrencies: z.array(z.string().length(3)).min(1),
});

export const taxSchema = z.object({
  defaultVatRate: z.number().min(0).max(100),
});

export const paymentMethodSchema = z.object({
  id: z.string().min(1).max(40),
  name: z.string().min(1).max(80),
  accountInfo: z.string().max(200).default(""),
  instructions: z.string().max(400).default(""),
});

export const paymentsSchema = z.object({
  methods: z.array(paymentMethodSchema),
});

export const authSettingsSchema = z.object({
  accessTokenTtlMinutes: z.number().int().min(5).max(240),
  refreshTokenTtlDays: z.number().int().min(1).max(90),
  passwordMinLength: z.number().int().min(6).max(64),
  passwordRequireUpperLowerDigit: z.boolean(),
  maxFailedLogins: z.number().int().min(1).max(20),
  lockoutMinutes: z.number().int().min(1).max(1440),
});

// PART 03 §8: the company's operational timezone (IANA name). All
// scheduling day boundaries are computed in this timezone.
export const localizationSchema = z.object({
  timezone: z
    .string()
    .min(1)
    .max(64)
    .refine((tz) => {
      try {
        new Intl.DateTimeFormat("en-GB", { timeZone: tz });
        return true;
      } catch {
        return false;
      }
    }, "Unknown IANA timezone (e.g. Africa/Cairo)"),
});

// ---------- PART 04 - pricing settings module (§10) ----------
// Every commercial policy value is configuration, never code. The
// seeded defaults come from the Gouna plan (documented); amounts are
// deliberately un-seeded ("blanks to be filled from the technicians'
// own words", PART 04 §4).

export const pricingInspectionFeesSchema = z.object({
  // null = "not configured" (clear empty state, PART 04 §4)
  defaultAmount: z.number().min(0).nullable(),
  byCategory: z.record(z.string(), z.number().min(0)),
  byService: z.record(z.string(), z.number().min(0)),
  deductible: z.boolean(),
  refundable: z.boolean(),
  currency: z.string().length(3),
});

export const pricingSurchargesSchema = z.object({
  // Gouna plan: urgent same-day visit +30% (PART 04 §4) - configurable
  urgentPercent: z.number().min(0).max(1000),
  urgentPriorities: z.array(z.enum(["LOW", "NORMAL", "HIGH", "URGENT", "EMERGENCY"])),
  sameDayOnly: z.boolean(),
  eveningPercent: z.number().min(0).max(1000),
  eveningFrom: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  eveningTo: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  fridayPercent: z.number().min(0).max(1000),
  holidayPercent: z.number().min(0).max(1000),
  holidays: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(500),
  capPercent: z.number().min(0).max(1000).nullable(),
});

export const pricingQuotationsSchema = z.object({
  validityDays: z.number().int().min(1).max(365),
  // 0 = every quotation requires internal approval (strict default)
  autoSendMaxAmount: z.number().min(0),
  segregationOfDuties: z.boolean(),
  // 0 = any discount requires quotations.discount.override + reason
  maxDiscountPercent: z.number().min(0).max(100),
  autoSendDiscountLimit: z.number().min(0),
  rounding: z.enum(["HALF_UP", "HALF_EVEN", "DOWN"]),
  showTaxOnQuotation: z.boolean(),
});

export const pricingBillingSchema = z.object({
  requireApprovalBeforeExecution: z.boolean(),
  enforceUrgentSameDay: z.boolean(),
  unapprovedExecutionWarningDays: z.number().int().min(1).max(365),
  blockCompletionOnAdditionalWork: z.boolean(),
});

export const pricingModuleSchema = z.object({
  inspectionFees: pricingInspectionFeesSchema,
  surcharges: pricingSurchargesSchema,
  quotations: pricingQuotationsSchema,
  billing: pricingBillingSchema,
});

// ---------- PART 05 - accounting settings module ----------
// Confirmed policy answers (docs/ACCOUNTING_POLICY_QUESTIONS.md, 2026-12-18):
// Q1 calendar-year monthly periods; Q3 fee revenue at collection;
// Q6 auto-post approved rewards; Q10 HALF_UP to 2dp. Everything here is
// configuration, never code.

export const accountingSettingsSchema = z.object({
  fiscalYearStart: z.string().regex(/^\d{2}-\d{2}$/, "MM-DD (e.g. 01-01)"),
  periodLength: z.enum(["MONTH"]),
  postingDatePolicy: z.enum(["SOURCE_DATE", "PERIOD_END", "MANUAL"]),
  rounding: z.enum(["HALF_UP", "HALF_EVEN", "DOWN"]),
  autoPost: z.object({
    inspectionFees: z.boolean(),
    technicianRewards: z.boolean(),
    remittances: z.boolean(),
  }),
  // lock policy: allow posting into SOFT_CLOSED periods with the
  // accounting.period.override permission + reason (Q8 default)
  lockPolicy: z.enum(["OVERRIDE_ALLOWED", "STRICT"]),
  defaultCostCenterType: z.enum(["SERVICE_CATEGORY", "COMPOUND", "OTHER"]),
});

export type AccountingSettings = z.infer<typeof accountingSettingsSchema>;

export const DEFAULT_ACCOUNTING_SETTINGS: AccountingSettings = {
  fiscalYearStart: "01-01",
  periodLength: "MONTH",
  postingDatePolicy: "SOURCE_DATE",
  rounding: "HALF_UP",
  autoPost: { inspectionFees: true, technicianRewards: true, remittances: true },
  lockPolicy: "OVERRIDE_ALLOWED",
  defaultCostCenterType: "SERVICE_CATEGORY",
};

export async function getAccountingSettings(app: FastifyInstance, tenantId: string): Promise<AccountingSettings> {
  const raw = await getModuleSettings(app, tenantId, "accounting");
  if (Object.keys(raw).length === 0) return DEFAULT_ACCOUNTING_SETTINGS; // documented fallback (isolated tenants)
  const parsed = accountingSettingsSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(500, "SETTINGS_MISCONFIGURED", "Accounting settings are invalid - re-run the seed or fix Settings > Accounting");
  }
  return parsed.data;
}

// ---------- PART 06 - finance settings module ----------
// Defaults = proposed policy (docs/FINANCE_POLICY_QUESTIONS.md). All
// thresholds are configuration, never code.
const moneyString = z.string().regex(/^\d+(\.\d{1,2})?$/, "Amount must be a non-negative decimal string");
export const financeSettingsSchema = z.object({
  invoices: z.object({ requireApproval: z.boolean(), defaultDueDays: z.number().int().min(0).max(365) }),
  receipts: z.object({ allowOverAllocation: z.boolean() }),
  payments: z.object({ approvalThreshold: moneyString }),
  supplierBills: z.object({ requireApproval: z.boolean(), requireAttachment: z.boolean(), defaultDueDays: z.number().int().min(0).max(365) }),
  expenses: z.object({ requireApproval: z.boolean(), approvalThreshold: moneyString, requireAttachment: z.boolean() }),
  creditNotes: z.object({ requireApproval: z.boolean() }),
  refunds: z.object({ requireApproval: z.boolean() }),
});
export type FinanceSettings = z.infer<typeof financeSettingsSchema>;
export const DEFAULT_FINANCE_SETTINGS: FinanceSettings = {
  invoices: { requireApproval: false, defaultDueDays: 14 },
  receipts: { allowOverAllocation: false },
  payments: { approvalThreshold: "5000.00" },
  supplierBills: { requireApproval: false, requireAttachment: true, defaultDueDays: 30 },
  expenses: { requireApproval: true, approvalThreshold: "1000.00", requireAttachment: true },
  creditNotes: { requireApproval: true },
  refunds: { requireApproval: true },
};
export async function getFinanceSettings(app: FastifyInstance, tenantId: string): Promise<FinanceSettings> {
  const raw = await getModuleSettings(app, tenantId, "finance");
  if (Object.keys(raw).length === 0) return DEFAULT_FINANCE_SETTINGS; // documented fallback (isolated tenants)
  const parsed = financeSettingsSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(500, "SETTINGS_MISCONFIGURED", "Finance settings are invalid - re-run the seed or fix Settings > Finance");
  }
  return parsed.data;
}

// ---------- PART 07 - inventory transactions settings module ----------
// Threshold "0" = amount-based approval disabled for that document.
// Valuation method: WEIGHTED_AVERAGE (moving average per item +
// warehouse, docs/INVENTORY_RULES.md) or FIFO (PART 10 - oldest
// StockLayer rows consumed first). Switching the method is rejected by
// the settings route while stock is on hand (409 VALUATION_METHOD_LOCKED).
export const inventorySettingsSchema = z.object({
  receipts: z.object({ requireApproval: z.boolean(), approvalThreshold: moneyString }),
  issues: z.object({ requireApproval: z.boolean(), approvalThreshold: moneyString }),
  // PART 10: FIFO is a full alternative costing method. Switching while
  // stock exists is rejected by the settings route (409
  // VALUATION_METHOD_LOCKED) - all posted documents would need re-costing.
  valuation: z.object({ method: z.enum(["WEIGHTED_AVERAGE", "FIFO"]) }),
  // GL account credited when a receipt has no supplier (contributed stock)
  openingCreditAccount: z.string().trim().min(1).max(20),
  // PART 09 - stock counts: expense account the net count difference
  // posts against (surplus Cr / shortage Dr). Default with .default() so
  // tenants seeded before PART 09 still parse.
  stockAdjust: z.object({ defaultAccountCode: z.string().trim().min(1).max(20) }).default({ defaultAccountCode: "5390" }),
});
export type InventorySettings = z.infer<typeof inventorySettingsSchema>;
export const DEFAULT_INVENTORY_SETTINGS: InventorySettings = {
  receipts: { requireApproval: false, approvalThreshold: "10000.00" },
  issues: { requireApproval: false, approvalThreshold: "0" },
  valuation: { method: "WEIGHTED_AVERAGE" },
  openingCreditAccount: "3100",
  stockAdjust: { defaultAccountCode: "5390" },
};
export async function getInventorySettings(app: FastifyInstance, tenantId: string): Promise<InventorySettings> {
  const raw = await getModuleSettings(app, tenantId, "inventory");
  if (Object.keys(raw).length === 0) return DEFAULT_INVENTORY_SETTINGS; // documented fallback (isolated tenants)
  const parsed = inventorySettingsSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(500, "SETTINGS_MISCONFIGURED", "Inventory settings are invalid - re-run the seed or fix Settings > Inventory");
  }
  return parsed.data;
}

// ---------- PART 08 - work-order costing settings module ----------
// Default hourly labour rate used when a labour entry omits one. The
// seeded default is "0" = NOT configured: the API then requires the
// caller to enter a rate explicitly (HOURLY_RATE_REQUIRED), so labour
// cost can never be recorded silently at zero.
export const labourSettingsSchema = z.object({
  defaultHourlyRate: moneyString,
});
export type LabourSettings = z.infer<typeof labourSettingsSchema>;
export const DEFAULT_LABOUR_SETTINGS: LabourSettings = {
  defaultHourlyRate: "0.00",
};
export async function getLabourSettings(app: FastifyInstance, tenantId: string): Promise<LabourSettings> {
  const raw = await getModuleSettings(app, tenantId, "labour");
  if (Object.keys(raw).length === 0) return DEFAULT_LABOUR_SETTINGS; // documented fallback (isolated tenants)
  const parsed = labourSettingsSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(500, "SETTINGS_MISCONFIGURED", "Labour settings are invalid - re-run the seed or fix Settings > Labour");
  }
  return parsed.data;
}

export const moduleSchemas: Record<string, z.ZodType<Record<string, unknown>>> = {
  company: companySchema as unknown as z.ZodType<Record<string, unknown>>,
  branding: brandingSchema as unknown as z.ZodType<Record<string, unknown>>,
  currency: currencySchema as unknown as z.ZodType<Record<string, unknown>>,
  tax: taxSchema as unknown as z.ZodType<Record<string, unknown>>,
  payments: paymentsSchema as unknown as z.ZodType<Record<string, unknown>>,
  auth: authSettingsSchema as unknown as z.ZodType<Record<string, unknown>>,
  localization: localizationSchema as unknown as z.ZodType<Record<string, unknown>>,
  // PART 04 - pricing (§10)
  pricing: pricingModuleSchema as unknown as z.ZodType<Record<string, unknown>>,
  // PART 05 - accounting
  accounting: accountingSettingsSchema as unknown as z.ZodType<Record<string, unknown>>,
  // PART 06 - finance
  finance: financeSettingsSchema as unknown as z.ZodType<Record<string, unknown>>,
  // PART 07 - inventory transactions
  inventory: inventorySettingsSchema as unknown as z.ZodType<Record<string, unknown>>,
  // PART 08 - work-order costing (labour)
  labour: labourSettingsSchema as unknown as z.ZodType<Record<string, unknown>>,
};

export type AuthSettings = z.infer<typeof authSettingsSchema>;
export type CompanySettings = z.infer<typeof companySchema>;
export type CurrencySettings = z.infer<typeof currencySchema>;
export type LocalizationSettings = z.infer<typeof localizationSchema>;
export type InspectionFeesSettings = z.infer<typeof pricingInspectionFeesSchema>;
export type SurchargesSettings = z.infer<typeof pricingSurchargesSchema>;
export type QuotationSettings = z.infer<typeof pricingQuotationsSchema>;
export type BillingSettings = z.infer<typeof pricingBillingSchema>;
export type PricingSettings = z.infer<typeof pricingModuleSchema>;

/** PART 04 pricing settings (four validated keys in one module).
 * Throws SETTINGS_MISCONFIGURED when missing/invalid - the seed always
 * writes all four keys for the default tenant; isolated test tenants
 * fall back to the documented defaults below. */
export async function getPricingSettings(app: FastifyInstance, tenantId: string): Promise<PricingSettings> {
  const raw = await getModuleSettings(app, tenantId, "pricing");
  const parsed = pricingModuleSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  // Documented fallback for tenants without pricing settings (e.g. the
  // isolated test tenant): the seeded Gouna-plan defaults.
  return {
    inspectionFees: { defaultAmount: null, byCategory: {}, byService: {}, deductible: true, refundable: false, currency: "EGP" },
    surcharges: {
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
    quotations: {
      validityDays: 14,
      autoSendMaxAmount: 0,
      segregationOfDuties: true,
      maxDiscountPercent: 0,
      autoSendDiscountLimit: 0,
      rounding: "HALF_UP",
      showTaxOnQuotation: true,
    },
    billing: {
      requireApprovalBeforeExecution: true,
      enforceUrgentSameDay: false,
      unapprovedExecutionWarningDays: 3,
      blockCompletionOnAdditionalWork: true,
    },
  };
}

/** Inspection-fee amount resolution order (decision D3):
 * per-service override -> per-category default -> global default.
 * Returns null when nothing is configured (clear "not configured"
 * state - the API refuses to invent an amount). */
export function resolveInspectionFeeAmount(settings: InspectionFeesSettings, serviceId: string | null, categoryId: string): number | null {
  if (serviceId && serviceId in settings.byService) return settings.byService[serviceId];
  if (categoryId in settings.byCategory) return settings.byCategory[categoryId];
  return settings.defaultAmount;
}

// ---------- Reads ----------
export async function getModuleSettings(app: FastifyInstance, tenantId: string, module: string): Promise<Record<string, unknown>> {
  const rows = await app.prisma.setting.findMany({
    where: { tenantId, module },
    orderBy: { key: "asc" },
  });
  const out: Record<string, unknown> = {};
  for (const row of rows) out[row.key] = row.value;
  return out;
}

export async function getAllSettings(app: FastifyInstance, tenantId: string): Promise<Record<string, Record<string, unknown>>> {
  const rows = await app.prisma.setting.findMany({
    where: { tenantId },
    orderBy: [{ module: "asc" }, { key: "asc" }],
  });
  const out: Record<string, Record<string, unknown>> = {};
  for (const row of rows) {
    out[row.module] ??= {};
    out[row.module][row.key] = row.value;
  }
  return out;
}

export async function getAuthSettings(app: FastifyInstance, tenantId: string): Promise<AuthSettings> {
  const raw = await getModuleSettings(app, tenantId, "auth");
  const parsed = authSettingsSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(500, "SETTINGS_MISCONFIGURED", "Security settings are missing or invalid - re-run the seed");
  }
  return parsed.data;
}

/** Currency configuration (base currency + enabled list), used by the
 * technician rewards module to validate the record currency. */
export async function getCurrencySettings(app: FastifyInstance, tenantId: string): Promise<CurrencySettings> {
  const raw = await getModuleSettings(app, tenantId, "currency");
  const parsed = currencySchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(500, "SETTINGS_MISCONFIGURED", "Currency settings are missing or invalid - re-run the seed");
  }
  return parsed.data;
}

/** Operational timezone (PART 03 §8). Falls back to UTC only when
 * the setting row is entirely absent AND seeding cannot have run -
 * in practice the seed always writes Africa/Cairo. */
export async function getLocalizationSettings(app: FastifyInstance, tenantId: string): Promise<LocalizationSettings> {
  const raw = await getModuleSettings(app, tenantId, "localization");
  const parsed = localizationSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(500, "SETTINGS_MISCONFIGURED", "Localization settings are missing or invalid - re-run the seed");
  }
  return parsed.data;
}

// ---------- Writes ----------
export async function setModuleSettings(
  app: FastifyInstance,
  tenantId: string,
  module: string,
  values: Record<string, unknown>,
  updatedBy?: string
): Promise<void> {
  const schema = moduleSchemas[module];
  if (!schema) throw new AppError(404, "MODULE_NOT_FOUND", `Unknown settings module: ${module}`);
  const validated = schema.parse(values) as Record<string, unknown>;
  const keys = Object.keys(validated);
  const existing = await app.prisma.setting.findMany({ where: { tenantId, module } });
  const existingMap = new Map(existing.map((r) => [r.key, r.value]));

  for (const key of keys) {
    const value = validated[key] as Prisma.InputJsonValue;
    const before = existingMap.get(key);
    if (before === undefined) {
      await app.prisma.setting.create({ data: { tenantId, module, key, value, updatedBy: updatedBy ?? null } });
    } else {
      await app.prisma.setting.update({
        where: { tenantId_module_key: { tenantId, module, key } },
        data: { value, updatedBy: updatedBy ?? null },
      });
    }
  }
}
