// ============================================================
// PART 05 - Accounting event handlers
//
// One handler per eventType: loads the source document, resolves the
// posting-rule template accounts, and calls postJournal/reverseJournal.
// The posting policy implemented here is CONFIRMED policy
// (docs/ACCOUNTING_RULES.md §2, docs/ACCOUNTING_POLICY_QUESTIONS.md):
//  - Q3: fee revenue at COLLECTION (company -> cash; technician ->
//    clearing); waive-before-collection -> never posted; waive-after-
//    collection -> mirrored reversal; deducted -> no reversal.
//  - Q6: approved rewards auto-post (incentive Dr 5200/Cr 2120;
//    deduction mirrored) + technician open item on incentives.
//  - Q4: technician job share = PENDING_POLICY -> no handler here.
// ============================================================
import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import { AppError } from "../../plugins/errors.js";
import { writeAuditOn } from "../../services/audit.js";
import { D, roundMoney } from "../commercial/money.js";
import {
  parseTemplate,
  postJournal,
  registerEventHandler,
  resolveExchangeRate,
  reverseJournal,
  type PostedResult,
  type PostingLineSpec,
  type PostingSpec,
} from "./engine.js";

type Tx = Prisma.TransactionClient;

interface HandlerCtx {
  id: string;
  tenantId: string;
  payload: unknown;
  sourceId: string;
  sourceNumber: string | null;
}

async function loadTemplate(tx: Tx, tenantId: string, eventType: string) {
  const rule = await tx.postingRule.findFirst({ where: { tenantId, eventType } });
  if (!rule) throw new AppError(500, "POSTING_RULE_MISSING", `Posting rule ${eventType} is not seeded`);
  return parseTemplate(rule.template);
}

function requirePayload<T>(payload: unknown, fields: string[]): T {
  const obj = (payload ?? {}) as Record<string, unknown>;
  for (const f of fields) {
    if (obj[f] === undefined || obj[f] === null) {
      throw new AppError(500, "EVENT_PAYLOAD_INVALID", `Accounting event payload is missing ${f}`);
    }
  }
  return obj as T;
}

// ------------------------- Inspection fees (Q3) -------------------------

async function feeCollectionHandler(
  tx: Tx,
  app: FastifyInstance,
  event: HandlerCtx,
  collectedBy: "COMPANY" | "TECHNICIAN"
): Promise<PostedResult> {
  const eventType = collectedBy === "COMPANY" ? "INSPECTION_FEE_COMPANY_COLLECTION" : "INSPECTION_FEE_TECHNICIAN_COLLECTION";
  const { userId } = requirePayload<{ userId: string | null }>(event.payload, []);
  const template = await loadTemplate(tx, event.tenantId, eventType);

  const fee = await tx.inspectionFee.findFirst({ where: { id: event.sourceId, tenantId: event.tenantId } });
  if (!fee) throw new AppError(404, "NOT_FOUND", "Inspection fee not found");
  if (fee.status !== "COLLECTED") throw new AppError(409, "FEE_NOT_COLLECTED", `Cannot post a fee in status ${fee.status}`);
  if (fee.collectedBy !== collectedBy) throw new AppError(409, "FEE_COLLECTOR_MISMATCH", `Fee ${fee.feeNumber} was collected by ${fee.collectedBy}, not ${collectedBy}`);

  const entryDate = fee.collectedAt ?? new Date();
  const rate = await resolveExchangeRate(tx, event.tenantId, fee.currency, entryDate);

  const lines: PostingLineSpec[] = template.lines.map((l) => ({
    side: l.side,
    accountCode: l.accountCode,
    amount: new D(fee.amount),
    description: `Inspection fee ${fee.feeNumber} collected by ${collectedBy}${fee.collectionReference ? ` (ref ${fee.collectionReference})` : ""}`.slice(0, 200),
    dims: {
      customerId: fee.customerId,
      propertyId: fee.propertyId,
      technicianId: fee.technicianId,
      serviceCategoryId: fee.categoryId,
    },
  }));

  const spec: PostingSpec = {
    tenantId: event.tenantId,
    userId: userId ?? null,
    sourceType: "INSPECTION_FEE_COLLECTION",
    sourceId: fee.id,
    sourceNumber: fee.feeNumber,
    description: `Inspection fee ${fee.feeNumber} collected by ${collectedBy}`,
    entryDate,
    currency: fee.currency,
    exchangeRate: rate,
    lines,
    idempotencyKey: `${eventType}:InspectionFee:${fee.id}`,
    allowControlAccounts: true, // technician collection posts to the clearing control account
  };

  const posted = await postJournal(app, tx, spec);

  // link the fee to its journal (read-only for business modules)
  if (!fee.journalEntryId) {
    await tx.inspectionFee.update({ where: { id: fee.id }, data: { journalEntryId: posted.entryId } });
  }
  return posted;
}

registerEventHandler("INSPECTION_FEE_COMPANY_COLLECTION", (tx, app, e) => feeCollectionHandler(tx, app, e, "COMPANY"));
registerEventHandler("INSPECTION_FEE_TECHNICIAN_COLLECTION", (tx, app, e) => feeCollectionHandler(tx, app, e, "TECHNICIAN"));

/** Waiver/cancel AFTER the collection posting: mirrored reversal so
 * "waived = no revenue" (Q3) and "cancel undoes the collection". */
async function feeReversalHandler(tx: Tx, app: FastifyInstance, event: HandlerCtx, kind: "WAIVER" | "CANCEL"): Promise<PostedResult | null> {
  const { userId, reason } = requirePayload<{ userId: string | null; reason: string }>(event.payload, ["reason"]);
  const fee = await tx.inspectionFee.findFirst({ where: { id: event.sourceId, tenantId: event.tenantId } });
  if (!fee) throw new AppError(404, "NOT_FOUND", "Inspection fee not found");
  if (kind === "WAIVER" && fee.status !== "WAIVED") throw new AppError(409, "FEE_NOT_WAIVED", `Fee ${fee.feeNumber} is not WAIVED`);
  if (kind === "CANCEL" && fee.status !== "CANCELLED") throw new AppError(409, "FEE_NOT_CANCELLED", `Fee ${fee.feeNumber} is not CANCELLED`);
  if (!fee.journalEntryId) {
    // the collection was never posted (e.g. no fiscal year existed) -
    // nothing to reverse; the event resolves as SKIPPED_BY_RULE
    return null;
  }
  const sourceType = kind === "WAIVER" ? "INSPECTION_FEE_WAIVER_REVERSAL" : "INSPECTION_FEE_CANCEL_REVERSAL";
  const posted = await reverseJournal(app, tx, {
    tenantId: event.tenantId,
    userId: userId ?? null,
    originalId: fee.journalEntryId,
    reason: `${kind === "WAIVER" ? "Fee waived" : "Fee cancelled"} after collection: ${reason}`.slice(0, 400),
    entryDate: fee.waivedReason ? undefined : new Date(),
    sourceTypeOverride: sourceType,
    reversalDescription: `Reversal of fee ${fee.feeNumber} (${kind.toLowerCase()} after collection)`,
  });
  return posted;
}

registerEventHandler("INSPECTION_FEE_WAIVER_REVERSAL", (tx, app, e) => feeReversalHandler(tx, app, e, "WAIVER"));
registerEventHandler("INSPECTION_FEE_CANCEL_REVERSAL", (tx, app, e) => feeReversalHandler(tx, app, e, "CANCEL"));

// ------------------------- Technician rewards (Q6) -------------------------

/** Direction implied by the record type (same rule as PART 02 §7). */
function rewardDirection(recordType: string, explicit?: "INCREASE" | "DECREASE" | null): "INCREASE" | "DECREASE" {
  if (recordType === "APPROVED_DEDUCTION") return "DECREASE";
  if (recordType === "OTHER_ADJUSTMENT") {
    if (!explicit) throw new AppError(400, "DIRECTION_REQUIRED", "Other adjustments require an explicit direction");
    return explicit;
  }
  return "INCREASE";
}

async function rewardHandler(tx: Tx, app: FastifyInstance, event: HandlerCtx): Promise<PostedResult> {
  const { userId } = requirePayload<{ userId: string | null }>(event.payload, []);
  const reward = await tx.technicianReward.findFirst({ where: { id: event.sourceId, tenantId: event.tenantId } });
  if (!reward) throw new AppError(404, "NOT_FOUND", "Technician reward not found");
  if (reward.approvalStatus !== "APPROVED") throw new AppError(409, "REWARD_NOT_APPROVED", `Only APPROVED rewards post (current: ${reward.approvalStatus})`);

  const direction = rewardDirection(reward.recordType, reward.direction as "INCREASE" | "DECREASE" | null);
  const eventType = direction === "INCREASE" ? "TECHNICIAN_REWARD_INCENTIVE" : "TECHNICIAN_REWARD_DEDUCTION";
  const template = await loadTemplate(tx, event.tenantId, eventType);

  const entryDate = reward.approvalDate ?? new Date();
  const rate = await resolveExchangeRate(tx, event.tenantId, reward.currency, entryDate);

  const lines: PostingLineSpec[] = template.lines.map((l) => ({
    side: l.side,
    accountCode: l.accountCode,
    amount: new D(reward.amount),
    description: `Approved ${direction === "INCREASE" ? "incentive" : "deduction"} for technician ${reward.technicianId} (${reward.recordType})`.slice(0, 200),
    dims: { technicianId: reward.technicianId },
  }));

  const posted = await postJournal(app, tx, {
    tenantId: event.tenantId,
    userId: userId ?? null,
    sourceType: "TECHNICIAN_REWARD",
    sourceId: reward.id,
    sourceNumber: reward.relatedWorkOrderRef ?? null,
    description: `Technician reward ${reward.id.slice(-8)} (${direction === "INCREASE" ? "incentive" : "deduction"}) approved`,
    entryDate,
    currency: reward.currency,
    exchangeRate: rate,
    lines,
    idempotencyKey: `${eventType}:TechnicianReward:${reward.id}`,
    allowControlAccounts: true, // posts to the technician payable control account
  });

  // link + open item (incentives create technician payables; deductions
  // recover payables at settlement - documented in LEDGERS_AND_AGING.md)
  if (!reward.journalEntryId) {
    await tx.technicianReward.update({ where: { id: reward.id }, data: { journalEntryId: posted.entryId } });
  }
  if (direction === "INCREASE") {
    await tx.technicianOpenItem.upsert({
      where: { tenantId_originType_originId: { tenantId: event.tenantId, originType: "TECHNICIAN_REWARD", originId: reward.id } },
      update: {},
      create: {
        tenantId: event.tenantId,
        technicianId: reward.technicianId,
        originType: "TECHNICIAN_REWARD",
        originId: reward.id,
        dueDate: entryDate, // settlement terms arrive with PART 06
        originalAmount: roundMoney(new D(reward.amount).times(rate)),
        openAmount: roundMoney(new D(reward.amount).times(rate)),
        currency: "EGP", // open items track base-currency exposure
        status: "OPEN",
        journalEntryId: posted.entryId,
      },
    });
  }
  return posted;
}

registerEventHandler("TECHNICIAN_REWARD_INCENTIVE", rewardHandler);
registerEventHandler("TECHNICIAN_REWARD_DEDUCTION", rewardHandler);

// ------------------------- Technician cash remittances -------------------------

registerEventHandler("TECHNICIAN_CASH_REMITTANCE", async (tx, app, event): Promise<PostedResult> => {
  const { userId } = requirePayload<{ userId: string | null }>(event.payload, []);
  const remittance = await tx.technicianCashRemittance.findFirst({ where: { id: event.sourceId, tenantId: event.tenantId } });
  if (!remittance) throw new AppError(404, "NOT_FOUND", "Remittance not found");
  if (remittance.status !== "RECEIVED") throw new AppError(409, "REMITTANCE_NOT_RECEIVED", `Cannot post a ${remittance.status} remittance`);

  const template = await loadTemplate(tx, event.tenantId, "TECHNICIAN_CASH_REMITTANCE");
  const entryDate = remittance.receivedAt ?? new Date();
  const rate = await resolveExchangeRate(tx, event.tenantId, remittance.currency, entryDate);

  // Dr side: CASH_BY_METHOD resolves via the template's accounts
  const debitCode = remittance.method === "CASH" ? template.cashAccountCode : template.bankAccountCode;
  if (!debitCode) throw new AppError(500, "POSTING_RULE_INVALID", "Remittance rule template is missing cash/bank account codes");

  const lines: PostingLineSpec[] = [
    {
      side: "DEBIT",
      accountCode: debitCode,
      amount: new D(remittance.amount),
      description: `Remittance ${remittance.remittanceNumber} received (${remittance.method})`.slice(0, 200),
      dims: { technicianId: remittance.technicianId },
    },
    ...template.lines
      .filter((l) => l.side === "CREDIT" && l.accountCode)
      .map((l) => ({
        side: "CREDIT" as const,
        accountCode: l.accountCode,
        amount: new D(remittance.amount),
        description: `Remittance ${remittance.remittanceNumber} clears technician-held cash`.slice(0, 200),
        dims: { technicianId: remittance.technicianId },
      })),
  ];

  const posted = await postJournal(app, tx, {
    tenantId: event.tenantId,
    userId: userId ?? null,
    sourceType: "TECHNICIAN_CASH_REMITTANCE",
    sourceId: remittance.id,
    sourceNumber: remittance.remittanceNumber,
    description: `Technician cash remittance ${remittance.remittanceNumber} received (${remittance.method})`,
    entryDate,
    currency: remittance.currency,
    exchangeRate: rate,
    lines,
    idempotencyKey: `TECHNICIAN_CASH_REMITTANCE:TechnicianCashRemittance:${remittance.id}`,
    allowControlAccounts: true, // posts to the clearing control account
  });

  if (!remittance.journalEntryId) {
    await tx.technicianCashRemittance.update({ where: { id: remittance.id }, data: { journalEntryId: posted.entryId } });
  }
  return posted;
});

// ------------------------- Accounting-event audit on skip -------------------------

/** Audit row for events recorded directly in a terminal status
 * (SKIPPED_BY_RULE: waived pre-collection, deducted). */
export async function auditSkippedEvent(
  tx: Tx,
  tenantId: string,
  userId: string | null,
  eventType: string,
  sourceId: string,
  reason: string
) {
  await writeAuditOn(tx, {
    tenantId,
    userId,
    module: "accounting",
    action: "EVENT_SKIPPED_BY_RULE",
    entityType: "AccountingEvent",
    entityId: sourceId,
    after: { eventType, reason },
  });
}
