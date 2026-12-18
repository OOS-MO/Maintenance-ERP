// ============================================================
// PART 05 - Accounting posting engine (core)
//
// THE rules enforced here (docs/ACCOUNTING_RULES.md):
//  1. Every posted entry balances in transaction AND base currency
//     (validated here + a DB CHECK constraint).
//  2. Every system posting links to its source document via
//     sourceType/sourceId/sourceNumber + an idempotency key
//     (unique at DB level -> duplicate posting impossible; a retried
//     posting returns the existing entry).
//  3. Posting is one transaction: entry + lines + source link + event
//     status + postedAt + audit row (writeAuditOn).
//  4. Period control: LOCKED rejected (sole exception: the opening
//     balance journal, Q7), SOFT_CLOSED requires an override reason.
//  5. Money: Prisma.Decimal ONLY, amounts Decimal(14,2),
//     rates Decimal(18,8); base amounts rounded HALF_UP at 2 dp per
//     line (Q10). No floating point, ever.
//  6. Multi-currency: non-EGP entries resolve the manual exchange
//     rate for the posting date; invalid/missing rates are errors.
// ============================================================
import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import { Prisma as P } from "@prisma/client";
import { AppError } from "../../plugins/errors.js";
import { writeAuditOn } from "../../services/audit.js";
import { allocateDocumentNumber } from "../../services/numbering.js";
import { D, roundMoney } from "../commercial/money.js";

export type Decimal = P.Decimal;

// ------------------------- Template schema -------------------------

export interface TemplateLine {
  side: "DEBIT" | "CREDIT";
  accountCode: string; // empty for role CASH_BY_METHOD
  role: "FIXED" | "CASH_BY_METHOD";
}

export interface PostingTemplate {
  lines: TemplateLine[];
  cashAccountCode?: string;
  bankAccountCode?: string;
  noPosting?: boolean;
  reversalOfOriginal?: boolean;
}

export function parseTemplate(raw: unknown): PostingTemplate {
  const rawObj = (raw ?? {}) as Record<string, unknown>;
  // reversal-of-original and no-posting templates have no lines
  if (rawObj.reversalOfOriginal === true) {
    return { lines: [], reversalOfOriginal: true, ...(typeof rawObj.cashAccountCode === "string" ? { cashAccountCode: rawObj.cashAccountCode } : {}), ...(typeof rawObj.bankAccountCode === "string" ? { bankAccountCode: rawObj.bankAccountCode } : {}) };
  }
  const lines = rawObj.lines;
  if (!Array.isArray(lines)) throw new AppError(500, "POSTING_RULE_INVALID", "Posting rule template has no lines array");
  const out: TemplateLine[] = [];
  for (const l of lines as Record<string, unknown>[]) {
    const side = l.side === "DEBIT" ? "DEBIT" : l.side === "CREDIT" ? "CREDIT" : null;
    const role = l.role === "CASH_BY_METHOD" ? "CASH_BY_METHOD" : "FIXED";
    if (!side) throw new AppError(500, "POSTING_RULE_INVALID", "Posting rule line has an invalid side");
    out.push({ side, accountCode: typeof l.accountCode === "string" ? l.accountCode : "", role });
  }
  const t: PostingTemplate = { lines: out };
  const raw2 = rawObj;
  if (typeof raw2.cashAccountCode === "string") t.cashAccountCode = raw2.cashAccountCode;
  if (typeof raw2.bankAccountCode === "string") t.bankAccountCode = raw2.bankAccountCode;
  if (raw2.noPosting === true) t.noPosting = true;
  if (raw2.reversalOfOriginal === true) t.reversalOfOriginal = true;
  return t;
}

// ------------------------- Posting spec -------------------------

export interface LineDims {
  customerId?: string | null;
  propertyId?: string | null;
  technicianId?: string | null;
  supplierId?: string | null;
  serviceCategoryId?: string | null;
  quotationId?: string | null;
}

export interface PostingLineSpec {
  side: "DEBIT" | "CREDIT";
  accountCode: string;
  amount: Decimal; // transaction currency, > 0
  description?: string | null;
  dims?: LineDims;
}

export interface PostingSpec {
  tenantId: string;
  userId: string | null;
  sourceType: string; // JournalSourceType value
  sourceId?: string | null;
  sourceNumber?: string | null;
  description: string;
  entryDate: Date;
  currency: string;
  exchangeRate: Decimal;
  lines: PostingLineSpec[];
  idempotencyKey: string;
  // reversal metadata (written at CREATION - a posted entry is never updated)
  reversalOfId?: string | null;
  reversalReason?: string | null;
  // SOFT_CLOSED override (permission checked by the route)
  overrideReason?: string | null;
  // Q7 locked-period exception (opening balance journal)
  openingBalance?: boolean;
  // control accounts (AR/AP/clearing/payables) are allowed ONLY for
  // system postings and the opening balance journal - never manual
  allowControlAccounts?: boolean;
}

export interface PostedResult {
  entryId: string;
  entryNumber: string;
  duplicate: boolean; // idempotent retry returned the existing entry
}

// ------------------------- Helpers -------------------------

function q(msg: string): never {
  throw new AppError(409, "ACCOUNTING_RULE_VIOLATION", msg);
}

/** Resolve the GL account by code; must be ACTIVE and postable. */
async function resolveAccount(
  db: Prisma.TransactionClient,
  tenantId: string,
  code: string,
  allowControl: boolean
): Promise<{ id: string; isControl: boolean; code: string; nameEn: string }> {
  const account = await db.account.findFirst({ where: { tenantId, code } });
  if (!account) q(`GL account ${code} does not exist in this tenant (posting rule references a missing account - fix the rule or the chart of accounts)`);
  if (account.status !== "ACTIVE" || !account.isPostable) q(`GL account ${code} (${account.nameEn}) is not an ACTIVE, postable account`);
  if (account.isControl && !allowControl) q(`GL account ${code} (${account.nameEn}) is a control account - manual journal entries may not post to it`);
  return { id: account.id, isControl: account.isControl, code: account.code, nameEn: account.nameEn };
}

/** Resolve the containing fiscal period for a posting date. */
async function resolvePeriod(db: Prisma.TransactionClient, tenantId: string, entryDate: Date) {
  const period = await db.fiscalPeriod.findFirst({
    where: { tenantId, startDate: { lte: entryDate }, endDate: { gt: entryDate } },
  });
  if (!period) {
    throw new AppError(409, "NO_FISCAL_PERIOD", `No fiscal period covers ${entryDate.toISOString().slice(0, 10)} - create the fiscal year first (Accounting > Fiscal Periods)`);
  }
  return period;
}

function assertPeriodOpen(
  period: { id: string; status: string },
  spec: { overrideReason?: string | null; openingBalance?: boolean }
) {
  if (period.status === "LOCKED" && !spec.openingBalance) {
    throw new AppError(409, "PERIOD_LOCKED", `The fiscal period is LOCKED - posting is rejected (period id ${period.id})`);
  }
  if (period.status === "SOFT_CLOSED" && !spec.overrideReason) {
    throw new AppError(409, "PERIOD_SOFT_CLOSED_OVERRIDE_REQUIRED", "The fiscal period is SOFT_CLOSED - posting requires the accounting.period.override permission and a reason");
  }
}

/** Resolve the exchange rate for a non-EGP amount at a date (Q10). */
export async function resolveExchangeRate(
  db: Prisma.TransactionClient,
  tenantId: string,
  currency: string,
  date: Date
): Promise<Decimal> {
  if (currency === "EGP") return new D(1);
  const rate = await db.exchangeRate.findFirst({
    where: { tenantId, currency, date: { lte: date } },
    orderBy: { date: "desc" },
  });
  if (!rate) {
    throw new AppError(
      409,
      "EXCHANGE_RATE_MISSING",
      `No exchange rate is configured for ${currency} on or before ${date.toISOString().slice(0, 10)} - enter one under Accounting > Exchange Rates`
    );
  }
  return new D(rate.rate);
}

/** Cost-center resolution from a service category (Q9 default). */
async function resolveCostCenterId(db: Prisma.TransactionClient, tenantId: string, serviceCategoryId: string | null | undefined): Promise<string | null> {
  if (!serviceCategoryId) return null;
  const link = await db.costCenterLink.findFirst({ where: { tenantId, serviceCategoryId } });
  return link?.costCenterId ?? null;
}

// ------------------------- Core posting -------------------------

/**
 * Post (or idempotently return) one journal entry. MUST be called
 * inside a transaction (tx) - the caller composes entry + lines +
 * event + audit atomically.
 */
export async function postJournal(
  app: FastifyInstance,
  tx: Prisma.TransactionClient,
  spec: PostingSpec
): Promise<PostedResult> {
  // idempotency: a retry returns the existing entry, never a second one
  const existing = await tx.journalEntry.findFirst({
    where: { tenantId: spec.tenantId, idempotencyKey: spec.idempotencyKey },
  });
  if (existing) {
    return { entryId: existing.id, entryNumber: existing.entryNumber, duplicate: true };
  }

  const period = await resolvePeriod(tx, spec.tenantId, spec.entryDate);
  assertPeriodOpen(period, spec);

  if (spec.lines.length < 2) q("A journal entry needs at least two lines");

  const allowControl = spec.allowControlAccounts === true || spec.openingBalance === true;

  // resolve accounts + build rows
  const lineRows: Record<string, unknown>[] = [];
  let totalDebit = new D(0);
  let totalCredit = new D(0);
  let baseTotalDebit = new D(0);
  let baseTotalCredit = new D(0);
  for (const line of spec.lines) {
    if (!line.amount.greaterThan(0)) q("Every journal line amount must be greater than zero");
    const account = await resolveAccount(tx, spec.tenantId, line.accountCode, allowControl);

    const baseAmount = roundMoney(line.amount.times(spec.exchangeRate)); // HALF_UP 2dp (Q10)
    const costCenterId = await resolveCostCenterId(tx, spec.tenantId, line.dims?.serviceCategoryId ?? null);
    const dims = line.dims ?? {};

    lineRows.push({
      tenantId: spec.tenantId,
      accountId: account.id,
      lineNo: lineRows.length + 1,
      debit: line.side === "DEBIT" ? line.amount : new D(0),
      credit: line.side === "CREDIT" ? line.amount : new D(0),
      currency: spec.currency,
      fxRate: spec.exchangeRate,
      baseDebit: line.side === "DEBIT" ? baseAmount : new D(0),
      baseCredit: line.side === "CREDIT" ? baseAmount : new D(0),
      description: line.description ?? null,
      costCenterId,
      customerId: dims.customerId ?? null,
      technicianId: dims.technicianId ?? null,
      supplierId: dims.supplierId ?? null,
      propertyId: dims.propertyId ?? null,
      serviceCategoryId: dims.serviceCategoryId ?? null,
      quotationId: dims.quotationId ?? null,
    });

    if (line.side === "DEBIT") {
      totalDebit = totalDebit.plus(line.amount);
      baseTotalDebit = baseTotalDebit.plus(baseAmount);
    } else {
      totalCredit = totalCredit.plus(line.amount);
      baseTotalCredit = baseTotalCredit.plus(baseAmount);
    }
  }

  totalDebit = roundMoney(totalDebit);
  totalCredit = roundMoney(totalCredit);
  baseTotalDebit = roundMoney(baseTotalDebit);
  baseTotalCredit = roundMoney(baseTotalCredit);

  if (!totalDebit.equals(totalCredit)) q(`The entry is not balanced in ${spec.currency}: debits ${totalDebit} vs credits ${totalCredit}`);
  if (!baseTotalDebit.equals(baseTotalCredit)) q(`The entry is not balanced in the base currency: debits ${baseTotalDebit} vs credits ${baseTotalCredit}`);

  const entryNumber = await allocateDocumentNumber(app, spec.tenantId, "JOURNAL", spec.entryDate, tx);

  const entry = await tx.journalEntry.create({
    data: {
      tenantId: spec.tenantId,
      entryNumber,
      entryDate: spec.entryDate,
      periodId: period.id,
      status: "POSTED",
      sourceType: spec.sourceType as never,
      sourceId: spec.sourceId ?? null,
      sourceNumber: spec.sourceNumber ?? null,
      idempotencyKey: spec.idempotencyKey,
      description: spec.description,
      currency: spec.currency,
      exchangeRate: spec.exchangeRate,
      totalDebit,
      totalCredit,
      baseTotalDebit,
      baseTotalCredit,
      overrideReason: spec.overrideReason ?? null,
      reversalOfId: spec.reversalOfId ?? null,
      reversalReason: (spec.reversalReason ?? null)?.slice(0, 500) ?? null,
      postedBy: spec.userId,
      postedAt: new Date(),
      createdBy: spec.userId,
      updatedBy: spec.userId,
      lines: { create: lineRows as never },
    } as never,
  });

  await writeAuditOn(tx, {
    tenantId: spec.tenantId,
    userId: spec.userId,
    module: "accounting",
    action: "JOURNAL_POSTED",
    entityType: "JournalEntry",
    entityId: entry.id,
    after: {
      entryNumber,
      sourceType: spec.sourceType,
      sourceNumber: spec.sourceNumber ?? null,
      currency: spec.currency,
      totalDebit: totalDebit.toString(),
      baseTotalDebit: baseTotalDebit.toString(),
      periodStatus: period.status,
      overrideReason: spec.overrideReason ?? null,
    },
  });

  return { entryId: entry.id, entryNumber, duplicate: false };
}

// ------------------------- Reversal -------------------------

export interface ReversalSpec {
  tenantId: string;
  userId: string | null;
  originalId: string;
  reason: string; // mandatory
  entryDate?: Date; // posting date of the reversal (open period)
  overrideReason?: string | null;
  // partial reversal: [{ lineNo, amount }] - mirror only these amounts
  partial?: { lineNo: number; amount: Decimal }[];
  // event-driven reversals label the reversal entry with their own
  // sourceType (e.g. INSPECTION_FEE_WAIVER_REVERSAL)
  sourceTypeOverride?: string;
  reversalDescription?: string;
}

/** Create the mirrored reversal entry and mark the original REVERSED. */
export async function reverseJournal(
  app: FastifyInstance,
  tx: Prisma.TransactionClient,
  spec: ReversalSpec
): Promise<PostedResult> {
  if (!spec.reason || !spec.reason.trim()) {
    throw new AppError(400, "REVERSAL_REASON_REQUIRED", "A reversal requires a reason");
  }
  const original = await tx.journalEntry.findFirst({ where: { id: spec.originalId, tenantId: spec.tenantId }, include: { lines: { orderBy: { lineNo: "asc" } } } });
  if (!original) throw new AppError(404, "NOT_FOUND", "Journal entry not found");
  if (original.status !== "POSTED") {
    throw new AppError(409, "ENTRY_NOT_REVERSABLE", `Only POSTED entries can be reversed (current: ${original.status})`);
  }
  const already = await tx.journalEntry.findFirst({ where: { reversalOfId: original.id, tenantId: spec.tenantId } });
  if (already) {
    throw new AppError(409, "ALREADY_REVERSED", `Entry ${original.entryNumber} was already reversed by ${already.entryNumber} - corrections after that are new adjustment entries`);
  }

  const entryDate = spec.entryDate ?? new Date();

  // build mirrored lines (full mirror, or partial by lineNo)
  const partialMap = new Map((spec.partial ?? []).map((p) => [p.lineNo, p.amount]));
  const reversalLines: PostingLineSpec[] = [];
  for (const line of original.lines) {
    const partialAmount = partialMap.get(line.lineNo);
    const lineAmount = line.debit.greaterThan(0) ? new D(line.debit) : new D(line.credit);
    const amount = spec.partial ? (partialAmount ?? null) : lineAmount;
    if (amount === null) continue; // partial: only requested lines are mirrored
    if (!amount.greaterThan(0)) continue;
    if (amount.greaterThan(lineAmount)) {
      throw new AppError(400, "REVERSAL_EXCEEDS_LINE", `Partial reversal of line ${line.lineNo} exceeds the original line amount (${amount} > ${lineAmount})`);
    }
    const side = line.debit.greaterThan(0) ? "CREDIT" : "DEBIT"; // mirrored
    reversalLines.push({
      side,
      accountCode: await accountCodeOf(tx, spec.tenantId, line.accountId),
      amount: roundMoney(amount),
      description: `Reversal of ${original.entryNumber} line ${line.lineNo}: ${spec.reason}`.slice(0, 200),
      dims: {
        customerId: line.customerId,
        propertyId: line.propertyId,
        technicianId: line.technicianId,
        supplierId: line.supplierId,
        serviceCategoryId: line.serviceCategoryId,
        quotationId: line.quotationId,
      },
    });
  }
  if (reversalLines.length === 0) throw new AppError(400, "EMPTY_REVERSAL", "The reversal has no lines (check partial line numbers/amounts)");

  const posted = await postJournal(app, tx, {
    tenantId: spec.tenantId,
    userId: spec.userId,
    sourceType: spec.sourceTypeOverride ?? (original.sourceType as string),
    sourceId: original.sourceId,
    sourceNumber: original.sourceNumber,
    description: spec.reversalDescription ?? `Reversal of ${original.entryNumber}: ${spec.reason}`.slice(0, 200),
    entryDate,
    currency: original.currency,
    exchangeRate: new D(original.exchangeRate),
    lines: reversalLines,
    idempotencyKey: `REVERSAL:${original.idempotencyKey ?? original.id}`,
    overrideReason: spec.overrideReason ?? null,
    reversalOfId: original.id, // written at creation: posted entries are never updated
    reversalReason: spec.reason.slice(0, 500),
    allowControlAccounts: true, // reversals of system postings may hit control accounts
  });

  // mark the original REVERSED (the ONLY sanctioned change to a posted
  // entry - allowed by the DB immutability trigger)
  await tx.journalEntry.update({
    where: { id: original.id },
    data: { status: "REVERSED", updatedBy: spec.userId },
  });

  await writeAuditOn(tx, {
    tenantId: spec.tenantId,
    userId: spec.userId,
    module: "accounting",
    action: "JOURNAL_REVERSED",
    entityType: "JournalEntry",
    entityId: original.id,
    before: { entryNumber: original.entryNumber, status: "POSTED", totalDebit: original.totalDebit.toString() },
    after: { status: "REVERSED", reversalEntryId: posted.entryId, reversalEntryNumber: posted.entryNumber, reason: spec.reason, partial: spec.partial ? true : false },
  });

  return posted;
}

async function accountCodeOf(tx: Prisma.TransactionClient, tenantId: string, accountId: string): Promise<string> {
  const account = await tx.account.findFirst({ where: { id: accountId, tenantId } });
  if (!account) throw new AppError(500, "ACCOUNT_MISSING", "Journal line references a deleted account");
  return account.code;
}

// ------------------------- Event processing -------------------------

/** Event handlers registered per eventType (see handlers.ts). */
export type EventHandler = (
  tx: Prisma.TransactionClient,
  app: FastifyInstance,
  event: { id: string; tenantId: string; payload: unknown; sourceId: string; sourceNumber: string | null }
) => Promise<PostedResult | null>;
// null result = nothing was posted (e.g. a reversal event whose original
// posting never happened) -> the event resolves as SKIPPED_BY_RULE.

const handlers = new Map<string, EventHandler>();

export function registerEventHandler(eventType: string, handler: EventHandler) {
  handlers.set(eventType, handler);
}

/** Process one queued accounting event (after the business commit). */
export async function processEvent(app: FastifyInstance, tenantId: string, eventId: string): Promise<void> {
  const event = await app.prisma.accountingEvent.findFirst({ where: { id: eventId, tenantId } });
  if (!event) return;
  if (event.status === "POSTED" || event.status === "SKIPPED_BY_RULE") return; // idempotent

  const rule = await app.prisma.postingRule.findFirst({ where: { tenantId, eventType: event.eventType } });

  if (!rule) {
    await failEvent(app, event, `No posting rule is configured for event ${event.eventType}`);
    return;
  }
  if (rule.status === "PENDING_POLICY") {
    await app.prisma.accountingEvent.update({
      where: { id: event.id },
      data: { status: "PENDING_POLICY", attempts: { increment: 1 } },
    });
    return;
  }
  if (rule.status === "DISABLED") {
    await app.prisma.accountingEvent.update({
      where: { id: event.id },
      data: { status: "SKIPPED_BY_RULE", attempts: { increment: 1 }, processedAt: new Date() },
    });
    return;
  }
  const template = parseTemplate(rule.template);
  if (template.noPosting) {
    await app.prisma.accountingEvent.update({
      where: { id: event.id },
      data: { status: "SKIPPED_BY_RULE", attempts: { increment: 1 }, processedAt: new Date() },
    });
    return;
  }

  const handler = handlers.get(event.eventType);
  if (!handler) {
    await failEvent(app, event, `Event ${event.eventType} has no posting handler (registered placeholder - PART 06/07)`);
    return;
  }

  try {
    await app.prisma.$transaction(async (tx) => {
      const posted = await handler(tx, app, {
        id: event.id,
        tenantId,
        payload: event.payload,
        sourceId: event.sourceId,
        sourceNumber: event.sourceNumber,
      });
      if (posted) {
        await tx.accountingEvent.update({
          where: { id: event.id },
          data: { status: "POSTED", journalEntryId: posted.entryId, processedAt: new Date(), lastError: null, attempts: { increment: 1 } },
        });
      } else {
        await tx.accountingEvent.update({
          where: { id: event.id },
          data: { status: "SKIPPED_BY_RULE", processedAt: new Date(), attempts: { increment: 1 } },
        });
      }
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await failEvent(app, event, message);
    // never rethrow: a posting failure must not roll back the business
    // change (already committed); the event stays FAILED + retryable.
  }
}

async function failEvent(app: FastifyInstance, event: { id: string; tenantId: string; eventType: string; attempts: number }, message: string) {
  await app.prisma.accountingEvent.update({
    where: { id: event.id },
    data: { status: "FAILED", attempts: { increment: 1 }, lastError: message.slice(0, 500) },
  });
  await writeAuditOn(app.prisma, {
    tenantId: event.tenantId,
    userId: null,
    module: "accounting",
    action: "EVENT_FAILED",
    entityType: "AccountingEvent",
    entityId: event.id,
    after: { eventType: event.eventType, attempts: event.attempts + 1, lastError: message.slice(0, 200) },
  });
}

// ------------------------- Event recording -------------------------

export interface RecordEventInput {
  tenantId: string;
  eventType: string;
  sourceType: string;
  sourceId: string;
  sourceNumber?: string | null;
  payload?: Record<string, unknown>;
  // events that never post (waived/deducted rules) are recorded
  // directly in their terminal status
  initialStatus?: "PENDING" | "SKIPPED_BY_RULE" | "PENDING_POLICY";
}

/** Record the accounting event INSIDE the caller's transaction
 * (PART 05 §6.6: business change + event row are atomic). */
export async function recordEvent(tx: Prisma.TransactionClient, input: RecordEventInput): Promise<string> {
  const existing = await tx.accountingEvent.findUnique({
    where: { tenantId_eventType_sourceId: { tenantId: input.tenantId, eventType: input.eventType, sourceId: input.sourceId } },
  });
  if (existing) return existing.id; // idempotent
  const event = await tx.accountingEvent.create({
    data: {
      tenantId: input.tenantId,
      eventType: input.eventType,
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      sourceNumber: input.sourceNumber ?? null,
      payload: (input.payload ?? undefined) as never,
      status: input.initialStatus ?? "PENDING",
    } as never,
  });
  return event.id;
}

// ------------------------- GL aggregation helper -------------------------

/** Aggregate base-currency debit/credit of one account over a
 * half-open [from, to) range, POSTED entries only. */
export async function accountBaseMovement(
  db: Prisma.TransactionClient | P.TransactionClient,
  tenantId: string,
  accountId: string,
  from?: Date | null,
  to?: Date | null
) {
  const where: Prisma.JournalLineWhereInput = {
    tenantId,
    accountId,
    entry: {
      status: { in: ["POSTED", "REVERSED"] },
      deletedAt: null,
      ...(to ? { entryDate: { lt: to } } : {}),
      ...(from ? { entryDate: { gte: from } } : {}),
    },
  };
  const rows = await db.journalLine.aggregate({
    where,
    _sum: { baseDebit: true, baseCredit: true },
  });
  const debit = new D(rows._sum.baseDebit ?? 0);
  const credit = new D(rows._sum.baseCredit ?? 0);
  return { debit, credit, net: debit.minus(credit) };
}
