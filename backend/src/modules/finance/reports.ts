// ============================================================
// PART 06 - Module G/H: statements, aging, finance dashboard,
// control reconciliation and finance settings
//
//  GET  /api/finance/statements/customer/:id   customer statement (F14: on demand)
//  GET  /api/finance/statements/supplier/:id   supplier statement
//  GET  /api/finance/aging?type=customer|supplier
//  GET  /api/finance/dashboard                 AR/AP/clearing/cash + pending approvals
//  GET  /api/finance/reconciliation            AR control = open items, clearing invariant
//  GET  /api/finance/settings                  finance settings (read)
//  PUT  /api/finance/settings                  finance settings (finance.settings.manage)
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { parseBody } from "../../services/list-query.js";
import { DEFAULT_FINANCE_SETTINGS, financeSettingsSchema, getFinanceSettings, getModuleSettings } from "../../services/settings.js";
import { D, roundMoney, type Decimal } from "../commercial/money.js";
import { accountBaseMovement } from "../accounting/engine.js";
import { ZDATE, agingBucket, notFound, startOfDay, toWire } from "./common.js";

interface StatementLine {
  date: Date;
  type: string;
  reference: string;
  description: string;
  debit: string;
  credit: string;
  balance: string;
}

function buildStatement(lines: { date: Date; type: string; reference: string; description: string; debit: Decimal; credit: Decimal }[]): { lines: StatementLine[]; closing: string } {
  lines.sort((a, b) => a.date.getTime() - b.date.getTime());
  let bal = new D(0);
  const out: StatementLine[] = lines.map((l) => {
    bal = roundMoney(bal.plus(l.debit).minus(l.credit));
    return { date: l.date, type: l.type, reference: l.reference, description: l.description, debit: l.debit.toString(), credit: l.credit.toString(), balance: bal.toString() };
  });
  return { lines: out, closing: bal.toString() };
}

async function glBalance(app: FastifyInstance, tenantId: string, code: string, from?: Date | null) {
  const acct = await app.prisma.account.findFirst({ where: { tenantId, code } });
  if (!acct) throw new AppError(500, "ACCOUNT_MISSING", `GL account ${code} is not seeded`);
  const m = await accountBaseMovement(app.prisma, tenantId, acct.id, from, null);
  return { account: { id: acct.id, code: acct.code, nameEn: acct.nameEn }, net: m.net, debit: m.debit, credit: m.credit };
}

export default async function financeReportRoutes(app: FastifyInstance) {
  const tenantIdOf = (req: { user?: { tenantId: string } | null }) => req.user!.tenantId;

  // ---------------- Customer statement ----------------
  app.get<{ Params: { id: string } }>("/statements/customer/:id", { preHandler: [app.requirePermission("statements.view")] }, async (req) => {
    const tenantId = tenantIdOf(req);
    const q = z.object({ from: ZDATE.optional(), to: ZDATE.optional() }).parse(req.query);
    const customer = await app.prisma.customer.findFirst({ where: { id: req.params.id, tenantId } });
    if (!customer) notFound("Customer");
    const [invoices, receipts, credits, refunds, advances] = await Promise.all([
      app.prisma.customerInvoice.findMany({ where: { tenantId, customerId: customer!.id, status: { in: ["ISSUED", "PARTIALLY_PAID", "PAID", "CREDITED"] } } }),
      app.prisma.customerReceipt.findMany({ where: { tenantId, customerId: customer!.id, status: "POSTED" } }),
      app.prisma.creditNote.findMany({ where: { tenantId, status: "POSTED", invoiceId: { in: (await app.prisma.customerInvoice.findMany({ where: { tenantId, customerId: customer!.id }, select: { id: true } })).map((i) => i.id) } } }),
      app.prisma.refund.findMany({ where: { tenantId, customerId: customer!.id, status: "POSTED" } }),
      app.prisma.customerAdvance.findMany({ where: { tenantId, customerId: customer!.id, status: { in: ["OPEN", "PARTIALLY_REFUNDED"] } } }),
    ]);
    const rows: { date: Date; type: string; reference: string; description: string; debit: Decimal; credit: Decimal }[] = [];
    for (const i of invoices) rows.push({ date: i.issueDate ?? i.createdAt, type: "INVOICE", reference: i.invoiceNumber, description: `Invoice (quotation ${i.quotationNumber} rev ${i.revision})`, debit: new D(i.grandTotal), credit: new D(0) });
    for (const c of credits) rows.push({ date: c.creditDate ?? c.createdAt, type: "CREDIT_NOTE", reference: c.creditNoteNumber, description: c.reason, debit: new D(0), credit: new D(c.total) });
    for (const r of receipts) rows.push({ date: r.receiptDate ?? r.createdAt, type: "RECEIPT", reference: r.receiptNumber, description: r.collectedBy === "TECHNICIAN" ? "Collected by technician" : r.method === "CASH" ? "Cash" : "Bank transfer", debit: new D(0), credit: new D(r.amount) });
    for (const f of refunds) rows.push({ date: f.refundDate ?? f.createdAt, type: "REFUND", reference: f.refundNumber, description: "Advance refund", debit: new D(f.amount), credit: new D(0) });
    const filtered = rows.filter((r) => (!q.from || r.date >= q.from) && (!q.to || r.date < new Date(q.to.getTime() + 86400000)));
    const st = buildStatement(filtered);
    return toWire({ customer: { id: customer!.id, code: customer!.code, name: [customer!.firstName, customer!.lastName].filter(Boolean).join(" ") || customer!.companyName || customer!.code, phone: customer!.primaryPhone, email: customer!.email }, from: q.from ?? null, to: q.to ?? null, opening: "0.00", ...st, advances: advances.map((a) => ({ id: a.id, amount: a.amount.toString(), remaining: a.remaining.toString(), currency: a.currency, createdAt: a.createdAt })) });
  });

  // ---------------- Supplier statement ----------------
  app.get<{ Params: { id: string } }>("/statements/supplier/:id", { preHandler: [app.requirePermission("statements.view")] }, async (req) => {
    const tenantId = tenantIdOf(req);
    const q = z.object({ from: ZDATE.optional(), to: ZDATE.optional() }).parse(req.query);
    const supplier = await app.prisma.supplier.findFirst({ where: { id: req.params.id, tenantId } });
    if (!supplier) notFound("Supplier");
    const [bills, goodsReceipts, payments] = await Promise.all([
      app.prisma.supplierBill.findMany({ where: { tenantId, supplierId: supplier!.id, status: "POSTED" } }),
      // PART 07: goods receipts create AP open items too
      app.prisma.stockReceipt.findMany({ where: { tenantId, supplierId: supplier!.id, status: "POSTED" } }),
      app.prisma.payment.findMany({ where: { tenantId, supplierId: supplier!.id, status: "POSTED" } }),
    ]);
    const rows: { date: Date; type: string; reference: string; description: string; debit: Decimal; credit: Decimal }[] = [];
    for (const b of bills) rows.push({ date: b.billDate, type: "BILL", reference: b.billNumber, description: b.supplierReference ? `Supplier ref ${b.supplierReference}` : "Supplier bill", debit: new D(0), credit: new D(b.total) });
    for (const g of goodsReceipts) rows.push({ date: g.receiptDate, type: "GOODS_RECEIPT", reference: g.receiptNumber, description: g.supplierReference ? `Supplier ref ${g.supplierReference}` : "Goods receipt", debit: new D(0), credit: new D(g.total) });
    for (const p of payments) rows.push({ date: p.paymentDate ?? p.createdAt, type: "PAYMENT", reference: p.paymentNumber, description: p.reference ? `Ref ${p.reference}` : "Payment", debit: new D(p.amount), credit: new D(0) });
    const filtered = rows.filter((r) => (!q.from || r.date >= q.from) && (!q.to || r.date < new Date(q.to.getTime() + 86400000)));
    return toWire({ supplier: { id: supplier!.id, code: supplier!.code, name: supplier!.name, email: supplier!.email, phone: supplier!.phone }, from: q.from ?? null, to: q.to ?? null, opening: "0.00", ...buildStatement(filtered) });
  });

  // ---------------- Aging ----------------
  app.get("/aging", { preHandler: [app.requirePermission("statements.view")] }, async (req) => {
    const tenantId = tenantIdOf(req);
    const q = z.object({ type: z.enum(["customer", "supplier"]).default("customer") }).parse(req.query);
    const today = new Date();
    const buckets: Record<string, string> = { CURRENT: "0.00", "1-30": "0.00", "31-60": "0.00", "61-90": "0.00", "90+": "0.00" };
    const parties = new Map<string, { name: string; code: string; buckets: Record<string, Decimal>; total: Decimal }>();
    const add = (partyId: string, name: string, code: string, dueDate: Date, amount: Decimal) => {
      const e = parties.get(partyId) ?? { name, code, buckets: Object.fromEntries(Object.keys(buckets).map((k) => [k, new D(0)])), total: new D(0) };
      e.buckets[agingBucket(dueDate, today)] = e.buckets[agingBucket(dueDate, today)].plus(amount);
      e.total = e.total.plus(amount);
      parties.set(partyId, e);
    };
    if (q.type === "customer") {
      const items = await app.prisma.customerOpenItem.findMany({ where: { tenantId, status: "OPEN", openAmount: { gt: 0 } }, include: { customer: { select: { code: true, firstName: true, lastName: true, companyName: true } } } });
      for (const i of items) add(i.customerId, [i.customer.firstName, i.customer.lastName].filter(Boolean).join(" ") || i.customer.companyName || i.customer.code, i.customer.code, i.dueDate, new D(i.openAmount));
    } else {
      const items = await app.prisma.supplierOpenItem.findMany({ where: { tenantId, status: "OPEN", openAmount: { gt: 0 } }, include: { supplier: { select: { code: true, name: true } } } });
      for (const i of items) add(i.supplierId, i.supplier.name, i.supplier.code, i.dueDate, new D(i.openAmount));
    }
    let grand = new D(0);
    const rows = [...parties.entries()].map(([id, e]) => {
      grand = grand.plus(e.total);
      for (const k of Object.keys(buckets)) buckets[k] = roundMoney(new D(buckets[k]).plus(e.buckets[k])).toString();
      return { partyId: id, code: e.code, name: e.name, total: e.total.toString(), buckets: Object.fromEntries(Object.entries(e.buckets).map(([k, v]) => [k, v.toString()])) };
    });
    return { type: q.type, asOf: today.toISOString().slice(0, 10), totals: buckets, grandTotal: grand.toString(), parties: rows };
  });

  // ---------------- Dashboard ----------------
  app.get("/dashboard", { preHandler: [app.requirePermission("finance_dashboard.view")] }, async (req) => {
    const tenantId = tenantIdOf(req);
    const today = startOfDay(new Date());
    const [arAgg, apAgg, techAgg, overdueAgg, pendingPay, pendingCn, pendingRf, pendingBill, pendingExp, receiptsToday, invoicesToday, recentInvoices, recentReceipts] = await Promise.all([
      app.prisma.customerOpenItem.aggregate({ where: { tenantId, status: "OPEN" }, _sum: { openAmount: true }, _count: true }),
      app.prisma.supplierOpenItem.aggregate({ where: { tenantId, status: "OPEN" }, _sum: { openAmount: true }, _count: true }),
      app.prisma.technicianOpenItem.aggregate({ where: { tenantId, status: "OPEN" }, _sum: { openAmount: true }, _count: true }),
      app.prisma.customerOpenItem.aggregate({ where: { tenantId, status: "OPEN", dueDate: { lt: today } }, _sum: { openAmount: true }, _count: true }),
      app.prisma.payment.count({ where: { tenantId, status: "PENDING_APPROVAL" } }),
      app.prisma.creditNote.count({ where: { tenantId, status: "PENDING_APPROVAL" } }),
      app.prisma.refund.count({ where: { tenantId, status: "PENDING_APPROVAL" } }),
      app.prisma.supplierBill.count({ where: { tenantId, status: "PENDING_APPROVAL" } }),
      app.prisma.expense.count({ where: { tenantId, status: "PENDING_APPROVAL" } }),
      app.prisma.customerReceipt.aggregate({ where: { tenantId, status: "POSTED", receiptDate: { gte: today } }, _sum: { amount: true } }),
      app.prisma.customerInvoice.aggregate({ where: { tenantId, issueDate: { gte: today }, status: { in: ["ISSUED", "PARTIALLY_PAID", "PAID", "CREDITED"] } }, _sum: { grandTotal: true } }),
      app.prisma.customerInvoice.findMany({ where: { tenantId }, orderBy: { createdAt: "desc" }, take: 5 }),
      app.prisma.customerReceipt.findMany({ where: { tenantId }, orderBy: { createdAt: "desc" }, take: 5 }),
    ]);
    const [ar, ap, clearing, cash, bank] = await Promise.all([glBalance(app, tenantId, "1200"), glBalance(app, tenantId, "2110"), glBalance(app, tenantId, "1150"), glBalance(app, tenantId, "1101"), glBalance(app, tenantId, "1110")]);
    const openItemsAr = new D(arAgg._sum.openAmount ?? 0);
    const openItemsAp = new D(apAgg._sum.openAmount ?? 0);
    return toWire({
      ar: { open: openItemsAr.toString(), count: arAgg._count, control: ar.net.toString(), reconciled: openItemsAr.equals(ar.net) },
      ap: { open: openItemsAp.toString(), count: apAgg._count, control: ap.net.toString(), reconciled: openItemsAp.equals(ap.net) },
      technicianPayable: { open: new D(techAgg._sum.openAmount ?? 0).toString(), count: techAgg._count },
      clearing: clearing.net.toString(),
      cash: cash.net.toString(),
      bank: bank.net.toString(),
      overdueAr: { amount: new D(overdueAgg._sum.openAmount ?? 0).toString(), count: overdueAgg._count },
      today: { receipts: new D(receiptsToday._sum.amount ?? 0).toString(), invoicesIssued: new D(invoicesToday._sum.grandTotal ?? 0).toString() },
      pendingApprovals: { payments: pendingPay, creditNotes: pendingCn, refunds: pendingRf, supplierBills: pendingBill, expenses: pendingExp },
      recent: { invoices: recentInvoices, receipts: recentReceipts },
    });
  });

  // ---------------- Control reconciliation ----------------
  app.get("/reconciliation", { preHandler: [app.requirePermission("accounting.ledger.view")] }, async (req) => {
    const tenantId = tenantIdOf(req);
    const [ar, ap, clearing, techPayable, adv] = await Promise.all([glBalance(app, tenantId, "1200"), glBalance(app, tenantId, "2110"), glBalance(app, tenantId, "1150"), glBalance(app, tenantId, "2120"), glBalance(app, tenantId, "2300")]);
    const [arOpen, apOpen, techOpen, fees, receipts, remitted, advOpen] = await Promise.all([
      app.prisma.customerOpenItem.aggregate({ where: { tenantId, status: "OPEN" }, _sum: { openAmount: true } }),
      app.prisma.supplierOpenItem.aggregate({ where: { tenantId, status: "OPEN" }, _sum: { openAmount: true } }),
      app.prisma.technicianOpenItem.aggregate({ where: { tenantId, status: "OPEN" }, _sum: { openAmount: true } }),
      app.prisma.inspectionFee.aggregate({ where: { tenantId, status: "COLLECTED", collectedBy: "TECHNICIAN" }, _sum: { amount: true } }),
      app.prisma.customerReceipt.aggregate({ where: { tenantId, status: "POSTED", collectedBy: "TECHNICIAN" }, _sum: { amount: true } }),
      app.prisma.technicianCashRemittance.aggregate({ where: { tenantId, status: "RECEIVED" }, _sum: { amount: true } }),
      app.prisma.customerAdvance.aggregate({ where: { tenantId, status: { in: ["OPEN", "PARTIALLY_REFUNDED"] } }, _sum: { remaining: true } }),
    ]);
    const feesT = new D(fees._sum.amount ?? 0);
    const recT = new D(receipts._sum.amount ?? 0);
    const remT = new D(remitted._sum.amount ?? 0);
    const expectedClearing = feesT.plus(recT).minus(remT);
    const arT = new D(arOpen._sum.openAmount ?? 0);
    const apT = new D(apOpen._sum.openAmount ?? 0);
    const tpT = new D(techOpen._sum.openAmount ?? 0);
    const advT = new D(advOpen._sum.remaining ?? 0);
    return {
      ar: { control: ar.net.toString(), openItems: arT.toString(), reconciled: ar.net.equals(arT) },
      ap: { control: ap.net.abs().toString(), openItems: apT.toString(), reconciled: ap.net.abs().equals(apT) },
      technicianPayable: { control: techPayable.net.abs().toString(), openItems: tpT.toString(), reconciled: techPayable.net.abs().equals(tpT) },
      clearing: { control: clearing.net.toString(), technicianFees: feesT.toString(), technicianReceipts: recT.toString(), remittances: remT.toString(), expected: expectedClearing.toString(), reconciled: clearing.net.equals(expectedClearing) },
      customerAdvances: { control: adv.net.abs().toString(), outstanding: advT.toString(), reconciled: adv.net.abs().equals(advT) },
    };
  });

  // ---------------- Finance settings ----------------
  app.get("/settings", { preHandler: [app.requirePermission("settings.read")] }, async (req) => {
    const raw = await getModuleSettings(app, req.user!.tenantId, "finance");
    const parsed = financeSettingsSchema.safeParse(raw);
    return parsed.success ? parsed.data : DEFAULT_FINANCE_SETTINGS;
  });

  app.put("/settings", { preHandler: [app.requirePermission("finance.settings.manage")] }, async (req) => {
    const tenantId = tenantIdOf(req);
    const body = parseBody(financeSettingsSchema, req.body);
    const before = await getModuleSettings(app, tenantId, "finance");
    await app.prisma.$transaction(async (tx) => {
      for (const [key, value] of Object.entries(body)) {
        await tx.setting.upsert({
          where: { tenantId_module_key: { tenantId, module: "finance", key } },
          update: { value: value as object, updatedBy: req.user!.id },
          create: { tenantId, module: "finance", key, value: value as object, updatedBy: req.user!.id },
        });
      }
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: "FINANCE_SETTINGS_UPDATED", entityType: "Setting", entityId: "finance", before, after: body, ...requestMeta(req) });
    return body;
  });

  // ---------------- Expense categories helper for settings UI ----------------
  app.get("/accounts-by-type", { preHandler: [app.requirePermission("settings.read")] }, async (req) => {
    const q = z.object({ type: z.enum(["ASSET", "LIABILITY", "EQUITY", "REVENUE", "EXPENSE"]) }).parse(req.query);
    const accounts = await app.prisma.account.findMany({ where: { tenantId: req.user!.tenantId, type: q.type, isPostable: true, status: "ACTIVE" }, orderBy: { code: "asc" }, select: { id: true, code: true, nameEn: true, nameAr: true } });
    return accounts;
  });
}
