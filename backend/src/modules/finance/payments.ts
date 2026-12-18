// ============================================================
// PART 06 - Module C: Payments (outgoing)
//
//  GET    /api/finance/payments                 list (status/payee)
//  GET    /api/finance/payments/pending         approval queue
//  GET    /api/finance/payments/:id             detail
//  POST   /api/finance/payments                 create (PENDING_APPROVAL above the threshold)
//  POST   /api/finance/payments/:id/approve     four-eyes approval (approver != creator)
//  POST   /api/finance/payments/:id/reject      reject with reason
//  POST   /api/finance/payments/:id/post        post approved (Dr AP/Tech payable / Cr Cash/Bank)
//  POST   /api/finance/payments/:id/reverse     mirrored reversal (reason required)
// Payees: SUPPLIER (supplier bills), TECHNICIAN (technician payables:
// incentives/settlements), OTHER (expense account, no open item).
// FIFO settlement of open items unless explicit allocations are given.
// PART 07: goods receipts (STOCK_RECEIPT AP open items) are settled by
// supplier payments too, FIFO by due date together with supplier bills.
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { listQuerySchema, buildOrderBy, pageWindow, parseBody } from "../../services/list-query.js";
import { getFinanceSettings } from "../../services/settings.js";
import { allocateDocumentNumber } from "../../services/numbering.js";
import { D, roundMoney, type Decimal } from "../commercial/money.js";
import { ZCURRENCY, ZDATE, ZMONEY, cashGlCode, defaultCashBankAccountId, loadFinTemplate, lockTenantKey, money, notFound, postFinance, rateFor, requireReason, requireState, reverseFinance, toWire } from "./common.js";
import { notifyEvent } from "../notifications/queue.js";

const allocSchema = z.object({ targetType: z.enum(["SUPPLIER_BILL", "STOCK_RECEIPT", "TECHNICIAN_ITEM"]), targetId: z.string().min(1), amount: ZMONEY });
const createSchema = z.object({
  payeeType: z.enum(["SUPPLIER", "TECHNICIAN", "OTHER"]),
  supplierId: z.string().min(1).optional(),
  technicianId: z.string().min(1).optional(),
  payeeName: z.string().trim().max(200).optional(),
  amount: ZMONEY,
  currency: ZCURRENCY.default("EGP"),
  method: z.enum(["CASH", "BANK"]),
  cashBankAccountId: z.string().min(1).optional(),
  paymentDate: ZDATE.optional(),
  reference: z.string().trim().max(200).optional(),
  notes: z.string().trim().max(2000).optional(),
  /** OTHER payees: GL expense code (postable expense account) */
  expenseAccountCode: z.string().trim().max(20).optional(),
  allocations: z.array(allocSchema).max(100).optional(),
  overrideApprovalThreshold: z.boolean().optional(),
  overrideReason: z.string().trim().max(500).optional(),
});
const reverseSchema = z.object({ reason: z.string().trim().min(3).max(500) });
const rejectSchema = z.object({ reason: z.string().trim().min(3).max(500) });

type Tx = Parameters<Parameters<FastifyInstance["prisma"]["$transaction"]>[0]>[0];

/** Load + validate payee, account code, allocations (shared by create/update). */
async function validatePayee(app: FastifyInstance, tenantId: string, body: z.infer<typeof createSchema>) {
  const amount = new D(body.amount);
  if (!amount.greaterThan(0)) throw new AppError(400, "INVALID_AMOUNT", "Payment amount must be greater than zero");
  if (body.payeeType === "SUPPLIER") {
    if (!body.supplierId) throw new AppError(400, "SUPPLIER_REQUIRED", "A supplier payee requires supplierId");
    const s = await app.prisma.supplier.findFirst({ where: { id: body.supplierId, tenantId, status: "ACTIVE" } });
    if (!s) throw new AppError(400, "INVALID_REFERENCE", "Supplier does not exist or is not ACTIVE");
    if (body.allocations?.some((a) => a.targetType !== "SUPPLIER_BILL" && a.targetType !== "STOCK_RECEIPT")) throw new AppError(400, "INVALID_ALLOCATION", "Supplier payments allocate to supplier bills and goods receipts only");
  }
  if (body.payeeType === "TECHNICIAN") {
    if (!body.technicianId) throw new AppError(400, "TECHNICIAN_REQUIRED", "A technician payee requires technicianId");
    const t = await app.prisma.technician.findFirst({ where: { id: body.technicianId, tenantId, status: "ACTIVE" } });
    if (!t) throw new AppError(400, "INVALID_REFERENCE", "Technician does not exist or is not ACTIVE");
    if (body.allocations?.some((a) => a.targetType !== "TECHNICIAN_ITEM")) throw new AppError(400, "INVALID_ALLOCATION", "Technician payments allocate to technician open items only");
  }
  if (body.payeeType === "OTHER") {
    if (!body.payeeName || !body.payeeName.trim()) throw new AppError(400, "PAYEE_NAME_REQUIRED", "Other payees require a payee name");
    if (body.allocations?.length) throw new AppError(400, "INVALID_ALLOCATION", "Other payees have no open items to allocate to");
  }
  if (body.payeeType === "OTHER") {
    const code = body.expenseAccountCode ?? "5390";
    const acct = await app.prisma.account.findFirst({ where: { tenantId, code, status: "ACTIVE", isPostable: true } });
    if (!acct || acct.type !== "EXPENSE") throw new AppError(400, "INVALID_ACCOUNT", `Expense account ${code} does not exist, is not postable or is not an EXPENSE account`);
  }
  if (body.cashBankAccountId) {
    const a = await app.prisma.cashBankAccount.findFirst({ where: { id: body.cashBankAccountId, tenantId, status: "ACTIVE" } });
    if (!a) throw new AppError(400, "INVALID_CASH_ACCOUNT", "Cash/bank account does not exist or is not ACTIVE");
    if (a.kind !== body.method) throw new AppError(400, "CASH_ACCOUNT_KIND_MISMATCH", `Method ${body.method} requires a ${body.method} account`);
  }
  let sum = new D(0);
  for (const a of body.allocations ?? []) {
    const amt = new D(a.amount);
    if (!amt.greaterThan(0)) throw new AppError(400, "INVALID_AMOUNT", "Allocation amount must be positive");
    if (a.targetType === "SUPPLIER_BILL") {
      const b = await app.prisma.supplierBill.findFirst({ where: { id: a.targetId, tenantId, supplierId: body.supplierId } });
      if (!b) throw new AppError(400, "INVALID_REFERENCE", "Allocation target supplier bill does not belong to this supplier");
      requireState(b!.status, ["POSTED"], `Supplier bill ${b!.billNumber}`);
      if (amt.greaterThan(new D(b!.balance))) throw new AppError(409, "OVER_ALLOCATION", `Allocation exceeds the open balance of ${b!.billNumber}`);
    } else if (a.targetType === "STOCK_RECEIPT") {
      const r = await app.prisma.stockReceipt.findFirst({ where: { id: a.targetId, tenantId, supplierId: body.supplierId } });
      if (!r) throw new AppError(400, "INVALID_REFERENCE", "Allocation target goods receipt does not belong to this supplier");
      requireState(r!.status, ["POSTED"], `Goods receipt ${r!.receiptNumber}`);
      if (amt.greaterThan(new D(r!.balance))) throw new AppError(409, "OVER_ALLOCATION", `Allocation exceeds the open balance of ${r!.receiptNumber}`);
    } else {
      const oi = await app.prisma.technicianOpenItem.findFirst({ where: { id: a.targetId, tenantId, technicianId: body.technicianId } });
      if (!oi) throw new AppError(400, "INVALID_REFERENCE", "Allocation target open item does not belong to this technician");
      if (amt.greaterThan(new D(oi!.openAmount))) throw new AppError(409, "OVER_ALLOCATION", "Allocation exceeds the open item amount");
    }
    sum = sum.plus(amt);
  }
  if (sum.greaterThan(amount)) throw new AppError(409, "OVER_ALLOCATION", "Allocated amount exceeds the payment amount");
  return amount;
}

export default async function paymentRoutes(app: FastifyInstance) {
  const view = { preHandler: [app.requirePermission("payments.view")] };

  app.get("/payments", view, async (req) => {
    const q = listQuerySchema.extend({ status: z.string().optional(), payeeType: z.enum(["SUPPLIER", "TECHNICIAN", "OTHER"]).optional(), supplierId: z.string().optional(), technicianId: z.string().optional(), from: ZDATE.optional(), to: ZDATE.optional() }).parse(req.query);
    const where = {
      tenantId: req.user!.tenantId,
      ...(q.status ? { status: { in: q.status.split(",") as unknown as never[] } } : {}),
      ...(q.payeeType ? { payeeType: q.payeeType } : {}),
      ...(q.supplierId ? { supplierId: q.supplierId } : {}),
      ...(q.technicianId ? { technicianId: q.technicianId } : {}),
      ...(q.from || q.to ? { paymentDate: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) } } : {}),
    };
    const [total, items] = await Promise.all([
      app.prisma.payment.count({ where }),
      app.prisma.payment.findMany({ where, orderBy: buildOrderBy(q, { paymentDate: "paymentDate", paymentNumber: "paymentNumber", createdAt: "createdAt" }), ...pageWindow(q), include: { allocations: true } }),
    ]);
    return { total, page: q.page, limit: q.limit, items: toWire(items) };
  });

  app.get("/payments/pending", { preHandler: [app.requirePermission("payments.approve")] }, async (req) => {
    const items = await app.prisma.payment.findMany({ where: { tenantId: req.user!.tenantId, status: "PENDING_APPROVAL" }, orderBy: { createdAt: "asc" }, include: { allocations: true } });
    return { items: toWire(items) };
  });

  app.get<{ Params: { id: string } }>("/payments/:id", view, async (req) => {
    const p = await app.prisma.payment.findFirst({ where: { id: req.params.id, tenantId: req.user!.tenantId }, include: { allocations: true } });
    if (!p) notFound("Payment");
    const [supplier, technician] = await Promise.all([
      p!.supplierId ? app.prisma.supplier.findFirst({ where: { id: p!.supplierId, tenantId: req.user!.tenantId } }) : null,
      p!.technicianId ? app.prisma.technician.findFirst({ where: { id: p!.technicianId, tenantId: req.user!.tenantId } }) : null,
    ]);
    return toWire({ ...p, supplier, technician });
  });

  // ---------------- Create ----------------
  app.post("/payments", { preHandler: [app.requirePermission("payments.create")] }, async (req, reply) => {
    const body = parseBody(createSchema, req.body);
    const tenantId = req.user!.tenantId;
    const settings = await getFinanceSettings(app, tenantId);
    const amount = await validatePayee(app, tenantId, body);
    const threshold = new D(settings.payments.approvalThreshold);
    let approvalRequired = amount.greaterThanOrEqualTo(threshold);
    let approvalReason: string | null = null;
    if (approvalRequired && body.overrideApprovalThreshold) {
      if (!req.user!.permissions.has("payments.override_limit")) throw new AppError(403, "FORBIDDEN", "Missing permission: payments.override_limit");
      approvalReason = `Threshold bypassed: ${requireReason(body.overrideReason, "OVERRIDE_REASON_REQUIRED")}`;
      approvalRequired = false;
    }
    const cashBankAccountId = body.cashBankAccountId ?? (await defaultCashBankAccountId(app.prisma, tenantId, body.method));
    const created = await app.prisma.$transaction(async (tx) => {
      await lockTenantKey(tx, `payment-create:${tenantId}`);
      const paymentNumber = await allocateDocumentNumber(app, tenantId, "PAYMENT", new Date(), tx);
      return tx.payment.create({
        data: {
          tenantId,
          paymentNumber,
          status: approvalRequired ? "PENDING_APPROVAL" : "APPROVED",
          payeeType: body.payeeType,
          supplierId: body.payeeType === "SUPPLIER" ? body.supplierId! : null,
          technicianId: body.payeeType === "TECHNICIAN" ? body.technicianId! : null,
          payeeName: body.payeeName ?? null,
          amount,
          currency: body.currency,
          exchangeRate: new D(1),
          paymentDate: body.paymentDate ?? null,
          method: body.method,
          cashBankAccountId,
          reference: body.reference ?? null,
          notes: body.notes ? `${body.notes}${body.expenseAccountCode ? ` [expense account ${body.expenseAccountCode}]` : ""}` : body.expenseAccountCode ? `[expense account ${body.expenseAccountCode}]` : null,
          approvalRequired,
          approvalThreshold: approvalRequired ? threshold : null,
          approvalReason,
          requestedBy: req.user!.id,
          createdBy: req.user!.id,
          updatedBy: req.user!.id,
          ...(body.allocations?.length ? { allocations: { create: body.allocations.map((a) => ({ tenantId, targetType: a.targetType, targetId: a.targetId, amount: new D(a.amount) })) } } : {}),
        },
        include: { allocations: true },
      });
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: approvalRequired ? "PAYMENT_SUBMITTED_FOR_APPROVAL" : "PAYMENT_CREATED", entityType: "Payment", entityId: created.id, after: { paymentNumber: created.paymentNumber, amount: amount.toString(), payeeType: body.payeeType, approvalRequired }, ...requestMeta(req) });
    reply.status(201);
    return toWire(created);
  });

  // ---------------- Approve / reject ----------------
  app.post<{ Params: { id: string } }>("/payments/:id/approve", { preHandler: [app.requirePermission("payments.approve")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const p = await app.prisma.payment.findFirst({ where: { id: req.params.id, tenantId } });
    if (!p) notFound("Payment");
    requireState(p!.status, ["PENDING_APPROVAL"], "Payment");
    if (p!.createdBy === req.user!.id || p!.requestedBy === req.user!.id) throw new AppError(409, "FOUR_EYES_VIOLATION", "The creator cannot approve the payment they created");
    const updated = await app.prisma.payment.update({ where: { id: p!.id }, data: { status: "APPROVED", approvedBy: req.user!.id, approvedAt: new Date(), updatedBy: req.user!.id } });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: "PAYMENT_APPROVED", entityType: "Payment", entityId: p!.id, after: { paymentNumber: p!.paymentNumber }, ...requestMeta(req) });
    return toWire(updated);
  });

  app.post<{ Params: { id: string } }>("/payments/:id/reject", { preHandler: [app.requirePermission("payments.approve")] }, async (req) => {
    const body = parseBody(rejectSchema, req.body);
    const tenantId = req.user!.tenantId;
    const p = await app.prisma.payment.findFirst({ where: { id: req.params.id, tenantId } });
    if (!p) notFound("Payment");
    requireState(p!.status, ["PENDING_APPROVAL"], "Payment");
    const updated = await app.prisma.payment.update({ where: { id: p!.id }, data: { status: "REJECTED", rejectedBy: req.user!.id, rejectedAt: new Date(), rejectionReason: body.reason, updatedBy: req.user!.id } });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: "PAYMENT_REJECTED", entityType: "Payment", entityId: p!.id, after: { reason: body.reason }, ...requestMeta(req) });
    return toWire(updated);
  });

  // ---------------- Post ----------------
  app.post<{ Params: { id: string } }>("/payments/:id/post", { preHandler: [app.requirePermission("payments.post")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const result = await app.prisma.$transaction(async (tx) => {
      const p0 = await tx.payment.findFirst({ where: { id: req.params.id, tenantId }, include: { allocations: true } });
      if (!p0) notFound("Payment");
      requireState(p0!.status, ["APPROVED"], "Payment");
      await lockTenantKey(tx, `payment:${tenantId}:${p0!.id}`);
      await lockTenantKey(tx, `ap:${tenantId}:${p0!.payeeType}:${p0!.supplierId ?? p0!.technicianId ?? "other"}`);
      const p = p0!;
      const amount = new D(p.amount);
      // explicit allocations else FIFO open items
      let plan: { targetType: string; targetId: string; targetNumber: string; amount: Decimal }[] = [];
      if (p.allocations.length) {
        for (const a of p.allocations) {
          const num =
            a.targetType === "SUPPLIER_BILL"
              ? (await tx.supplierBill.findFirst({ where: { id: a.targetId, tenantId } }))?.billNumber
              : a.targetType === "STOCK_RECEIPT"
                ? (await tx.stockReceipt.findFirst({ where: { id: a.targetId, tenantId } }))?.receiptNumber
                : (await tx.technicianOpenItem.findFirst({ where: { id: a.targetId, tenantId } }))?.originNumber;
          plan.push({ targetType: a.targetType, targetId: a.targetId, targetNumber: num ?? "", amount: new D(a.amount) });
        }
      } else if (p.payeeType === "SUPPLIER" && p.supplierId) {
        let remaining = amount;
        // PART 07: supplier bills + goods receipts in one due-date FIFO
        const open = await tx.supplierOpenItem.findMany({ where: { tenantId, supplierId: p.supplierId, status: "OPEN", openAmount: { gt: 0 }, currency: p.currency, originType: { in: ["SUPPLIER_BILL", "STOCK_RECEIPT"] } }, orderBy: [{ dueDate: "asc" }, { createdAt: "asc" }] });
        for (const b of open) {
          if (remaining.lessThanOrEqualTo(0)) break;
          const take = remaining.lessThan(new D(b.openAmount)) ? remaining : new D(b.openAmount);
          plan.push({ targetType: b.originType, targetId: b.originId, targetNumber: b.originNumber ?? "", amount: roundMoney(take) });
          remaining = roundMoney(remaining.minus(take));
        }
      } else if (p.payeeType === "TECHNICIAN" && p.technicianId) {
        let remaining = amount;
        const open = await tx.technicianOpenItem.findMany({ where: { tenantId, technicianId: p.technicianId, status: "OPEN", openAmount: { gt: 0 } }, orderBy: [{ dueDate: "asc" }, { createdAt: "asc" }] });
        for (const oi of open) {
          if (remaining.lessThanOrEqualTo(0)) break;
          const take = remaining.lessThan(new D(oi.openAmount)) ? remaining : new D(oi.openAmount);
          plan.push({ targetType: "TECHNICIAN_ITEM", targetId: oi.id, targetNumber: oi.originNumber ?? "", amount: roundMoney(take) });
          remaining = roundMoney(remaining.minus(take));
        }
      }
      let allocated = new D(0);
      for (const p1 of plan) {
        if (p1.targetType === "SUPPLIER_BILL") {
          const b = (await tx.supplierBill.findFirst({ where: { id: p1.targetId, tenantId } }))!;
          if (b.status !== "POSTED") throw new AppError(409, "INVALID_STATE", `Supplier bill ${b.billNumber} is not POSTED`);
          const paid = roundMoney(new D(b.amountPaid).plus(p1.amount));
          const balance = roundMoney(new D(b.total).minus(paid));
          if (balance.lessThan(0)) throw new AppError(409, "OVER_ALLOCATION", `Allocation exceeds the balance of ${b.billNumber}`);
          await tx.supplierBill.update({ where: { id: b.id }, data: { amountPaid: paid, balance, updatedBy: req.user!.id } });
          const oi = await tx.supplierOpenItem.findFirst({ where: { tenantId, originType: "SUPPLIER_BILL", originId: b.id } });
          if (oi) {
            const next = roundMoney(new D(oi.openAmount).minus(p1.amount));
            await tx.supplierOpenItem.update({ where: { id: oi.id }, data: { openAmount: next, status: next.isZero() ? "SETTLED" : "OPEN" } });
          }
        } else if (p1.targetType === "STOCK_RECEIPT") {
          const r = await tx.stockReceipt.findFirst({ where: { id: p1.targetId, tenantId } });
          if (!r) throw new AppError(400, "INVALID_REFERENCE", `Goods receipt ${p1.targetNumber} not found`);
          if (r!.status !== "POSTED") throw new AppError(409, "INVALID_STATE", `Goods receipt ${r!.receiptNumber} is not POSTED`);
          const paid = roundMoney(new D(r!.amountPaid).plus(p1.amount));
          const balance = roundMoney(new D(r!.total).minus(paid));
          if (balance.lessThan(0)) throw new AppError(409, "OVER_ALLOCATION", `Allocation exceeds the balance of ${r!.receiptNumber}`);
          await tx.stockReceipt.update({ where: { id: r!.id }, data: { amountPaid: paid, balance, updatedBy: req.user!.id } });
          const oi = await tx.supplierOpenItem.findFirst({ where: { tenantId, originType: "STOCK_RECEIPT", originId: r!.id } });
          if (oi) {
            const next = roundMoney(new D(oi.openAmount).minus(p1.amount));
            await tx.supplierOpenItem.update({ where: { id: oi.id }, data: { openAmount: next, status: next.isZero() ? "SETTLED" : "OPEN" } });
          }
        } else {
          const oi = (await tx.technicianOpenItem.findFirst({ where: { id: p1.targetId, tenantId } }))!;
          const next = roundMoney(new D(oi.openAmount).minus(p1.amount));
          if (next.lessThan(0)) throw new AppError(409, "OVER_ALLOCATION", "Allocation exceeds the open item amount");
          await tx.technicianOpenItem.update({ where: { id: oi.id }, data: { openAmount: next, status: next.isZero() ? "SETTLED" : "OPEN" } });
        }
        allocated = allocated.plus(p1.amount);
      }
      allocated = roundMoney(allocated);
      const unallocated = roundMoney(amount.minus(allocated));
      if (unallocated.greaterThan(0) && p.payeeType !== "OTHER") {
        throw new AppError(409, "PAYMENT_EXCEEDS_OPEN_ITEMS", `Payment ${amount} exceeds the open items of this payee by ${unallocated} - partial payments are allowed, overpayments are not (create a credit/refund for the difference)`);
      }
      if (p.payeeType === "OTHER" && p.allocations.length) throw new AppError(400, "INVALID_ALLOCATION", "Other payees cannot have allocations");
      const paymentDate = p.paymentDate ?? new Date();
      const rate = await rateFor(tx, tenantId, p.currency, paymentDate);
      const eventType = p.payeeType === "SUPPLIER" ? "SUPPLIER_PAYMENT" : p.payeeType === "TECHNICIAN" ? "TECHNICIAN_PAYMENT" : "SUPPLIER_PAYMENT";
      const template = await loadFinTemplate(tx, tenantId, eventType);
      const cashCode = await cashGlCode(tx, tenantId, p.method as "CASH" | "BANK", p.cashBankAccountId, template);
      const expenseCode = p.payeeType === "OTHER" ? (p.notes?.match(/\[expense account ([^\]]+)\]/)?.[1] ?? "5390") : undefined;
      const posted = await postFinance(app, tx, {
        tenantId,
        userId: req.user!.id,
        sourceType: "PAYMENT",
        sourceId: p.id,
        sourceNumber: p.paymentNumber,
        description: `Payment ${p.paymentNumber} to ${p.payeeType.toLowerCase()}${p.payeeName ? ` (${p.payeeName})` : ""}`,
        entryDate: paymentDate,
        currency: p.currency,
        rate,
        eventType,
        amounts: p.payeeType === "SUPPLIER"
          ? { AP: allocated, CASH_BY_METHOD: amount }
          : p.payeeType === "TECHNICIAN"
            ? { TECH_PAYABLE: amount, CASH_BY_METHOD: amount }
            : { CASH_BY_METHOD: amount, expenseByCode: { [expenseCode ?? "5390"]: amount } },
        cashGlCode: cashCode,
        dims: { supplierId: p.supplierId, technicianId: p.technicianId },
        idempotencyKey: `PAYMENT:Payment:${p.id}:POST`,
      });
      if (!p.allocations.length && plan.length) {
        for (const p1 of plan) await tx.paymentAllocation.create({ data: { tenantId, paymentId: p.id, targetType: p1.targetType, targetId: p1.targetId, targetNumber: p1.targetNumber || null, amount: p1.amount } });
      }
      const updated = await tx.payment.update({ where: { id: p.id }, data: { status: "POSTED", postedBy: req.user!.id, postedAt: new Date(), journalEntryId: posted.entryId, paymentDate, exchangeRate: rate, unallocatedAmount: unallocated, updatedBy: req.user!.id } });
      return { payment: updated, posted, allocated: allocated.toString(), unallocated: unallocated.toString() };
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: "PAYMENT_POSTED", entityType: "Payment", entityId: result.payment.id, after: { paymentNumber: result.payment.paymentNumber, amount: result.payment.amount.toString(), allocated: result.allocated, unallocated: result.unallocated, journal: result.posted.entryNumber }, ...requestMeta(req) });
    // PART 12: best-effort payee / finance-office notification
    {
      const p = result.payment;
      let email: string | null = null;
      if (p.supplierId) email = (await app.prisma.supplier.findFirst({ where: { id: p.supplierId, tenantId } }))?.email ?? null;
      else if (p.technicianId) email = (await app.prisma.technician.findFirst({ where: { id: p.technicianId, tenantId } }))?.email ?? null;
      await notifyEvent(app, tenantId, {
        code: "PAYMENT_RECORDED",
        recipient: { email },
        payload: {
          paymentNumber: p.paymentNumber,
          payeeName: p.payeeName ?? "",
          amount: p.amount.toString(),
          currency: p.currency,
          paymentDate: p.paymentDate?.toISOString().slice(0, 10),
        },
        sourceType: "PAYMENT",
        sourceId: p.id,
        userId: req.user!.id,
      });
    }
    const full = await app.prisma.payment.findFirst({ where: { id: result.payment.id }, include: { allocations: true } });
    return toWire({ ...(full ?? result.payment), journalEntryNumber: result.posted.entryNumber });
  });

  // ---------------- Reverse ----------------
  app.post<{ Params: { id: string } }>("/payments/:id/reverse", { preHandler: [app.requirePermission("payments.reverse")] }, async (req) => {
    const body = parseBody(reverseSchema, req.body);
    const tenantId = req.user!.tenantId;
    const updated = await app.prisma.$transaction(async (tx) => {
      const p = await tx.payment.findFirst({ where: { id: req.params.id, tenantId }, include: { allocations: true } });
      if (!p) notFound("Payment");
      requireState(p!.status, ["POSTED", "APPROVED"], "Payment");
      await lockTenantKey(tx, `payment:${tenantId}:${p!.id}`);
      await lockTenantKey(tx, `ap:${tenantId}:${p!.payeeType}:${p!.supplierId ?? p!.technicianId ?? "other"}`);
      for (const a of p!.allocations) {
        if (a.targetType === "SUPPLIER_BILL") {
          const b = await tx.supplierBill.findFirst({ where: { id: a.targetId, tenantId } });
          if (b) {
            const paid = roundMoney(new D(b.amountPaid).minus(new D(a.amount)));
            await tx.supplierBill.update({ where: { id: b.id }, data: { amountPaid: paid, balance: roundMoney(new D(b.total).minus(paid)) } });
            const oi = await tx.supplierOpenItem.findFirst({ where: { tenantId, originType: "SUPPLIER_BILL", originId: b.id } });
            if (oi) await tx.supplierOpenItem.update({ where: { id: oi.id }, data: { openAmount: roundMoney(new D(oi.openAmount).plus(new D(a.amount))), status: "OPEN" } });
          }
        } else if (a.targetType === "STOCK_RECEIPT") {
          const r = await tx.stockReceipt.findFirst({ where: { id: a.targetId, tenantId } });
          if (r) {
            const paid = roundMoney(new D(r.amountPaid).minus(new D(a.amount)));
            await tx.stockReceipt.update({ where: { id: r.id }, data: { amountPaid: paid, balance: roundMoney(new D(r.total).minus(paid)) } });
            const oi = await tx.supplierOpenItem.findFirst({ where: { tenantId, originType: "STOCK_RECEIPT", originId: r.id } });
            if (oi) await tx.supplierOpenItem.update({ where: { id: oi.id }, data: { openAmount: roundMoney(new D(oi.openAmount).plus(new D(a.amount))), status: "OPEN" } });
          }
        } else {
          const oi = await tx.technicianOpenItem.findFirst({ where: { id: a.targetId, tenantId } });
          if (oi) await tx.technicianOpenItem.update({ where: { id: oi.id }, data: { openAmount: roundMoney(new D(oi.openAmount).plus(new D(a.amount))), status: "OPEN" } });
        }
      }
      await tx.paymentAllocation.deleteMany({ where: { tenantId, paymentId: p!.id } });
      const reversed = p!.status === "POSTED" && p!.journalEntryId ? await reverseFinance(app, tx, { tenantId, userId: req.user!.id, originalId: p!.journalEntryId, reason: `Payment ${p!.paymentNumber} reversed: ${body.reason}`, description: `Reversal of payment ${p!.paymentNumber}`, sourceTypeOverride: "PAYMENT" }) : null;
      return tx.payment.update({ where: { id: p!.id }, data: { status: "REVERSED", reversedBy: req.user!.id, reversedAt: new Date(), reversalReason: body.reason, reversalEntryId: reversed?.entryId ?? null, updatedBy: req.user!.id } });
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: "PAYMENT_REVERSED", entityType: "Payment", entityId: updated.id, after: { paymentNumber: updated.paymentNumber, reason: body.reason }, ...requestMeta(req) });
    return toWire(updated);
  });
}

export { validatePayee, type Tx as FinanceTx };
