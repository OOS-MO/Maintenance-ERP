// ============================================================
// PART 06 - Finance common layer
//
// Every finance document posts ONLY through the PART 05 engine
// (postJournal / reverseJournal). This file:
//  * loads + validates the finance posting-rule template
//    (PostingRule.template, role-based lines - see finance-seed.ts)
//  * resolves cash/bank GL codes from CashBankAccount records
//  * builds the lines, posts, links the journal to the document and
//    records the AccountingEvent (POSTED) for traceability
//  * helpers: money parsing, wire serialization, aging buckets,
//    payment-term parsing, state guards, advisory locks
// ============================================================
import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { AppError } from "../../plugins/errors.js";
import { D, roundMoney } from "../commercial/money.js";
import { lockTenantKey } from "../commercial/shared.js";
import { postJournal, reverseJournal, type Decimal } from "../accounting/engine.js";

export type Tx = Prisma.TransactionClient;

export const ZMONEY = z
  .string()
  .trim()
  .regex(/^\d+(\.\d{1,2})?$/, "Amount must be a non-negative decimal string with at most 2 decimals");
export const ZCURRENCY = z.string().trim().length(3).transform((s) => s.toUpperCase());
export const ZDATE = z.coerce.date();

export function money(v: string | number | Decimal | null | undefined): Decimal {
  return new D(v ?? 0);
}

export function notFound(what: string): never {
  throw new AppError(404, "NOT_FOUND", `${what} not found`);
}

export function requireState(current: string, allowed: string[], what: string) {
  if (!allowed.includes(current)) {
    throw new AppError(409, "INVALID_STATE", `${what} is ${current}; allowed: ${allowed.join(", ")}`);
  }
}

export function requireReason(reason: string | undefined | null, code = "REASON_REQUIRED") {
  if (!reason || !reason.trim()) throw new AppError(400, code, "A reason is required");
  return reason.trim().slice(0, 500);
}

/** Recursively serialize Prisma.Decimal values to strings (wire contract). */
export function toWire<T>(value: T): unknown {
  const walk = (v: unknown): unknown => {
    if (v === null || v === undefined) return v;
    if (typeof v === "object") {
      if (typeof (v as { toFixed?: unknown }).toFixed === "function" && (v as { d?: unknown }).d !== undefined) return v.toString();
      if (Array.isArray(v)) return v.map(walk);
      if (v instanceof Date) return v.toISOString();
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) out[k] = walk(val);
      return out;
    }
    return v;
  };
  return walk(value);
}

// ------------------------- Dates -------------------------

export function startOfDay(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}
export function addDays(d: Date, n: number): Date {
  return new Date(d.getTime() + n * 86400000);
}
/** Days overdue (negative = not yet due). */
export function daysOverdue(dueDate: Date, today = new Date()): number {
  return Math.floor((startOfDay(today).getTime() - startOfDay(dueDate).getTime()) / 86400000);
}
/** F13: aging buckets 0-30 / 31-60 / 61-90 / 90+ (+ CURRENT not yet due). */
export function agingBucket(dueDate: Date, today = new Date()): "CURRENT" | "1-30" | "31-60" | "61-90" | "90+" {
  const d = daysOverdue(dueDate, today);
  if (d <= 0) return "CURRENT";
  if (d <= 30) return "1-30";
  if (d <= 60) return "31-60";
  if (d <= 90) return "61-90";
  return "90+";
}

/** Parse a free-text supplier payment term into days. "ADVANCE"/"IMMEDIATE"
 * => 0; "NET30"/"30 days" => 30; no digits => fallback. */
export function parsePaymentTerms(terms: string | null | undefined, fallbackDays: number): number {
  const t = (terms ?? "").trim().toUpperCase();
  if (!t) return fallbackDays;
  if (/ADVANCE|IMMEDIATE|PREPAY|COD/.test(t)) return 0;
  const m = t.match(/\d+/);
  if (!m) return fallbackDays;
  return Math.min(365, parseInt(m[0], 10));
}

// ------------------------- Template -------------------------

export type FinRole =
  | "AR" | "REVENUE" | "VAT" | "CASH_BY_METHOD" | "CLEARING" | "ADVANCES"
  | "AP" | "INPUT_VAT" | "EXPENSE" | "TECH_PAYABLE"
  // PART 07 - inventory
  | "INVENTORY" | "COGS";

export interface FinTemplateLine {
  side: "DEBIT" | "CREDIT";
  role: FinRole;
  accountCode: string;
}
export interface FinTemplate {
  lines: FinTemplateLine[];
  cashAccountCode?: string;
  bankAccountCode?: string;
}

const ROLES: FinRole[] = ["AR", "REVENUE", "VAT", "CASH_BY_METHOD", "CLEARING", "ADVANCES", "AP", "INPUT_VAT", "EXPENSE", "TECH_PAYABLE", "INVENTORY", "COGS"];

export async function loadFinTemplate(tx: Tx, tenantId: string, eventType: string): Promise<FinTemplate> {
  const rule = await tx.postingRule.findFirst({ where: { tenantId, eventType } });
  if (!rule) throw new AppError(409, "POSTING_RULE_MISSING", `No posting rule is configured for ${eventType} - run the seed or create the rule (Accounting > Posting Rules)`);
  if (rule.status === "PENDING_POLICY") throw new AppError(409, "POSTING_POLICY_PENDING", `Posting rule ${eventType} is PENDING_POLICY - the owner has not confirmed this accounting policy yet; nothing is posted`);
  if (rule.status !== "ACTIVE") throw new AppError(409, "POSTING_RULE_DISABLED", `Posting rule ${eventType} is ${rule.status} - posting is not allowed`);
  const raw = (rule.template ?? {}) as Record<string, unknown>;
  const lines = Array.isArray(raw.lines) ? (raw.lines as Record<string, unknown>[]) : [];
  const out: FinTemplateLine[] = lines.map((l) => {
    const side = l.side === "DEBIT" ? "DEBIT" : l.side === "CREDIT" ? "CREDIT" : null;
    const role = typeof l.role === "string" && (ROLES as string[]).includes(l.role) ? (l.role as FinRole) : null;
    if (!side || !role) throw new AppError(500, "POSTING_RULE_INVALID", `Posting rule ${eventType} has an invalid line (side/role)`);
    return { side, role, accountCode: typeof l.accountCode === "string" ? l.accountCode : "" };
  });
  if (out.length === 0) throw new AppError(500, "POSTING_RULE_INVALID", `Posting rule ${eventType} has no lines`);
  const t: FinTemplate = { lines: out };
  if (typeof raw.cashAccountCode === "string") t.cashAccountCode = raw.cashAccountCode;
  if (typeof raw.bankAccountCode === "string") t.bankAccountCode = raw.bankAccountCode;
  return t;
}

/** Resolve the GL code of the cash/bank account for a payment method. */
export async function cashGlCode(tx: Tx, tenantId: string, method: "CASH" | "BANK", cashBankAccountId: string | null | undefined, template: FinTemplate): Promise<string> {
  if (cashBankAccountId) {
    const acct = await tx.cashBankAccount.findFirst({ where: { id: cashBankAccountId, tenantId } });
    if (!acct) throw new AppError(400, "INVALID_CASH_ACCOUNT", "Cash/bank account does not exist in this tenant");
    if (acct.status !== "ACTIVE") throw new AppError(409, "CASH_ACCOUNT_INACTIVE", `Cash/bank account ${acct.code} is not ACTIVE`);
    if (acct.kind !== method) throw new AppError(400, "CASH_ACCOUNT_KIND_MISMATCH", `Method ${method} requires a ${method} account, ${acct.code} is ${acct.kind}`);
    const gl = await tx.account.findFirst({ where: { id: acct.accountId, tenantId } });
    if (!gl) throw new AppError(500, "ACCOUNT_MISSING", "Cash/bank account references a deleted GL account");
    return gl.code;
  }
  const code = method === "CASH" ? template.cashAccountCode : template.bankAccountCode;
  if (!code) throw new AppError(500, "POSTING_RULE_INVALID", "Posting rule template is missing the default cash/bank account code");
  return code;
}

/** Default cash/bank account (first ACTIVE of the kind) - used when the
 * caller omits one (F10: accounts come from PART 05). */
export async function defaultCashBankAccountId(tx: Tx, tenantId: string, kind: "CASH" | "BANK"): Promise<string | null> {
  const a = await tx.cashBankAccount.findFirst({ where: { tenantId, kind, status: "ACTIVE" }, orderBy: { code: "asc" } });
  return a?.id ?? null;
}

// ------------------------- Posting -------------------------

export interface FinLineDims {
  customerId?: string | null;
  propertyId?: string | null;
  technicianId?: string | null;
  supplierId?: string | null;
  serviceCategoryId?: string | null;
  quotationId?: string | null;
}

export interface PostFinInput {
  tenantId: string;
  userId: string;
  sourceType: "INVOICE" | "RECEIPT" | "PAYMENT" | "SUPPLIER_BILL" | "EXPENSE" | "CREDIT_NOTE" | "REFUND" | "STOCK_RECEIPT" | "STOCK_ISSUE" | "STOCK_COUNT";
  sourceId: string;
  sourceNumber: string;
  description: string;
  entryDate: Date;
  currency: string;
  rate: Decimal;
  eventType: string;
  /** amount per semantic role (template roles decide which lines get built) */
  amounts: Partial<Record<FinRole, Decimal>> & { expenseByCode?: Record<string, Decimal> };
  /** per-posting GL code override for a template role (e.g. AP role
   * credited to a non-supplier account on a contributed-stock receipt). */
  roleCodes?: Partial<Record<FinRole, string>>;
  /** cash/bank GL code override for CASH_BY_METHOD (already resolved) */
  cashGlCode?: string;
  dims?: FinLineDims;
  idempotencyKey: string;
  overrideReason?: string | null;
}

export async function postFinance(app: FastifyInstance, tx: Tx, input: PostFinInput): Promise<{ entryId: string; entryNumber: string; duplicate: boolean }> {
  const template = await loadFinTemplate(tx, input.tenantId, input.eventType);
  const lines = [];
  let expenseCodeUsed = false;
  for (const tl of template.lines) {
    if (tl.role === "CASH_BY_METHOD") {
      const code = input.cashGlCode;
      if (!code) throw new AppError(500, "POSTING_RULE_INVALID", "cashGlCode is required for CASH_BY_METHOD lines");
      lines.push({ side: tl.side, accountCode: code, amount: input.amounts.CASH_BY_METHOD ?? new D(0) });
      continue;
    }
    if (tl.role === "EXPENSE" && !expenseCodeUsed && input.amounts.expenseByCode) {
      // one expense line per distinct account code
      expenseCodeUsed = true;
      for (const [code, amount] of Object.entries(input.amounts.expenseByCode)) {
        lines.push({ side: tl.side, accountCode: code, amount });
      }
      continue;
    }
    const amount = input.amounts[tl.role] ?? new D(0);
    lines.push({ side: tl.side, accountCode: input.roleCodes?.[tl.role] ?? tl.accountCode, amount });
  }
  const effective = lines.filter((l) => l.amount.greaterThan(0));
  if (effective.length < 2) throw new AppError(409, "NOTHING_TO_POST", "The document has no amounts to post");
  const posted = await postJournal(app, tx, {
    tenantId: input.tenantId,
    userId: input.userId,
    sourceType: input.sourceType,
    sourceId: input.sourceId,
    sourceNumber: input.sourceNumber,
    description: input.description.slice(0, 200),
    entryDate: input.entryDate,
    currency: input.currency,
    exchangeRate: input.rate,
    lines: effective.map((l) => ({ side: l.side, accountCode: l.accountCode, amount: roundMoney(l.amount), description: input.description.slice(0, 200), dims: input.dims })),
    idempotencyKey: input.idempotencyKey,
    overrideReason: input.overrideReason ?? null,
    allowControlAccounts: true, // AR/AP/clearing/payables are control accounts
  });
  // traceability: AccountingEvent row in POSTED status
  const evType = `${input.eventType}_POSTED`;
  const existing = await tx.accountingEvent.findUnique({ where: { tenantId_eventType_sourceId: { tenantId: input.tenantId, eventType: evType, sourceId: input.sourceId } } });
  if (!existing) {
    await tx.accountingEvent.create({
      data: {
        tenantId: input.tenantId,
        eventType: evType,
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        sourceNumber: input.sourceNumber,
        payload: { userId: input.userId, eventType: input.eventType, entryNumber: posted.entryNumber } as never,
        status: "POSTED",
        attempts: 1,
        journalEntryId: posted.entryId,
        processedAt: new Date(),
      } as never,
    });
  }
  return posted;
}

export interface ReverseFinInput {
  tenantId: string;
  userId: string;
  originalId: string;
  reason: string;
  description: string;
  sourceTypeOverride?: string;
  entryDate?: Date;
}

/** Mirrored reversal via the PART 05 engine (source of truth). */
export async function reverseFinance(app: FastifyInstance, tx: Tx, input: ReverseFinInput) {
  return reverseJournal(app, tx, {
    tenantId: input.tenantId,
    userId: input.userId,
    originalId: input.originalId,
    reason: input.reason,
    entryDate: input.entryDate,
    sourceTypeOverride: input.sourceTypeOverride,
    reversalDescription: input.description.slice(0, 200),
  });
}

export { lockTenantKey };

/** Exchange rate for a document currency at a date (PART 05 ExchangeRate). */
export async function rateFor(tx: Tx, tenantId: string, currency: string, date: Date): Promise<Decimal> {
  if (currency === "EGP") return new D(1);
  const rate = await tx.exchangeRate.findFirst({ where: { tenantId, currency, date: { lte: date } }, orderBy: { date: "desc" } });
  if (!rate) throw new AppError(409, "EXCHANGE_RATE_MISSING", `No exchange rate is configured for ${currency} on or before ${date.toISOString().slice(0, 10)} - enter one under Accounting > Exchange Rates`);
  return new D(rate.rate);
}

// ------------------------- Open items -------------------------

export interface OpenItemPatch {
  /** delta applied to openAmount (negative settles) */
  amount: Decimal;
}

/** Apply a settlement amount to one open item and persist it. */
export async function settleOpenItem<T extends { id: string; openAmount: Decimal; originalAmount: Decimal }>(
  db: { customerOpenItem: any; supplierOpenItem: any; technicianOpenItem: any },
  kind: "customer" | "supplier" | "technician",
  item: T,
  delta: Decimal,
  userId: string
) {
  const next = roundMoney(new D(item.openAmount).minus(delta));
  if (next.lessThan(0)) throw new AppError(409, "OVER_ALLOCATION", "Allocation exceeds the open amount of the item");
  const model = kind === "customer" ? db.customerOpenItem : kind === "supplier" ? db.supplierOpenItem : db.technicianOpenItem;
  await model.update({ where: { id: item.id }, data: { openAmount: next, status: next.isZero() ? "SETTLED" : "OPEN" } });
  return next;
}
