// ============================================================
// PART 06 - Module F: Credit notes and refunds
//
// Credit notes  /api/finance/credit-notes
//   The ONLY way to reduce an issued invoice (posted documents are
//   immutable). Dr Revenue / Dr Output VAT / Cr AR; invoice balance,
//   credited total and the customer open item are adjusted atomically.
//   A credit note never exceeds the invoice's open balance.
// Refunds  /api/finance/refunds
//   Refund of a customer ADVANCE (overpayment) only: Dr Customer
//   Advances / Cr Cash/Bank. Never exceeds the advance's remaining
//   balance. Refunds require approval by default.
// Both: DRAFT -> [PENDING_APPROVAL] -> APPROVED -> POSTED -> REVERSED.
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { listQuerySchema, buildOrderBy, pageWindow, parseBody } from "../../services/list-query.js";
import { getFinanceSettings } from "../../services/settings.js";
import { allocateDocumentNumber } from "../../services/numbering.js";
import { D, roundMoney, type Decimal } from "../commercial/money.js";
import { ZDATE, ZMONEY, cashGlCode, defaultCashBankAccountId, loadFinTemplate, lockTenantKey, money, notFound, postFinance, rateFor, requireState, reverseFinance, toWire } from "./common.js";

const cnSchema = z.object({
  invoiceId: z.string().min(1),
  reason: z.string().trim().min(3).max(500),
  amount: ZMONEY,
  taxAmount: ZMONEY.optional(),
  creditDate: ZDATE.optional(),
});
const rfSchema = z.object({
  advanceId: z.string().min(1),
  amount: ZMONEY,
  method: z.enum(["CASH", "BANK"]),
  cashBankAccountId: z.string().min(1).optional(),
  refundDate: ZDATE.optional(),
  reason: z.string().trim().max(500).optional(),
});
const reasonSchema = z.object({ reason: z.string().trim().min(3).max(500) });

function recalcInvoiceStatus(inv: { grandTotal: Decimal; amountPaid: Decimal; creditedTotal: Decimal }) {
  const balance = roundMoney(new D(inv.grandTotal).minus(new D(inv.creditedTotal)).minus(new D(inv.amountPaid)));
  const paidOrCredited = new D(inv.amountPaid).plus(new D(inv.creditedTotal));
  const status = balance.isZero() ? (new D(inv.amountPaid).greaterThan(0) ? "PAID" : "CREDITED") : paidOrCredited.greaterThan(0) ? "PARTIALLY_PAID" : "ISSUED";
  return { balance, status: status as "PAID" | "CREDITED" | "PARTIALLY_PAID" | "ISSUED" };
}

export default async function adjustmentRoutes(app: FastifyInstance) {
  // ================= Credit notes =================
  const cnView = { preHandler: [app.requirePermission("credit_notes.create")] };
  app.get("/credit-notes", cnView, async (req) => {
    const q = listQuerySchema.extend({ status: z.string().optional(), invoiceId: z.string().optional(), customerId: z.string().optional() }).parse(req.query);
    const where = {
      tenantId: req.user!.tenantId,
      ...(q.status ? { status: { in: q.status.split(",") as unknown as never[] } } : {}),
      ...(q.invoiceId ? { invoiceId: q.invoiceId } : {}),
    };
    const [total, items] = await Promise.all([
      app.prisma.creditNote.count({ where }),
      app.prisma.creditNote.findMany({ where, orderBy: buildOrderBy(q, { creditDate: "creditDate", creditNoteNumber: "creditNoteNumber", createdAt: "createdAt" }), ...pageWindow(q) }),
    ]);
    let invoices: { id: string; invoiceNumber: string; customerId: string; currency: string }[] = [];
    if (q.customerId) {
      invoices = await app.prisma.customerInvoice.findMany({ where: { tenantId: req.user!.tenantId, customerId: q.customerId }, select: { id: true, invoiceNumber: true, customerId: true, currency: true } });
    }
    const filtered = q.customerId ? items.filter((i) => invoices.some((v) => v.id === i.invoiceId)) : items;
    return { total: q.customerId ? filtered.length : total, page: q.page, limit: q.limit, items: toWire(filtered) };
  });

  app.get<{ Params: { id: string } }>("/credit-notes/:id", cnView, async (req) => {
    const c = await app.prisma.creditNote.findFirst({ where: { id: req.params.id, tenantId: req.user!.tenantId } });
    if (!c) notFound("Credit note");
    const invoice = await app.prisma.customerInvoice.findFirst({ where: { id: c!.invoiceId, tenantId: req.user!.tenantId } });
    return toWire({ ...c, invoice });
  });

  app.post("/credit-notes", { preHandler: [app.requirePermission("credit_notes.create")] }, async (req, reply) => {
    const body = parseBody(cnSchema, req.body);
    const tenantId = req.user!.tenantId;
    const settings = await getFinanceSettings(app, tenantId);
    const amount = new D(body.amount);
    const tax = new D(body.taxAmount ?? "0");
    const total = roundMoney(amount.plus(tax));
    if (!total.greaterThan(0)) throw new AppError(400, "INVALID_AMOUNT", "Credit note total must be greater than zero");
    const created = await app.prisma.$transaction(async (tx) => {
      await lockTenantKey(tx, `invoice:${tenantId}:${body.invoiceId}`);
      const inv = await tx.customerInvoice.findFirst({ where: { id: body.invoiceId, tenantId } });
      if (!inv) notFound("Invoice");
      requireState(inv!.status, ["ISSUED", "PARTIALLY_PAID", "PAID", "CREDITED"], `Invoice ${inv!.invoiceNumber}`);
      if (total.greaterThan(new D(inv!.balance))) throw new AppError(409, "CREDIT_EXCEEDS_BALANCE", `Credit note total ${total} exceeds the open balance of ${inv!.invoiceNumber} (${inv!.balance})`);
      const creditNoteNumber = await allocateDocumentNumber(app, tenantId, "CREDIT_NOTE", new Date(), tx);
      return tx.creditNote.create({
        data: { tenantId, creditNoteNumber, status: "DRAFT", invoiceId: inv!.id, reason: body.reason, amount, taxAmount: tax, total, currency: inv!.currency, exchangeRate: new D(1), creditDate: body.creditDate ?? null, approvalRequired: settings.creditNotes.requireApproval, createdBy: req.user!.id, updatedBy: req.user!.id },
      });
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: "CREDIT_NOTE_CREATED", entityType: "CreditNote", entityId: created.id, after: { creditNoteNumber: created.creditNoteNumber, total: total.toString(), invoiceId: created.invoiceId }, ...requestMeta(req) });
    reply.status(201);
    return toWire(created);
  });

  app.post<{ Params: { id: string } }>("/credit-notes/:id/submit", { preHandler: [app.requirePermission("credit_notes.create")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const c = await app.prisma.creditNote.findFirst({ where: { id: req.params.id, tenantId } });
    if (!c) notFound("Credit note");
    requireState(c!.status, ["DRAFT"], "Credit note");
    const updated = await app.prisma.creditNote.update({ where: { id: c!.id }, data: { status: c!.approvalRequired ? "PENDING_APPROVAL" : "APPROVED", updatedBy: req.user!.id } });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: "CREDIT_NOTE_SUBMITTED", entityType: "CreditNote", entityId: c!.id, after: { status: updated.status }, ...requestMeta(req) });
    return toWire(updated);
  });

  app.post<{ Params: { id: string } }>("/credit-notes/:id/approve", { preHandler: [app.requirePermission("credit_notes.approve")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const c = await app.prisma.creditNote.findFirst({ where: { id: req.params.id, tenantId } });
    if (!c) notFound("Credit note");
    requireState(c!.status, ["PENDING_APPROVAL"], "Credit note");
    if (c!.createdBy === req.user!.id) throw new AppError(409, "FOUR_EYES_VIOLATION", "The creator cannot approve the credit note they created");
    const updated = await app.prisma.creditNote.update({ where: { id: c!.id }, data: { status: "APPROVED", approvedBy: req.user!.id, approvedAt: new Date(), updatedBy: req.user!.id } });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: "CREDIT_NOTE_APPROVED", entityType: "CreditNote", entityId: c!.id, ...requestMeta(req) });
    return toWire(updated);
  });

  app.post<{ Params: { id: string } }>("/credit-notes/:id/post", { preHandler: [app.requirePermission("credit_notes.post")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const result = await app.prisma.$transaction(async (tx) => {
      const c = await tx.creditNote.findFirst({ where: { id: req.params.id, tenantId } });
      if (!c) notFound("Credit note");
      requireState(c!.status, ["APPROVED"], "Credit note");
      await lockTenantKey(tx, `invoice:${tenantId}:${c!.invoiceId}`);
      const inv = await tx.customerInvoice.findFirst({ where: { id: c!.invoiceId, tenantId } });
      if (!inv) notFound("Invoice");
      requireState(inv!.status, ["ISSUED", "PARTIALLY_PAID", "PAID", "CREDITED"], `Invoice ${inv!.invoiceNumber}`);
      const total = new D(c!.total);
      if (total.greaterThan(new D(inv!.balance))) throw new AppError(409, "CREDIT_EXCEEDS_BALANCE", `Credit note total ${total} exceeds the open balance of ${inv!.invoiceNumber} (${inv!.balance})`);
      const creditDate = c!.creditDate ?? new Date();
      const rate = await rateFor(tx, tenantId, c!.currency, creditDate);
      const posted = await postFinance(app, tx, {
        tenantId,
        userId: req.user!.id,
        sourceType: "CREDIT_NOTE",
        sourceId: c!.id,
        sourceNumber: c!.creditNoteNumber,
        description: `Credit note ${c!.creditNoteNumber} against invoice ${inv!.invoiceNumber}: ${c!.reason}`.slice(0, 200),
        entryDate: creditDate,
        currency: c!.currency,
        rate,
        eventType: "CREDIT_NOTE",
        amounts: { REVENUE: new D(c!.amount), VAT: new D(c!.taxAmount), AR: total },
        dims: { customerId: inv!.customerId, quotationId: inv!.quotationId, serviceCategoryId: inv!.categoryId },
        idempotencyKey: `CREDIT_NOTE:CreditNote:${c!.id}:POST`,
      });
      const next = recalcInvoiceStatus({ grandTotal: new D(inv!.grandTotal), amountPaid: new D(inv!.amountPaid), creditedTotal: new D(inv!.creditedTotal).plus(total) });
      await tx.customerInvoice.update({ where: { id: inv!.id }, data: { creditedTotal: roundMoney(new D(inv!.creditedTotal).plus(total)), balance: next.balance, status: next.status, updatedBy: req.user!.id } });
      const oi = await tx.customerOpenItem.findFirst({ where: { tenantId, originType: "CUSTOMER_INVOICE", originId: inv!.id } });
      if (oi && oi.status === "OPEN") {
        const open = roundMoney(new D(oi.openAmount).minus(total));
        await tx.customerOpenItem.update({ where: { id: oi.id }, data: { openAmount: open.lessThan(0) ? new D(0) : open, status: open.lessThanOrEqualTo(0) ? "SETTLED" : "OPEN" } });
      }
      return { creditNote: await tx.creditNote.update({ where: { id: c!.id }, data: { status: "POSTED", postedBy: req.user!.id, postedAt: new Date(), creditDate, journalEntryId: posted.entryId, exchangeRate: rate, updatedBy: req.user!.id } }), posted, invoiceStatus: next.status };
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: "CREDIT_NOTE_POSTED", entityType: "CreditNote", entityId: result.creditNote.id, after: { creditNoteNumber: result.creditNote.creditNoteNumber, total: result.creditNote.total.toString(), journal: result.posted.entryNumber, invoiceStatus: result.invoiceStatus }, ...requestMeta(req) });
    return toWire({ ...result.creditNote, journalEntryNumber: result.posted.entryNumber, invoiceStatus: result.invoiceStatus });
  });

  app.post<{ Params: { id: string } }>("/credit-notes/:id/reverse", { preHandler: [app.requirePermission("credit_notes.approve")] }, async (req) => {
    const body = parseBody(reasonSchema, req.body);
    const tenantId = req.user!.tenantId;
    const updated = await app.prisma.$transaction(async (tx) => {
      const c = await tx.creditNote.findFirst({ where: { id: req.params.id, tenantId } });
      if (!c) notFound("Credit note");
      requireState(c!.status, ["POSTED"], "Credit note");
      await lockTenantKey(tx, `invoice:${tenantId}:${c!.invoiceId}`);
      const inv = await tx.customerInvoice.findFirst({ where: { id: c!.invoiceId, tenantId } });
      if (!inv) notFound("Invoice");
      if (c!.journalEntryId) await reverseFinance(app, tx, { tenantId, userId: req.user!.id, originalId: c!.journalEntryId, reason: `Credit note ${c!.creditNoteNumber} reversed: ${body.reason}`, description: `Reversal of credit note ${c!.creditNoteNumber}`, sourceTypeOverride: "CREDIT_NOTE" });
      const next = recalcInvoiceStatus({ grandTotal: new D(inv!.grandTotal), amountPaid: new D(inv!.amountPaid), creditedTotal: roundMoney(new D(inv!.creditedTotal).minus(new D(c!.total))) });
      await tx.customerInvoice.update({ where: { id: inv!.id }, data: { creditedTotal: roundMoney(new D(inv!.creditedTotal).minus(new D(c!.total))), balance: next.balance, status: next.status, updatedBy: req.user!.id } });
      const oi = await tx.customerOpenItem.findFirst({ where: { tenantId, originType: "CUSTOMER_INVOICE", originId: inv!.id } });
      if (oi) await tx.customerOpenItem.update({ where: { id: oi.id }, data: { openAmount: roundMoney(new D(oi.openAmount).plus(new D(c!.total))), status: "OPEN" } });
      return tx.creditNote.update({ where: { id: c!.id }, data: { status: "REVERSED", reversedBy: req.user!.id, reversedAt: new Date(), reversalReason: body.reason, updatedBy: req.user!.id } });
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: "CREDIT_NOTE_REVERSED", entityType: "CreditNote", entityId: updated.id, after: { reason: body.reason }, ...requestMeta(req) });
    return toWire(updated);
  });

  // ================= Refunds =================
  const rfView = { preHandler: [app.requirePermission("refunds.create")] };
  app.get("/refunds", rfView, async (req) => {
    const q = listQuerySchema.extend({ status: z.string().optional(), customerId: z.string().optional() }).parse(req.query);
    const where = { tenantId: req.user!.tenantId, ...(q.status ? { status: { in: q.status.split(",") as unknown as never[] } } : {}), ...(q.customerId ? { customerId: q.customerId } : {}) };
    const [total, items] = await Promise.all([app.prisma.refund.count({ where }), app.prisma.refund.findMany({ where, orderBy: buildOrderBy(q, { refundDate: "refundDate", refundNumber: "refundNumber", createdAt: "createdAt" }), ...pageWindow(q) })]);
    return { total, page: q.page, limit: q.limit, items: toWire(items) };
  });
  app.get<{ Params: { id: string } }>("/refunds/:id", rfView, async (req) => {
    const r = await app.prisma.refund.findFirst({ where: { id: req.params.id, tenantId: req.user!.tenantId } });
    if (!r) notFound("Refund");
    const [customer, advance] = await Promise.all([app.prisma.customer.findFirst({ where: { id: r!.customerId, tenantId: req.user!.tenantId } }), app.prisma.customerAdvance.findFirst({ where: { id: r!.advanceId, tenantId: req.user!.tenantId } })]);
    return toWire({ ...r, customer, advance });
  });
  app.post("/refunds", { preHandler: [app.requirePermission("refunds.create")] }, async (req, reply) => {
    const body = parseBody(rfSchema, req.body);
    const tenantId = req.user!.tenantId;
    const settings = await getFinanceSettings(app, tenantId);
    const amount = new D(body.amount);
    if (!amount.greaterThan(0)) throw new AppError(400, "INVALID_AMOUNT", "Refund amount must be greater than zero");
    const adv = await app.prisma.customerAdvance.findFirst({ where: { id: body.advanceId, tenantId } });
    if (!adv) notFound("Customer advance");
    requireState(adv!.status, ["OPEN", "PARTIALLY_REFUNDED"], "Customer advance");
    if (amount.greaterThan(new D(adv!.remaining))) throw new AppError(409, "REFUND_EXCEEDS_ADVANCE", `Refund ${amount} exceeds the advance balance (${adv!.remaining})`);
    if (body.cashBankAccountId) {
      const a = await app.prisma.cashBankAccount.findFirst({ where: { id: body.cashBankAccountId, tenantId, status: "ACTIVE" } });
      if (!a) throw new AppError(400, "INVALID_CASH_ACCOUNT", "Cash/bank account does not exist or is not ACTIVE");
      if (a.kind !== body.method) throw new AppError(400, "CASH_ACCOUNT_KIND_MISMATCH", `Method ${body.method} requires a ${body.method} account`);
    }
    const cashBankAccountId = body.cashBankAccountId ?? (await defaultCashBankAccountId(app.prisma, tenantId, body.method));
    const created = await app.prisma.$transaction(async (tx) => {
      await lockTenantKey(tx, `refund-create:${tenantId}:${adv!.id}`);
      const refundNumber = await allocateDocumentNumber(app, tenantId, "REFUND", new Date(), tx);
      return tx.refund.create({ data: { tenantId, refundNumber, status: "DRAFT", customerId: adv!.customerId, advanceId: adv!.id, amount, currency: adv!.currency, exchangeRate: new D(1), method: body.method, cashBankAccountId, refundDate: body.refundDate ?? null, reason: body.reason ?? null, approvalRequired: settings.refunds.requireApproval, createdBy: req.user!.id, updatedBy: req.user!.id } });
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: "REFUND_CREATED", entityType: "Refund", entityId: created.id, after: { refundNumber: created.refundNumber, amount: amount.toString() }, ...requestMeta(req) });
    reply.status(201);
    return toWire(created);
  });
  app.post<{ Params: { id: string } }>("/refunds/:id/submit", { preHandler: [app.requirePermission("refunds.create")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const r = await app.prisma.refund.findFirst({ where: { id: req.params.id, tenantId } });
    if (!r) notFound("Refund");
    requireState(r!.status, ["DRAFT"], "Refund");
    const updated = await app.prisma.refund.update({ where: { id: r!.id }, data: { status: r!.approvalRequired ? "PENDING_APPROVAL" : "APPROVED", updatedBy: req.user!.id } });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: "REFUND_SUBMITTED", entityType: "Refund", entityId: r!.id, after: { status: updated.status }, ...requestMeta(req) });
    return toWire(updated);
  });
  app.post<{ Params: { id: string } }>("/refunds/:id/approve", { preHandler: [app.requirePermission("refunds.approve")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const r = await app.prisma.refund.findFirst({ where: { id: req.params.id, tenantId } });
    if (!r) notFound("Refund");
    requireState(r!.status, ["PENDING_APPROVAL"], "Refund");
    if (r!.createdBy === req.user!.id) throw new AppError(409, "FOUR_EYES_VIOLATION", "The creator cannot approve the refund they created");
    const updated = await app.prisma.refund.update({ where: { id: r!.id }, data: { status: "APPROVED", approvedBy: req.user!.id, approvedAt: new Date(), updatedBy: req.user!.id } });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: "REFUND_APPROVED", entityType: "Refund", entityId: r!.id, ...requestMeta(req) });
    return toWire(updated);
  });
  app.post<{ Params: { id: string } }>("/refunds/:id/post", { preHandler: [app.requirePermission("refunds.post")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const result = await app.prisma.$transaction(async (tx) => {
      const r = await tx.refund.findFirst({ where: { id: req.params.id, tenantId } });
      if (!r) notFound("Refund");
      requireState(r!.status, ["APPROVED"], "Refund");
      await lockTenantKey(tx, `refund:${tenantId}:${r!.id}`);
      const adv = await tx.customerAdvance.findFirst({ where: { id: r!.advanceId, tenantId } });
      if (!adv) notFound("Customer advance");
      requireState(adv!.status, ["OPEN", "PARTIALLY_REFUNDED"], "Customer advance");
      const amount = new D(r!.amount);
      if (amount.greaterThan(new D(adv!.remaining))) throw new AppError(409, "REFUND_EXCEEDS_ADVANCE", `Refund ${amount} exceeds the advance balance (${adv!.remaining})`);
      const refundDate = r!.refundDate ?? new Date();
      const rate = await rateFor(tx, tenantId, r!.currency, refundDate);
      const template = await loadFinTemplate(tx, tenantId, "REFUND");
      const cashCode = await cashGlCode(tx, tenantId, r!.method as "CASH" | "BANK", r!.cashBankAccountId, template);
      const posted = await postFinance(app, tx, {
        tenantId,
        userId: req.user!.id,
        sourceType: "REFUND",
        sourceId: r!.id,
        sourceNumber: r!.refundNumber,
        description: `Refund ${r!.refundNumber} of customer advance${r!.reason ? `: ${r!.reason}` : ""}`.slice(0, 200),
        entryDate: refundDate,
        currency: r!.currency,
        rate,
        eventType: "REFUND",
        amounts: { ADVANCES: amount, CASH_BY_METHOD: amount },
        cashGlCode: cashCode,
        dims: { customerId: r!.customerId },
        idempotencyKey: `REFUND:Refund:${r!.id}:POST`,
      });
      const remaining = roundMoney(new D(adv!.remaining).minus(amount));
      await tx.customerAdvance.update({ where: { id: adv!.id }, data: { refundedAmount: roundMoney(new D(adv!.refundedAmount).plus(amount)), remaining, status: remaining.isZero() ? "REFUNDED" : "PARTIALLY_REFUNDED" } });
      return { refund: await tx.refund.update({ where: { id: r!.id }, data: { status: "POSTED", postedBy: req.user!.id, postedAt: new Date(), refundDate, journalEntryId: posted.entryId, exchangeRate: rate, updatedBy: req.user!.id } }), posted };
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: "REFUND_POSTED", entityType: "Refund", entityId: result.refund.id, after: { refundNumber: result.refund.refundNumber, amount: result.refund.amount.toString(), journal: result.posted.entryNumber }, ...requestMeta(req) });
    return toWire({ ...result.refund, journalEntryNumber: result.posted.entryNumber });
  });
  app.post<{ Params: { id: string } }>("/refunds/:id/reverse", { preHandler: [app.requirePermission("refunds.approve")] }, async (req) => {
    const body = parseBody(reasonSchema, req.body);
    const tenantId = req.user!.tenantId;
    const updated = await app.prisma.$transaction(async (tx) => {
      const r = await tx.refund.findFirst({ where: { id: req.params.id, tenantId } });
      if (!r) notFound("Refund");
      requireState(r!.status, ["POSTED"], "Refund");
      await lockTenantKey(tx, `refund:${tenantId}:${r!.id}`);
      const adv = await tx.customerAdvance.findFirst({ where: { id: r!.advanceId, tenantId } });
      if (!adv) notFound("Customer advance");
      if (r!.journalEntryId) await reverseFinance(app, tx, { tenantId, userId: req.user!.id, originalId: r!.journalEntryId, reason: `Refund ${r!.refundNumber} reversed: ${body.reason}`, description: `Reversal of refund ${r!.refundNumber}`, sourceTypeOverride: "REFUND" });
      const remaining = roundMoney(new D(adv!.remaining).plus(new D(r!.amount)));
      await tx.customerAdvance.update({ where: { id: adv!.id }, data: { refundedAmount: roundMoney(new D(adv!.refundedAmount).minus(new D(r!.amount))), remaining, status: remaining.isZero() ? "REFUNDED" : new D(adv!.refundedAmount).minus(new D(r!.amount)).isZero() ? "OPEN" : "PARTIALLY_REFUNDED" } });
      return tx.refund.update({ where: { id: r!.id }, data: { status: "REVERSED", reversedBy: req.user!.id, reversedAt: new Date(), reversalReason: body.reason, updatedBy: req.user!.id } });
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: "REFUND_REVERSED", entityType: "Refund", entityId: updated.id, after: { reason: body.reason }, ...requestMeta(req) });
    return toWire(updated);
  });
}
