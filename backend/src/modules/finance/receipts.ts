// ============================================================
// PART 06 - Module B: Customer receipts
//
//  GET    /api/finance/receipts                 list
//  GET    /api/finance/receipts/:id             detail
//  GET    /api/finance/customers/:id/advances   open customer advances
//  POST   /api/finance/receipts                 create DRAFT (allocations preview)
//  PATCH  /api/finance/receipts/:id             edit DRAFT
//  POST   /api/finance/receipts/:id/post        POSTED -> allocates (FIFO) + posts cash/bank
//  POST   /api/finance/receipts/:id/reverse     reverse (not yet remitted for technician-collected)
//
// Posting (PART 05 engine):
//   company-collected:     Dr Cash/Bank (by method) / Cr AR (allocated) / Cr Customer Advances (overpayment)
//   technician-collected:  Dr Technician Cash Clearing / Cr AR / Cr Customer Advances
// FIFO = earliest due date, then earliest issue date (F6). Manual
// allocations need receipts.allocate.override. Concurrency is guarded
// by a per-customer advisory lock. Reversal of a technician-collected
// receipt is blocked once any remittance was received afterwards.
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { listQuerySchema, buildOrderBy, pageWindow, parseBody } from "../../services/list-query.js";
import { allocateDocumentNumber } from "../../services/numbering.js";
import { D, roundMoney, type Decimal } from "../commercial/money.js";
import { ZCURRENCY, ZDATE, ZMONEY, cashGlCode, defaultCashBankAccountId, loadFinTemplate, lockTenantKey, money, notFound, postFinance, rateFor, requireReason, requireState, reverseFinance, toWire } from "./common.js";
import { notifyEvent } from "../notifications/queue.js";

const allocSchema = z.object({ invoiceId: z.string().min(1), amount: ZMONEY });
const createSchema = z.object({
  customerId: z.string().min(1),
  collectedBy: z.enum(["COMPANY", "TECHNICIAN"]),
  method: z.enum(["CASH", "BANK"]),
  cashBankAccountId: z.string().min(1).optional(),
  technicianId: z.string().min(1).optional(),
  amount: ZMONEY,
  currency: ZCURRENCY.default("EGP"),
  receiptDate: ZDATE.optional(),
  reference: z.string().trim().max(200).optional(),
  notes: z.string().trim().max(2000).optional(),
  allocations: z.array(allocSchema).max(100).optional(),
});
const patchSchema = z.object({
  cashBankAccountId: z.string().min(1).nullable().optional(),
  technicianId: z.string().min(1).nullable().optional(),
  receiptDate: ZDATE.nullable().optional(),
  reference: z.string().trim().max(200).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
  amount: ZMONEY.optional(),
  method: z.enum(["CASH", "BANK"]).optional(),
  allocations: z.array(allocSchema).max(100).nullable().optional(),
});
const reverseSchema = z.object({ reason: z.string().trim().min(3).max(500) });

function assertPositive(amount: Decimal, what = "Amount") {
  if (!amount.greaterThan(0)) throw new AppError(400, "INVALID_AMOUNT", `${what} must be greater than zero`);
}

async function loadReceipt(app: FastifyInstance, tenantId: string, id: string) {
  const r = await app.prisma.customerReceipt.findFirst({ where: { id, tenantId }, include: { allocations: true } });
  if (!r) notFound("Receipt");
  return r!;
}

/** Validate the draft fields against the customer / invoice data. */
async function validateDraft(app: FastifyInstance, tenantId: string, data: { customerId: string; collectedBy: "COMPANY" | "TECHNICIAN"; method: "CASH" | "BANK"; technicianId?: string | null; cashBankAccountId?: string | null; currency: string; amount: Decimal; allocations: { invoiceId: string; amount: Decimal }[] }, manual: boolean) {
  const customer = await app.prisma.customer.findFirst({ where: { id: data.customerId, tenantId, status: "ACTIVE" } });
  if (!customer) throw new AppError(400, "INVALID_REFERENCE", "Customer does not exist or is not ACTIVE");
  if (data.collectedBy === "TECHNICIAN") {
    if (!data.technicianId) throw new AppError(400, "TECHNICIAN_REQUIRED", "Technician-collected receipts require the collecting technician");
    if (data.method !== "CASH") throw new AppError(400, "TECHNICIAN_METHOD", "Technicians can only collect cash");
    const t = await app.prisma.technician.findFirst({ where: { id: data.technicianId, tenantId, status: "ACTIVE" } });
    if (!t) throw new AppError(400, "INVALID_REFERENCE", "Technician does not exist or is not ACTIVE");
  } else if (data.cashBankAccountId) {
    const a = await app.prisma.cashBankAccount.findFirst({ where: { id: data.cashBankAccountId, tenantId, status: "ACTIVE" } });
    if (!a) throw new AppError(400, "INVALID_CASH_ACCOUNT", "Cash/bank account does not exist or is not ACTIVE");
    if (a.kind !== data.method) throw new AppError(400, "CASH_ACCOUNT_KIND_MISMATCH", `Method ${data.method} requires a ${data.method} account`);
  }
  if (data.allocations.length > 0 && !manual) throw new AppError(403, "FORBIDDEN", "Manual allocation requires the receipts.allocate.override permission");
  let sum = new D(0);
  for (const a of data.allocations) {
    const amt = new D(a.amount);
    assertPositive(amt, "Allocation amount");
    const inv = await app.prisma.customerInvoice.findFirst({ where: { id: a.invoiceId, tenantId, customerId: data.customerId } });
    if (!inv) throw new AppError(400, "INVALID_REFERENCE", "Allocation target invoice does not belong to this customer");
    requireState(inv!.status, ["ISSUED", "PARTIALLY_PAID"], `Invoice ${inv!.invoiceNumber}`);
    if (inv!.currency !== data.currency) throw new AppError(409, "CURRENCY_MISMATCH", `Invoice ${inv!.invoiceNumber} is in ${inv!.currency}; receipts must be in the same currency`);
    if (amt.greaterThan(new D(inv!.balance))) throw new AppError(409, "OVER_ALLOCATION", `Allocation exceeds the open balance of ${inv!.invoiceNumber} (${inv!.balance})`);
    sum = sum.plus(amt);
  }
  if (sum.greaterThan(data.amount)) throw new AppError(409, "OVER_ALLOCATION", "Allocated amount exceeds the receipt amount");
}

export default async function receiptRoutes(app: FastifyInstance) {
  const view = { preHandler: [app.requirePermission("receipts.view")] };

  app.get("/receipts", view, async (req) => {
    const q = listQuerySchema.extend({ status: z.string().optional(), customerId: z.string().optional(), technicianId: z.string().optional(), from: ZDATE.optional(), to: ZDATE.optional() }).parse(req.query);
    const where = {
      tenantId: req.user!.tenantId,
      ...(q.status ? { status: { in: q.status.split(",") as unknown as never[] } } : {}),
      ...(q.customerId ? { customerId: q.customerId } : {}),
      ...(q.technicianId ? { technicianId: q.technicianId } : {}),
      ...(q.from || q.to ? { receiptDate: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) } } : {}),
    };
    const [total, items] = await Promise.all([
      app.prisma.customerReceipt.count({ where }),
      app.prisma.customerReceipt.findMany({ where, orderBy: buildOrderBy(q, { receiptDate: "receiptDate", receiptNumber: "receiptNumber", createdAt: "createdAt" }), ...pageWindow(q) }),
    ]);
    return { total, page: q.page, limit: q.limit, items: toWire(items) };
  });

  app.get<{ Params: { id: string } }>("/receipts/:id", view, async (req) => {
    const r = await loadReceipt(app, req.user!.tenantId, req.params.id);
    const [customer, technician, cashBankAccount] = await Promise.all([
      app.prisma.customer.findFirst({ where: { id: r.customerId, tenantId: req.user!.tenantId } }),
      r.technicianId ? app.prisma.technician.findFirst({ where: { id: r.technicianId, tenantId: req.user!.tenantId } }) : null,
      r.cashBankAccountId ? app.prisma.cashBankAccount.findFirst({ where: { id: r.cashBankAccountId, tenantId: req.user!.tenantId } }) : null,
    ]);
    const invoices = r.allocations.length ? await app.prisma.customerInvoice.findMany({ where: { tenantId: req.user!.tenantId, id: { in: r.allocations.map((a) => a.invoiceId).filter((x): x is string => !!x) } } }) : [];
    return toWire({ ...r, customer, technician, cashBankAccount, allocations: r.allocations.map((a) => ({ ...a, invoice: invoices.find((i) => i.id === a.invoiceId) ?? null })) });
  });

  app.get<{ Params: { id: string } }>("/customers/:id/advances", { preHandler: [app.requirePermission("statements.view")] }, async (req) => {
    const items = await app.prisma.customerAdvance.findMany({ where: { tenantId: req.user!.tenantId, customerId: req.params.id, status: { in: ["OPEN", "PARTIALLY_REFUNDED"] } }, orderBy: { createdAt: "asc" } });
    return toWire(items);
  });

  // ---------------- Create ----------------
  app.post("/receipts", { preHandler: [app.requirePermission("receipts.create")] }, async (req, reply) => {
    const body = parseBody(createSchema, req.body);
    const tenantId = req.user!.tenantId;
    const amount = new D(body.amount);
    assertPositive(amount);
    const manual = (body.allocations?.length ?? 0) > 0;
    if (manual && !req.user!.permissions.has("receipts.allocate.override")) throw new AppError(403, "FORBIDDEN", "Missing permission: receipts.allocate.override");
    await validateDraft(app, tenantId, { ...body, amount, allocations: (body.allocations ?? []).map((a) => ({ invoiceId: a.invoiceId, amount: new D(a.amount) })) }, manual);
    const cashBankAccountId = body.collectedBy === "COMPANY" ? body.cashBankAccountId ?? (await defaultCashBankAccountId(app.prisma, tenantId, body.method)) : null;

    const created = await app.prisma.$transaction(async (tx) => {
      await lockTenantKey(tx, `receipt-create:${tenantId}:${body.customerId}`);
      const receiptNumber = await allocateDocumentNumber(app, tenantId, "RECEIPT", new Date(), tx);
      return tx.customerReceipt.create({
        data: {
          tenantId,
          receiptNumber,
          status: "DRAFT",
          customerId: body.customerId,
          collectedBy: body.collectedBy,
          method: body.method,
          cashBankAccountId,
          technicianId: body.technicianId ?? null,
          amount,
          currency: body.currency,
          exchangeRate: new D(1),
          receiptDate: body.receiptDate ?? null,
          reference: body.reference ?? null,
          notes: body.notes ?? null,
          manualAllocation: manual,
          createdBy: req.user!.id,
          updatedBy: req.user!.id,
          ...(manual ? { allocations: { create: body.allocations!.map((a) => ({ tenantId, invoiceId: a.invoiceId, customerId: body.customerId, amount: new D(a.amount) })) } } : {}),
        },
        include: { allocations: true },
      });
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: "RECEIPT_CREATED", entityType: "CustomerReceipt", entityId: created.id, after: { receiptNumber: created.receiptNumber, amount: amount.toString(), collectedBy: body.collectedBy, method: body.method }, ...requestMeta(req) });
    reply.status(201);
    return toWire(created);
  });

  // ---------------- Update DRAFT ----------------
  app.patch<{ Params: { id: string } }>("/receipts/:id", { preHandler: [app.requirePermission("receipts.create")] }, async (req) => {
    const body = parseBody(patchSchema, req.body);
    const tenantId = req.user!.tenantId;
    const r = await loadReceipt(app, tenantId, req.params.id);
    requireState(r.status, ["DRAFT"], "Receipt");
    const amount = body.amount !== undefined ? new D(body.amount) : new D(r.amount);
    if (body.amount !== undefined) assertPositive(amount);
    const method = body.method ?? (r.method as "CASH" | "BANK");
    const technicianId = body.technicianId !== undefined ? body.technicianId : r.technicianId;
    const cashBankAccountId = body.cashBankAccountId !== undefined ? body.cashBankAccountId : r.cashBankAccountId;
    const manual = body.allocations != null ? body.allocations.length > 0 : r.manualAllocation;
    const allocations = body.allocations != null ? body.allocations.map((a) => ({ invoiceId: a.invoiceId, amount: new D(a.amount) })) : r.allocations.map((a) => ({ invoiceId: a.invoiceId!, amount: new D(a.amount) }));
    if (manual && !req.user!.permissions.has("receipts.allocate.override")) throw new AppError(403, "FORBIDDEN", "Missing permission: receipts.allocate.override");
    await validateDraft(app, tenantId, { customerId: r.customerId, collectedBy: r.collectedBy as "COMPANY" | "TECHNICIAN", method, technicianId, cashBankAccountId, currency: r.currency, amount, allocations }, manual);
    const updated = await app.prisma.$transaction(async (tx) => {
      await lockTenantKey(tx, `receipt:${tenantId}:${r.id}`);
      await tx.receiptAllocation.deleteMany({ where: { tenantId, receiptId: r.id } });
      return tx.customerReceipt.update({
        where: { id: r.id },
        data: {
          amount,
          method,
          technicianId,
          cashBankAccountId: r.collectedBy === "COMPANY" ? cashBankAccountId : null,
          receiptDate: body.receiptDate !== undefined ? body.receiptDate : r.receiptDate,
          reference: body.reference !== undefined ? body.reference : r.reference,
          notes: body.notes !== undefined ? body.notes : r.notes,
          manualAllocation: manual,
          updatedBy: req.user!.id,
          ...(allocations.length ? { allocations: { create: allocations.map((a) => ({ tenantId, invoiceId: a.invoiceId, customerId: r.customerId, amount: a.amount })) } } : {}),
        },
        include: { allocations: true },
      });
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: "RECEIPT_UPDATED", entityType: "CustomerReceipt", entityId: r.id, before: { amount: r.amount.toString() }, after: { amount: amount.toString() }, ...requestMeta(req) });
    return toWire(updated);
  });

  // ---------------- Post ----------------
  app.post<{ Params: { id: string } }>("/receipts/:id/post", { preHandler: [app.requirePermission("receipts.post")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const result = await app.prisma.$transaction(async (tx) => {
      const r0 = await tx.customerReceipt.findFirst({ where: { id: req.params.id, tenantId } });
      if (!r0) notFound("Receipt");
      requireState(r0!.status, ["DRAFT"], "Receipt");
      await lockTenantKey(tx, `receipt:${tenantId}:${r0!.id}`);
      await lockTenantKey(tx, `ar:${tenantId}:${r0!.customerId}`); // per-customer FIFO serialization
      const r = await loadReceipt(app, tenantId, r0!.id);
      const amount = new D(r.amount);
      assertPositive(amount, "Receipt amount");

      // planned allocations: manual ones, else FIFO over open invoices
      let plan: { invoiceId: string; amount: Decimal }[] = [];
      if (r.manualAllocation) {
        plan = r.allocations.filter((a) => a.invoiceId).map((a) => ({ invoiceId: a.invoiceId!, amount: new D(a.amount) }));
        for (const p of plan) {
          const inv = await tx.customerInvoice.findFirst({ where: { id: p.invoiceId, tenantId, customerId: r.customerId } });
          if (!inv) throw new AppError(400, "INVALID_REFERENCE", "Allocation target invoice does not belong to this customer");
          requireState(inv!.status, ["ISSUED", "PARTIALLY_PAID"], `Invoice ${inv!.invoiceNumber}`);
          if (inv!.currency !== r.currency) throw new AppError(409, "CURRENCY_MISMATCH", `Invoice ${inv!.invoiceNumber} is in ${inv!.currency}`);
          if (p.amount.greaterThan(new D(inv!.balance))) throw new AppError(409, "OVER_ALLOCATION", `Allocation exceeds the open balance of ${inv!.invoiceNumber}`);
        }
      } else {
        let remaining = amount;
        const open = await tx.customerInvoice.findMany({ where: { tenantId, customerId: r.customerId, status: { in: ["ISSUED", "PARTIALLY_PAID"] }, balance: { gt: 0 }, currency: r.currency }, orderBy: [{ dueDate: "asc" }, { issueDate: "asc" }, { createdAt: "asc" }] });
        for (const inv of open) {
          if (remaining.lessThanOrEqualTo(0)) break;
          const take = remaining.lessThan(new D(inv.balance)) ? remaining : new D(inv.balance);
          plan.push({ invoiceId: inv.id, amount: roundMoney(take) });
          remaining = roundMoney(remaining.minus(take));
        }
      }
      let allocated = new D(0);
      const applied: { invoiceNumber: string; amount: string }[] = [];
      for (const p of plan) {
        const inv = (await tx.customerInvoice.findFirst({ where: { id: p.invoiceId, tenantId } }))!;
        const paid = roundMoney(new D(inv.amountPaid).plus(p.amount));
        const balance = roundMoney(new D(inv.grandTotal).minus(new D(inv.creditedTotal)).minus(paid));
        if (balance.lessThan(0)) throw new AppError(409, "OVER_ALLOCATION", `Allocation exceeds the balance of ${inv.invoiceNumber}`);
        await tx.customerInvoice.update({ where: { id: inv.id }, data: { amountPaid: paid, balance, status: balance.isZero() ? "PAID" : "PARTIALLY_PAID", updatedBy: req.user!.id } });
        await tx.receiptAllocation.updateMany({ where: { tenantId, receiptId: r.id, invoiceId: inv.id }, data: {} });
        const oi = await tx.customerOpenItem.findFirst({ where: { tenantId, originType: "CUSTOMER_INVOICE", originId: inv.id } });
        if (oi && oi.status === "OPEN") {
          const next = roundMoney(new D(oi.openAmount).minus(p.amount));
          if (next.lessThan(0)) throw new AppError(409, "OVER_ALLOCATION", "Allocation exceeds the open item amount");
          await tx.customerOpenItem.update({ where: { id: oi.id }, data: { openAmount: next, status: next.isZero() ? "SETTLED" : "OPEN" } });
        }
        allocated = allocated.plus(p.amount);
        applied.push({ invoiceNumber: inv.invoiceNumber, amount: p.amount.toString() });
      }
      allocated = roundMoney(allocated);
      const leftover = roundMoney(amount.minus(allocated));
      if (leftover.lessThan(0)) throw new AppError(409, "OVER_ALLOCATION", "Allocated amount exceeds the receipt amount");

      const receiptDate = r.receiptDate ?? new Date();
      const rate = await rateFor(tx, tenantId, r.currency, receiptDate);
      const template = await loadFinTemplate(tx, tenantId, r.collectedBy === "TECHNICIAN" ? "CUSTOMER_RECEIPT_TECHNICIAN" : "CUSTOMER_RECEIPT");
      const isTech = r.collectedBy === "TECHNICIAN";
      const cashCode = isTech ? undefined : await cashGlCode(tx, tenantId, r.method as "CASH" | "BANK", r.cashBankAccountId, template);
      const posted = await postFinance(app, tx, {
        tenantId,
        userId: req.user!.id,
        sourceType: "RECEIPT",
        sourceId: r.id,
        sourceNumber: r.receiptNumber,
        description: `Receipt ${r.receiptNumber} (${isTech ? "collected by technician" : r.method === "CASH" ? "cash" : "bank"})`,
        entryDate: receiptDate,
        currency: r.currency,
        rate,
        eventType: isTech ? "CUSTOMER_RECEIPT_TECHNICIAN" : "CUSTOMER_RECEIPT",
        amounts: { CASH_BY_METHOD: amount, CLEARING: isTech ? amount : new D(0), AR: allocated, ADVANCES: leftover },
        cashGlCode: cashCode,
        dims: { customerId: r.customerId, technicianId: r.technicianId },
        idempotencyKey: `RECEIPT:CustomerReceipt:${r.id}:POST`,
      });

      let advanceId: string | null = null;
      if (leftover.greaterThan(0)) {
        const adv = await tx.customerAdvance.create({ data: { tenantId, customerId: r.customerId, receiptId: r.id, amount: leftover, remaining: leftover, currency: r.currency, status: "OPEN" } });
        advanceId = adv.id;
        await tx.receiptAllocation.create({ data: { tenantId, receiptId: r.id, advanceId: adv.id, customerId: r.customerId, amount: leftover } });
      }
      // persist the FIFO plan for traceability
      if (!r.manualAllocation) {
        for (const p of plan) await tx.receiptAllocation.create({ data: { tenantId, receiptId: r.id, invoiceId: p.invoiceId, customerId: r.customerId, amount: p.amount } });
      }
      const updated = await tx.customerReceipt.update({ where: { id: r.id }, data: { status: "POSTED", receiptDate, postedBy: req.user!.id, postedAt: new Date(), journalEntryId: posted.entryId, allocatedAmount: allocated, advanceAmount: leftover, exchangeRate: rate, updatedBy: req.user!.id } });
      return { receipt: updated, posted, applied, advanceId, leftover: leftover.toString(), allocated: allocated.toString() };
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: "RECEIPT_POSTED", entityType: "CustomerReceipt", entityId: result.receipt.id, after: { receiptNumber: result.receipt.receiptNumber, amount: result.receipt.amount.toString(), allocated: result.allocated, advance: result.leftover, journal: result.posted.entryNumber, applied: result.applied }, ...requestMeta(req) });
    // PART 12: best-effort customer notification
    {
      const customer = await app.prisma.customer.findFirst({ where: { id: result.receipt.customerId, tenantId } });
      await notifyEvent(app, tenantId, {
        code: "RECEIPT_RECORDED",
        recipient: { email: customer?.email ?? null },
        payload: {
          receiptNumber: result.receipt.receiptNumber,
          customerName: customer?.companyName ?? [customer?.firstName, customer?.lastName].filter(Boolean).join(" "),
          amount: result.receipt.amount.toString(),
          currency: result.receipt.currency,
          receiptDate: result.receipt.receiptDate?.toISOString().slice(0, 10),
        },
        sourceType: "RECEIPT",
        sourceId: result.receipt.id,
        userId: req.user!.id,
      });
    }
    return toWire({ ...result.receipt, allocations: result.applied, advanceId: result.advanceId, journalEntryNumber: result.posted.entryNumber });
  });

  // ---------------- Reverse ----------------
  app.post<{ Params: { id: string } }>("/receipts/:id/reverse", { preHandler: [app.requirePermission("receipts.reverse")] }, async (req) => {
    const body = parseBody(reverseSchema, req.body);
    const tenantId = req.user!.tenantId;
    const updated = await app.prisma.$transaction(async (tx) => {
      const r0 = await tx.customerReceipt.findFirst({ where: { id: req.params.id, tenantId } });
      if (!r0) notFound("Receipt");
      requireState(r0!.status, ["POSTED"], "Receipt");
      await lockTenantKey(tx, `receipt:${tenantId}:${r0!.id}`);
      await lockTenantKey(tx, `ar:${tenantId}:${r0!.customerId}`);
      const r = await loadReceipt(app, tenantId, r0!.id);
      // technician-collected receipts can be reversed only while not remitted
      if (r.collectedBy === "TECHNICIAN" && r.technicianId) {
        const remitted = await tx.technicianCashRemittance.findFirst({ where: { tenantId, technicianId: r.technicianId, status: "RECEIVED", receivedAt: { gte: r.postedAt ?? r.createdAt } } });
        if (remitted) throw new AppError(409, "ALREADY_REMITTED", `A remittance (${remitted.remittanceNumber}) was received after this receipt - technician-collected receipts cannot be reversed once remitted`);
      }
      // undo allocations
      for (const a of r.allocations) {
        if (a.invoiceId) {
          const inv = await tx.customerInvoice.findFirst({ where: { id: a.invoiceId, tenantId } });
          if (!inv) continue;
          const paid = roundMoney(new D(inv.amountPaid).minus(new D(a.amount)));
          const balance = roundMoney(new D(inv.grandTotal).minus(new D(inv.creditedTotal)).minus(paid));
          await tx.customerInvoice.update({ where: { id: inv.id }, data: { amountPaid: paid, balance, status: balance.isZero() ? "PAID" : balance.equals(new D(inv.grandTotal).minus(new D(inv.creditedTotal))) ? "ISSUED" : "PARTIALLY_PAID", updatedBy: req.user!.id } });
          const oi = await tx.customerOpenItem.findFirst({ where: { tenantId, originType: "CUSTOMER_INVOICE", originId: inv.id } });
          if (oi) await tx.customerOpenItem.update({ where: { id: oi.id }, data: { openAmount: roundMoney(new D(oi.openAmount).plus(new D(a.amount))), status: "OPEN" } });
        }
        if (a.advanceId) {
          const adv = await tx.customerAdvance.findFirst({ where: { id: a.advanceId, tenantId } });
          if (adv) {
            if (new D(adv.refundedAmount).greaterThan(0)) throw new AppError(409, "ADVANCE_REFUNDED", "The receipt's advance was (partly) refunded - reverse the refund first");
            await tx.customerAdvance.delete({ where: { id: adv.id } });
          }
        }
      }
      await tx.receiptAllocation.deleteMany({ where: { tenantId, receiptId: r.id } });
      const reversed = r.journalEntryId ? await reverseFinance(app, tx, { tenantId, userId: req.user!.id, originalId: r.journalEntryId, reason: `Receipt ${r.receiptNumber} reversed: ${body.reason}`, description: `Reversal of receipt ${r.receiptNumber}`, sourceTypeOverride: "RECEIPT" }) : null;
      return tx.customerReceipt.update({ where: { id: r.id }, data: { status: "REVERSED", reversedBy: req.user!.id, reversedAt: new Date(), reversalReason: body.reason, reversalEntryId: reversed?.entryId ?? null, updatedBy: req.user!.id } });
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: "RECEIPT_REVERSED", entityType: "CustomerReceipt", entityId: updated.id, after: { receiptNumber: updated.receiptNumber, reason: body.reason }, ...requestMeta(req) });
    return toWire(updated);
  });
}

export { loadReceipt, assertPositive };
