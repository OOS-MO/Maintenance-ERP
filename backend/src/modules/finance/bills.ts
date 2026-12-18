// ============================================================
// PART 06 - Modules D + E: Supplier bills and expenses
//
// Supplier bills  /api/finance/supplier-bills
//   GET list, GET :id, POST create (DRAFT), PATCH :id (DRAFT),
//   POST :id/submit, POST :id/approve, POST :id/post, POST :id/void
//   Posting: Dr expense accounts (non-PARTS lines, by line) +
//   Dr Inventory 1400 (PARTS lines - PART 08: capitalised into
//   stock at unit cost amount/qty) + Dr Input VAT / Cr AP - Suppliers.
//   Due date from supplier payment terms. Duplicate supplier
//   reference (same supplier) is blocked.
//   Voiding a posted PARTS bill moves the stock back out - blocked
//   with 409 INSUFFICIENT_STOCK_TO_REVERSE when the parts are no
//   longer on hand (same rule as goods receipts).
// Expenses  /api/finance/expenses, /api/finance/expense-categories
//   GET list, GET :id, POST, PATCH, POST :id/submit|approve|post|reverse|void
//   Posting: Dr expense account (category) + Dr Input VAT / Cr Cash/Bank
//   (paid immediately). Receipt attachment required per setting.
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { listQuerySchema, buildOrderBy, pageWindow, parseBody } from "../../services/list-query.js";
import { getFinanceSettings } from "../../services/settings.js";
import { allocateDocumentNumber } from "../../services/numbering.js";
import { D, roundMoney, type Decimal } from "../commercial/money.js";
import { ZCURRENCY, ZDATE, ZMONEY, addDays, cashGlCode, defaultCashBankAccountId, loadFinTemplate, lockTenantKey, money, notFound, parsePaymentTerms, postFinance, rateFor, requireReason, requireState, reverseFinance, toWire, type FinTemplate } from "./common.js";
import { getBalance, lockStock, moveStock, roundQty } from "../inventory/stock.js";

const billLineSchema = z.object({
  lineType: z.enum(["EXPENSE", "PARTS", "SERVICES", "OTHER"]),
  expenseAccountCode: z.string().trim().max(20).optional(),
  serviceCategoryId: z.string().min(1).optional(),
  description: z.string().trim().min(1).max(300),
  amount: ZMONEY,
  taxRate: z.string().trim().regex(/^\d{1,3}(\.\d{1,2})?$/).optional(),
  // PART 08 - PARTS lines capitalise into inventory: item + target
  // warehouse + quantity (unit cost is derived = amount / quantity).
  itemId: z.string().min(1).optional(),
  warehouseId: z.string().min(1).optional(),
  quantity: z
    .string()
    .trim()
    .regex(/^\d{1,10}(\.\d{1,3})?$/, "Quantity must be a positive decimal string with at most 3 decimals")
    .optional(),
});
const billCreateSchema = z.object({
  supplierId: z.string().min(1),
  supplierReference: z.string().trim().max(100).optional(),
  billDate: ZDATE,
  dueDate: ZDATE.optional(),
  currency: ZCURRENCY.default("EGP"),
  notes: z.string().trim().max(2000).optional(),
  lines: z.array(billLineSchema).min(1).max(100),
});
const billPatchSchema = billCreateSchema.partial().omit({ supplierId: true });

const expenseLineDefault: Record<string, string> = { EXPENSE: "5390", PARTS: "5390", SERVICES: "5390", OTHER: "5390" };

const expenseCreateSchema = z.object({
  categoryId: z.string().min(1),
  payeeType: z.enum(["SUPPLIER", "TECHNICIAN", "OTHER"]),
  supplierId: z.string().min(1).optional(),
  technicianId: z.string().min(1).optional(),
  payeeName: z.string().trim().max(200).optional(),
  amount: ZMONEY,
  taxAmount: ZMONEY.optional(),
  currency: ZCURRENCY.default("EGP"),
  expenseDate: ZDATE,
  method: z.enum(["CASH", "BANK"]),
  cashBankAccountId: z.string().min(1).optional(),
  reference: z.string().trim().max(200).optional(),
  description: z.string().trim().max(1000).optional(),
  attachmentFileId: z.string().min(1).optional(),
});
const expensePatchSchema = expenseCreateSchema.partial().omit({ categoryId: true });

async function requireAttachment(app: FastifyInstance, tenantId: string, entityType: "SUPPLIER_BILL" | "EXPENSE", entityId: string, required: boolean, fileId?: string | null) {
  if (fileId) {
    const f = await app.prisma.storedFile.findFirst({ where: { id: fileId, tenantId } });
    if (!f) throw new AppError(400, "INVALID_ATTACHMENT", "Attachment file does not exist in this tenant");
  }
  const count = await app.prisma.attachment.count({ where: { tenantId, entityType, entityId } });
  if (required && count === 0 && !fileId) throw new AppError(409, "ATTACHMENT_REQUIRED", "An invoice/receipt attachment is required before posting (upload it on the document first)");
}

export default async function billRoutes(app: FastifyInstance) {
  const view = { preHandler: [app.requirePermission("supplier_bills.view")] };

  // ================= Supplier bills =================
  app.get("/supplier-bills", view, async (req) => {
    const q = listQuerySchema.extend({ status: z.string().optional(), supplierId: z.string().optional(), overdue: z.enum(["true", "false"]).optional() }).parse(req.query);
    const where = {
      tenantId: req.user!.tenantId,
      ...(q.status ? { status: { in: q.status.split(",") as unknown as never[] } } : {}),
      ...(q.supplierId ? { supplierId: q.supplierId } : {}),
      ...(q.overdue === "true" ? { balance: { gt: 0 }, dueDate: { lt: new Date() }, status: "POSTED" as never } : {}),
    };
    const [total, items] = await Promise.all([
      app.prisma.supplierBill.count({ where: where as never }),
      app.prisma.supplierBill.findMany({ where: where as never, orderBy: buildOrderBy(q, { billDate: "billDate", billNumber: "billNumber", dueDate: "dueDate", createdAt: "createdAt" }), ...pageWindow(q), include: { lines: true } }),
    ]);
    return { total, page: q.page, limit: q.limit, items: toWire(items) };
  });

  app.get<{ Params: { id: string } }>("/supplier-bills/:id", view, async (req) => {
    const b = await app.prisma.supplierBill.findFirst({ where: { id: req.params.id, tenantId: req.user!.tenantId }, include: { lines: true } });
    if (!b) notFound("Supplier bill");
    const supplier = await app.prisma.supplier.findFirst({ where: { id: b!.supplierId, tenantId: req.user!.tenantId } });
    return toWire({ ...b, supplier });
  });

  async function validateBillLines(app: FastifyInstance, tenantId: string, lines: z.infer<typeof billLineSchema>[]) {
    const rows = [];
    // PART 08: warehouses of PARTS lines are validated once per call
    const warehouseCache = new Map<string, { isActive: boolean; code: string } | null>();
    const itemCache = new Map<string, { status: string; code: string } | null>();
    for (const l of lines) {
      const amount = new D(l.amount);
      if (!amount.greaterThan(0)) throw new AppError(400, "INVALID_AMOUNT", "Line amount must be greater than zero");
      const rate = l.taxRate ? new D(l.taxRate) : new D(0);
      if (rate.greaterThan(100)) throw new AppError(400, "INVALID_TAX_RATE", "Tax rate cannot exceed 100%");
      const taxAmount = roundMoney(amount.times(rate).div(100));
      if (l.lineType === "PARTS") {
        // PART 08: PARTS lines carry quantity + item + warehouse and are
        // capitalised into Inventory 1400 instead of the expense account.
        if (!l.itemId || !l.warehouseId || !l.quantity) {
          throw new AppError(400, "PARTS_LINE_REQUIRES_STOCK_DATA", "PARTS lines require itemId, warehouseId and quantity (the line is capitalised into inventory)");
        }
        const qty = roundQty(new D(l.quantity));
        if (!qty.greaterThan(0)) throw new AppError(400, "INVALID_QUANTITY", "PARTS line quantity must be greater than zero");
        if (!warehouseCache.has(l.warehouseId)) warehouseCache.set(l.warehouseId, await app.prisma.warehouse.findFirst({ where: { id: l.warehouseId, tenantId }, select: { isActive: true, code: true } }));
        const wh = warehouseCache.get(l.warehouseId);
        if (!wh) throw new AppError(400, "INVALID_REFERENCE", "Warehouse does not exist in this tenant");
        if (!wh.isActive) throw new AppError(409, "WAREHOUSE_INACTIVE", `Warehouse ${wh.code} is not active`);
        if (!itemCache.has(l.itemId)) itemCache.set(l.itemId, await app.prisma.inventoryItem.findFirst({ where: { id: l.itemId, tenantId }, select: { status: true, code: true } }));
        const item = itemCache.get(l.itemId);
        if (!item) throw new AppError(400, "INVALID_REFERENCE", "Item does not exist in this tenant");
        if (item.status !== "ACTIVE") throw new AppError(409, "ITEM_INACTIVE", `Item ${item.code} is not active`);
        const unitCost = amount.div(qty).toDecimalPlaces(4, D.ROUND_HALF_UP);
        if (!unitCost.greaterThan(0)) throw new AppError(400, "INVALID_AMOUNT", "PARTS lines must have a positive unit cost (amount / quantity)");
        // the expense account column is NOT NULL: keep the supplied /
        // default code for traceability; PARTS lines never post to it
        const partsCode = l.expenseAccountCode ?? expenseLineDefault.PARTS;
        rows.push({ lineType: l.lineType, expenseAccountCode: partsCode, serviceCategoryId: l.serviceCategoryId ?? null, description: l.description, amount, taxRate: rate, taxAmount, lineTotal: roundMoney(amount.plus(taxAmount)), itemId: l.itemId, warehouseId: l.warehouseId, quantity: qty, unitCost });
        continue;
      }
      // non-PARTS lines: stock fields are always cleared (never mixed)
      const code = l.expenseAccountCode ?? expenseLineDefault[l.lineType];
      const acct = await app.prisma.account.findFirst({ where: { tenantId, code, status: "ACTIVE", isPostable: true } });
      if (!acct || acct.type !== "EXPENSE") throw new AppError(400, "INVALID_ACCOUNT", `Line expense account ${code} does not exist, is not postable or is not an EXPENSE account`);
      rows.push({ lineType: l.lineType, expenseAccountCode: code, serviceCategoryId: l.serviceCategoryId ?? null, description: l.description, amount, taxRate: rate, taxAmount, lineTotal: roundMoney(amount.plus(taxAmount)), itemId: null, warehouseId: null, quantity: null, unitCost: null });
    }
    const subtotal = roundMoney(rows.reduce((s, r) => s.plus(r.amount), new D(0)));
    const taxTotal = roundMoney(rows.reduce((s, r) => s.plus(r.taxAmount), new D(0)));
    return { rows, subtotal, taxTotal, total: roundMoney(subtotal.plus(taxTotal)) };
  }

  /** PART 08: a bill with PARTS lines needs a DEBIT INVENTORY (1400) line
   * in the SUPPLIER_BILL posting-rule template; give a clear error when an
   * owner-customized rule lacks it instead of an unbalanced journal. */
  function assertTemplateHasInventoryDebit(template: FinTemplate): void {
    const has = template.lines.some((l) => l.side === "DEBIT" && l.role === "INVENTORY");
    if (!has) throw new AppError(409, "POSTING_RULE_INVALID", "The SUPPLIER_BILL posting rule has no DEBIT INVENTORY line - PARTS bill lines capitalise into Inventory; add the line (Accounting > Posting Rules) or run the seed");
  }

  app.post("/supplier-bills", { preHandler: [app.requirePermission("supplier_bills.create")] }, async (req, reply) => {
    const body = parseBody(billCreateSchema, req.body);
    const tenantId = req.user!.tenantId;
    const settings = await getFinanceSettings(app, tenantId);
    const supplier = await app.prisma.supplier.findFirst({ where: { id: body.supplierId, tenantId, status: "ACTIVE" } });
    if (!supplier) throw new AppError(400, "INVALID_REFERENCE", "Supplier does not exist or is not ACTIVE");
    const t = await validateBillLines(app, tenantId, body.lines);
    const dueDays = parsePaymentTerms(supplier!.paymentTerms, settings.supplierBills.defaultDueDays);
    const dueDate = body.dueDate ?? addDays(body.billDate, dueDays);
    const created = await app.prisma.$transaction(async (tx) => {
      await lockTenantKey(tx, `bill-create:${tenantId}:${body.supplierId}`);
      if (body.supplierReference) {
        const dup = await tx.supplierBill.findFirst({ where: { tenantId, supplierId: body.supplierId, supplierReference: body.supplierReference } });
        if (dup) throw new AppError(409, "DUPLICATE_SUPPLIER_REFERENCE", `Supplier bill reference ${body.supplierReference} already exists (${dup.billNumber})`);
      }
      const billNumber = await allocateDocumentNumber(app, tenantId, "SUPPLIER_BILL", new Date(), tx);
      return tx.supplierBill.create({
        data: {
          tenantId,
          billNumber,
          status: "DRAFT",
          supplierId: body.supplierId,
          supplierReference: body.supplierReference ?? null,
          billDate: body.billDate,
          dueDate,
          currency: body.currency,
          exchangeRate: new D(1),
          subtotal: t.subtotal,
          taxTotal: t.taxTotal,
          total: t.total,
          balance: new D(0),
          approvalRequired: settings.supplierBills.requireApproval,
          notes: body.notes ?? null,
          createdBy: req.user!.id,
          updatedBy: req.user!.id,
          lines: { create: t.rows.map((r) => ({ tenantId, ...r })) },
        },
        include: { lines: true },
      });
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: "SUPPLIER_BILL_CREATED", entityType: "SupplierBill", entityId: created.id, after: { billNumber: created.billNumber, total: t.total.toString(), supplier: supplier!.code }, ...requestMeta(req) });
    reply.status(201);
    return toWire(created);
  });

  app.patch<{ Params: { id: string } }>("/supplier-bills/:id", { preHandler: [app.requirePermission("supplier_bills.update")] }, async (req) => {
    const body = parseBody(billPatchSchema, req.body);
    const tenantId = req.user!.tenantId;
    const b = await app.prisma.supplierBill.findFirst({ where: { id: req.params.id, tenantId } });
    if (!b) notFound("Supplier bill");
    requireState(b!.status, ["DRAFT"], "Supplier bill");
    const data: Record<string, unknown> = { updatedBy: req.user!.id };
    if (body.supplierReference !== undefined) data.supplierReference = body.supplierReference || null;
    if (body.billDate) data.billDate = body.billDate;
    if (body.dueDate) data.dueDate = body.dueDate;
    if (body.currency) data.currency = body.currency;
    if (body.notes !== undefined) data.notes = body.notes;
    let newLines: ReturnType<typeof validateBillLines> extends Promise<infer R> ? R | null : never = null;
    if (body.lines) {
      newLines = await validateBillLines(app, tenantId, body.lines);
      data.subtotal = newLines.subtotal;
      data.taxTotal = newLines.taxTotal;
      data.total = newLines.total;
    }
    const updated = await app.prisma.$transaction(async (tx) => {
      if (body.supplierReference) {
        const dup = await tx.supplierBill.findFirst({ where: { tenantId, supplierId: b!.supplierId, supplierReference: body.supplierReference, NOT: { id: b!.id } } });
        if (dup) throw new AppError(409, "DUPLICATE_SUPPLIER_REFERENCE", `Supplier bill reference ${body.supplierReference} already exists (${dup.billNumber})`);
      }
      if (newLines) {
        await tx.supplierBillLine.deleteMany({ where: { tenantId, billId: b!.id } });
        data.lines = { create: newLines.rows.map((r) => ({ tenantId, ...r })) };
      }
      return tx.supplierBill.update({ where: { id: b!.id }, data: data as never, include: { lines: true } });
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: "SUPPLIER_BILL_UPDATED", entityType: "SupplierBill", entityId: b!.id, before: { total: b!.total.toString() }, after: { total: updated.total.toString() }, ...requestMeta(req) });
    return toWire(updated);
  });

  app.post<{ Params: { id: string } }>("/supplier-bills/:id/submit", { preHandler: [app.requirePermission("supplier_bills.update")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const b = await app.prisma.supplierBill.findFirst({ where: { id: req.params.id, tenantId } });
    if (!b) notFound("Supplier bill");
    requireState(b!.status, ["DRAFT"], "Supplier bill");
    const updated = await app.prisma.supplierBill.update({ where: { id: b!.id }, data: { status: b!.approvalRequired ? "PENDING_APPROVAL" : "APPROVED", updatedBy: req.user!.id } });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: "SUPPLIER_BILL_SUBMITTED", entityType: "SupplierBill", entityId: b!.id, after: { status: updated.status }, ...requestMeta(req) });
    return toWire(updated);
  });

  app.post<{ Params: { id: string } }>("/supplier-bills/:id/approve", { preHandler: [app.requirePermission("supplier_bills.approve")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const b = await app.prisma.supplierBill.findFirst({ where: { id: req.params.id, tenantId } });
    if (!b) notFound("Supplier bill");
    requireState(b!.status, ["PENDING_APPROVAL"], "Supplier bill");
    if (b!.createdBy === req.user!.id) throw new AppError(409, "FOUR_EYES_VIOLATION", "The creator cannot approve the bill they created");
    const updated = await app.prisma.supplierBill.update({ where: { id: b!.id }, data: { status: "APPROVED", approvedBy: req.user!.id, approvedAt: new Date(), updatedBy: req.user!.id } });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: "SUPPLIER_BILL_APPROVED", entityType: "SupplierBill", entityId: b!.id, ...requestMeta(req) });
    return toWire(updated);
  });

  app.post<{ Params: { id: string } }>("/supplier-bills/:id/post", { preHandler: [app.requirePermission("supplier_bills.post")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const settings = await getFinanceSettings(app, tenantId);
    const result = await app.prisma.$transaction(async (tx) => {
      const b = await tx.supplierBill.findFirst({ where: { id: req.params.id, tenantId }, include: { lines: true } });
      if (!b) notFound("Supplier bill");
      requireState(b!.status, ["APPROVED"], "Supplier bill");
      await lockTenantKey(tx, `bill:${tenantId}:${b!.id}`);
      await requireAttachment(app, tenantId, "SUPPLIER_BILL", b!.id, settings.supplierBills.requireAttachment);
      const partsLines = b!.lines.filter((l) => l.lineType === "PARTS" && l.itemId && l.warehouseId);
      // PART 08: bills with PARTS lines need the INVENTORY debit role in
      // the SUPPLIER_BILL posting-rule template
      if (partsLines.length > 0) {
        assertTemplateHasInventoryDebit(await loadFinTemplate(tx, tenantId, "SUPPLIER_BILL"));
        await lockStock(tx, tenantId, partsLines.map((l) => ({ itemId: l.itemId!, warehouseId: l.warehouseId! })));
        for (const l of partsLines) {
          const warehouse = await tx.warehouse.findFirst({ where: { id: l.warehouseId!, tenantId } });
          if (!warehouse || !warehouse.isActive) throw new AppError(409, "WAREHOUSE_INACTIVE", `Warehouse of PARTS line "${l.description}" is not active`);
          const qty = roundQty(new D(l.quantity!));
          if (!qty.greaterThan(0)) throw new AppError(400, "INVALID_QUANTITY", `PARTS line "${l.description}" has a non-positive quantity`);
          await moveStock(tx, {
            tenantId,
            itemId: l.itemId!,
            warehouseId: l.warehouseId!,
            quantity: qty,
            value: new D(l.amount),
            movementType: "RECEIPT",
            documentType: "SUPPLIER_BILL",
            documentId: b!.id,
            documentNumber: b!.billNumber,
            lineId: l.id,
            movementDate: b!.billDate,
            userId: req.user!.id,
          });
        }
      }
      // expense lines by account code (PARTS lines are capitalised, not expensed)
      const expenseByCode: Record<string, Decimal> = {};
      let inventoryTotal = new D(0);
      for (const l of b!.lines) {
        if (l.lineType === "PARTS") inventoryTotal = inventoryTotal.plus(new D(l.amount));
        else expenseByCode[l.expenseAccountCode] = (expenseByCode[l.expenseAccountCode] ?? new D(0)).plus(new D(l.amount));
      }
      const total = new D(b!.total);
      const tax = new D(b!.taxTotal);
      const billDate = b!.billDate;
      const rate = await rateFor(tx, tenantId, b!.currency, billDate);
      const posted = await postFinance(app, tx, {
        tenantId,
        userId: req.user!.id,
        sourceType: "SUPPLIER_BILL",
        sourceId: b!.id,
        sourceNumber: b!.billNumber,
        description: `Supplier bill ${b!.billNumber}${b!.supplierReference ? ` (ref ${b!.supplierReference})` : ""}`,
        entryDate: billDate,
        currency: b!.currency,
        rate,
        eventType: "SUPPLIER_BILL",
        amounts: { INPUT_VAT: tax, AP: total, INVENTORY: inventoryTotal, expenseByCode },
        dims: { supplierId: b!.supplierId },
        idempotencyKey: `SUPPLIER_BILL:SupplierBill:${b!.id}:POST`,
      });
      await tx.supplierOpenItem.upsert({
        where: { tenantId_originType_originId: { tenantId, originType: "SUPPLIER_BILL", originId: b!.id } },
        update: {},
        create: { tenantId, supplierId: b!.supplierId, originType: "SUPPLIER_BILL", originId: b!.id, originNumber: b!.billNumber, dueDate: b!.dueDate, originalAmount: total, openAmount: total, currency: b!.currency, status: "OPEN", journalEntryId: posted.entryId },
      });
      return { bill: await tx.supplierBill.update({ where: { id: b!.id }, data: { status: "POSTED", postedBy: req.user!.id, postedAt: new Date(), journalEntryId: posted.entryId, balance: total, exchangeRate: rate, updatedBy: req.user!.id } }), posted };
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: "SUPPLIER_BILL_POSTED", entityType: "SupplierBill", entityId: result.bill.id, after: { billNumber: result.bill.billNumber, total: result.bill.total.toString(), journal: result.posted.entryNumber }, ...requestMeta(req) });
    return toWire({ ...result.bill, journalEntryNumber: result.posted.entryNumber });
  });

  app.post<{ Params: { id: string } }>("/supplier-bills/:id/void", { preHandler: [app.requirePermission("supplier_bills.void")] }, async (req) => {
    const body = parseBody(z.object({ reason: z.string().trim().min(3).max(500) }), req.body);
    const tenantId = req.user!.tenantId;
    const updated = await app.prisma.$transaction(async (tx) => {
      const b = await tx.supplierBill.findFirst({ where: { id: req.params.id, tenantId }, include: { lines: true } });
      if (!b) notFound("Supplier bill");
      requireState(b!.status, ["DRAFT", "PENDING_APPROVAL", "APPROVED", "POSTED"], "Supplier bill");
      if (new D(b!.amountPaid).greaterThan(0)) throw new AppError(409, "BILL_HAS_PAYMENTS", "A supplier bill with payments cannot be voided");
      let status: "VOID" | "REVERSED" = "VOID";
      if (b!.status === "POSTED") {
        status = "REVERSED";
        // PART 08: return the capitalised stock of PARTS lines first -
        // blocked when the parts are no longer on hand (same rule as
        // goods-receipt reversals)
        const partsLines = b!.lines.filter((l) => l.lineType === "PARTS" && l.itemId && l.warehouseId);
        if (partsLines.length > 0) {
          await lockStock(tx, tenantId, partsLines.map((l) => ({ itemId: l.itemId!, warehouseId: l.warehouseId! })));
          for (const l of partsLines) {
            const bal = await getBalance(tx, tenantId, l.itemId!, l.warehouseId!);
            if (bal.quantity.lessThan(new D(l.quantity!))) {
              throw new AppError(409, "INSUFFICIENT_STOCK_TO_REVERSE", `Item ${l.itemId}: only ${bal.quantity.toString()} on hand in this warehouse, the bill supplied ${new D(l.quantity!).toString()} - reverse the issues first`);
            }
          }
          for (const l of partsLines) {
            await moveStock(tx, {
              tenantId,
              itemId: l.itemId!,
              warehouseId: l.warehouseId!,
              quantity: new D(l.quantity!).neg(),
              value: new D(l.amount).neg(),
              movementType: "RECEIPT_REVERSAL",
              documentType: "SUPPLIER_BILL",
              documentId: b!.id,
              documentNumber: b!.billNumber,
              lineId: l.id,
              movementDate: new Date(),
              userId: req.user!.id,
            });
          }
        }
        if (b!.journalEntryId) await reverseFinance(app, tx, { tenantId, userId: req.user!.id, originalId: b!.journalEntryId, reason: `Supplier bill ${b!.billNumber} voided: ${body.reason}`, description: `Reversal of supplier bill ${b!.billNumber}`, sourceTypeOverride: "SUPPLIER_BILL" });
        await tx.supplierOpenItem.updateMany({ where: { tenantId, originType: "SUPPLIER_BILL", originId: b!.id, status: "OPEN" }, data: { status: "CANCELLED", openAmount: new D(0) } });
      }
      return tx.supplierBill.update({ where: { id: b!.id }, data: { status, voidedBy: req.user!.id, voidedAt: new Date(), voidReason: body.reason, balance: new D(0), updatedBy: req.user!.id } });
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: "SUPPLIER_BILL_VOIDED", entityType: "SupplierBill", entityId: updated.id, after: { status: updated.status, reason: body.reason }, ...requestMeta(req) });
    return toWire(updated);
  });

  // ================= Expense categories =================
  app.get("/expense-categories", { preHandler: [app.requirePermission("expenses.view")] }, async (req) => {
    const items = await app.prisma.expenseCategory.findMany({ where: { tenantId: req.user!.tenantId }, orderBy: [{ sortOrder: "asc" }, { code: "asc" }] });
    return toWire(items);
  });
  const catSchema = z.object({ code: z.string().trim().min(1).max(30), nameEn: z.string().trim().min(1).max(120), nameAr: z.string().trim().max(120).optional(), expenseAccountCode: z.string().trim().min(4).max(10), isActive: z.boolean().optional() });
  app.post("/expense-categories", { preHandler: [app.requirePermission("finance.settings.manage")] }, async (req, reply) => {
    const body = parseBody(catSchema, req.body);
    const tenantId = req.user!.tenantId;
    const acct = await app.prisma.account.findFirst({ where: { tenantId, code: body.expenseAccountCode, status: "ACTIVE", isPostable: true } });
    if (!acct || acct.type !== "EXPENSE") throw new AppError(400, "INVALID_ACCOUNT", "Expense account does not exist, is not postable or is not an EXPENSE account");
    const exists = await app.prisma.expenseCategory.findFirst({ where: { tenantId, code: body.code } });
    if (exists) throw new AppError(409, "CODE_EXISTS", `Expense category code ${body.code} already exists`);
    const created = await app.prisma.expenseCategory.create({ data: { tenantId, ...body, nameAr: body.nameAr || null } });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: "EXPENSE_CATEGORY_CREATED", entityType: "ExpenseCategory", entityId: created.id, after: { code: created.code }, ...requestMeta(req) });
    reply.status(201);
    return toWire(created);
  });
  app.patch<{ Params: { id: string } }>("/expense-categories/:id", { preHandler: [app.requirePermission("finance.settings.manage")] }, async (req) => {
    const body = parseBody(catSchema.partial(), req.body);
    const tenantId = req.user!.tenantId;
    const c = await app.prisma.expenseCategory.findFirst({ where: { id: req.params.id, tenantId } });
    if (!c) notFound("Expense category");
    if (body.expenseAccountCode) {
      const acct = await app.prisma.account.findFirst({ where: { tenantId, code: body.expenseAccountCode, status: "ACTIVE", isPostable: true } });
      if (!acct || acct.type !== "EXPENSE") throw new AppError(400, "INVALID_ACCOUNT", "Expense account does not exist, is not postable or is not an EXPENSE account");
    }
    const updated = await app.prisma.expenseCategory.update({ where: { id: c!.id }, data: body as never });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: "EXPENSE_CATEGORY_UPDATED", entityType: "ExpenseCategory", entityId: c!.id, before: { code: c!.code, active: c!.isActive }, after: { code: updated.code, active: updated.isActive }, ...requestMeta(req) });
    return toWire(updated);
  });

  // ================= Expenses =================
  const expView = { preHandler: [app.requirePermission("expenses.view")] };
  app.get("/expenses", expView, async (req) => {
    const q = listQuerySchema.extend({ status: z.string().optional(), categoryId: z.string().optional(), from: ZDATE.optional(), to: ZDATE.optional() }).parse(req.query);
    const where = {
      tenantId: req.user!.tenantId,
      ...(q.status ? { status: { in: q.status.split(",") as unknown as never[] } } : {}),
      ...(q.categoryId ? { categoryId: q.categoryId } : {}),
      ...(q.from || q.to ? { expenseDate: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) } } : {}),
    };
    const [total, items] = await Promise.all([
      app.prisma.expense.count({ where }),
      app.prisma.expense.findMany({ where, orderBy: buildOrderBy(q, { expenseDate: "expenseDate", expenseNumber: "expenseNumber", createdAt: "createdAt" }), ...pageWindow(q) }),
    ]);
    return { total, page: q.page, limit: q.limit, items: toWire(items) };
  });
  app.get<{ Params: { id: string } }>("/expenses/:id", expView, async (req) => {
    const e = await app.prisma.expense.findFirst({ where: { id: req.params.id, tenantId: req.user!.tenantId } });
    if (!e) notFound("Expense");
    const [category, supplier, technician, attachments] = await Promise.all([
      app.prisma.expenseCategory.findFirst({ where: { id: e!.categoryId, tenantId: req.user!.tenantId } }),
      e!.supplierId ? app.prisma.supplier.findFirst({ where: { id: e!.supplierId, tenantId: req.user!.tenantId } }) : null,
      e!.technicianId ? app.prisma.technician.findFirst({ where: { id: e!.technicianId, tenantId: req.user!.tenantId } }) : null,
      app.prisma.attachment.findMany({ where: { tenantId: req.user!.tenantId, entityType: "EXPENSE", entityId: e!.id }, include: { file: { select: { id: true, originalName: true, mimeType: true } } } }),
    ]);
    return toWire({ ...e, category, supplier, technician, attachments });
  });

  async function validateExpense(app: FastifyInstance, tenantId: string, body: z.infer<typeof expenseCreateSchema>, categoryId: string) {
    const category = await app.prisma.expenseCategory.findFirst({ where: { id: categoryId, tenantId, isActive: true } });
    if (!category) throw new AppError(400, "INVALID_REFERENCE", "Expense category does not exist or is not active");
    const amount = new D(body.amount);
    if (!amount.greaterThan(0)) throw new AppError(400, "INVALID_AMOUNT", "Expense amount must be greater than zero");
    const tax = new D(body.taxAmount ?? "0");
    if (tax.greaterThan(amount)) throw new AppError(400, "INVALID_TAX", "Tax amount cannot exceed the expense amount");
    if (body.payeeType === "SUPPLIER" && !body.supplierId) throw new AppError(400, "SUPPLIER_REQUIRED", "Supplier payee requires supplierId");
    if (body.payeeType === "TECHNICIAN" && !body.technicianId) throw new AppError(400, "TECHNICIAN_REQUIRED", "Technician payee requires technicianId");
    if (body.payeeType === "OTHER" && !body.payeeName?.trim()) throw new AppError(400, "PAYEE_NAME_REQUIRED", "Other payees require a payee name");
    if (body.supplierId) {
      const s = await app.prisma.supplier.findFirst({ where: { id: body.supplierId, tenantId } });
      if (!s) throw new AppError(400, "INVALID_REFERENCE", "Supplier does not exist");
    }
    if (body.technicianId) {
      const t = await app.prisma.technician.findFirst({ where: { id: body.technicianId, tenantId } });
      if (!t) throw new AppError(400, "INVALID_REFERENCE", "Technician does not exist");
    }
    if (body.cashBankAccountId) {
      const a = await app.prisma.cashBankAccount.findFirst({ where: { id: body.cashBankAccountId, tenantId, status: "ACTIVE" } });
      if (!a) throw new AppError(400, "INVALID_CASH_ACCOUNT", "Cash/bank account does not exist or is not ACTIVE");
      if (a.kind !== body.method) throw new AppError(400, "CASH_ACCOUNT_KIND_MISMATCH", `Method ${body.method} requires a ${body.method} account`);
    }
    const settings = await getFinanceSettings(app, tenantId);
    const approvalRequired = settings.expenses.requireApproval && amount.greaterThanOrEqualTo(new D(settings.expenses.approvalThreshold));
    return { category: category!, amount, tax, total: roundMoney(amount.plus(tax)), approvalRequired };
  }

  app.post("/expenses", { preHandler: [app.requirePermission("expenses.create")] }, async (req, reply) => {
    const body = parseBody(expenseCreateSchema, req.body);
    const tenantId = req.user!.tenantId;
    const v = await validateExpense(app, tenantId, body, body.categoryId);
    if (body.attachmentFileId) {
      const f = await app.prisma.storedFile.findFirst({ where: { id: body.attachmentFileId, tenantId } });
      if (!f) throw new AppError(400, "INVALID_ATTACHMENT", "Attachment file does not exist in this tenant");
    }
    const cashBankAccountId = body.cashBankAccountId ?? (await defaultCashBankAccountId(app.prisma, tenantId, body.method));
    const created = await app.prisma.$transaction(async (tx) => {
      await lockTenantKey(tx, `expense-create:${tenantId}`);
      const expenseNumber = await allocateDocumentNumber(app, tenantId, "EXPENSE", new Date(), tx);
      return tx.expense.create({
        data: {
          tenantId,
          expenseNumber,
          status: "DRAFT",
          categoryId: v.category.id,
          payeeType: body.payeeType,
          supplierId: body.payeeType === "SUPPLIER" ? body.supplierId! : null,
          technicianId: body.payeeType === "TECHNICIAN" ? body.technicianId! : null,
          payeeName: body.payeeName ?? null,
          amount: v.amount,
          taxAmount: v.tax,
          total: v.total,
          currency: body.currency,
          exchangeRate: new D(1),
          expenseDate: body.expenseDate,
          method: body.method,
          cashBankAccountId,
          reference: body.reference ?? null,
          description: body.description ?? null,
          attachmentFileId: body.attachmentFileId ?? null,
          approvalRequired: v.approvalRequired,
          createdBy: req.user!.id,
          updatedBy: req.user!.id,
        },
      });
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: "EXPENSE_CREATED", entityType: "Expense", entityId: created.id, after: { expenseNumber: created.expenseNumber, total: v.total.toString(), category: v.category.code }, ...requestMeta(req) });
    reply.status(201);
    return toWire(created);
  });

  app.patch<{ Params: { id: string } }>("/expenses/:id", { preHandler: [app.requirePermission("expenses.update")] }, async (req) => {
    const body = parseBody(expensePatchSchema, req.body);
    const tenantId = req.user!.tenantId;
    const e = await app.prisma.expense.findFirst({ where: { id: req.params.id, tenantId } });
    if (!e) notFound("Expense");
    requireState(e!.status, ["DRAFT"], "Expense");
    const merged = { categoryId: e!.categoryId, payeeType: e!.payeeType, supplierId: e!.supplierId ?? undefined, technicianId: e!.technicianId ?? undefined, payeeName: e!.payeeName ?? undefined, amount: new D(e!.amount).toString(), taxAmount: new D(e!.taxAmount).toString(), currency: e!.currency, expenseDate: e!.expenseDate, method: e!.method, cashBankAccountId: e!.cashBankAccountId ?? undefined, reference: body.reference ?? e!.reference ?? undefined, description: body.description ?? e!.description ?? undefined, attachmentFileId: body.attachmentFileId ?? e!.attachmentFileId ?? undefined, ...body };
    const v = await validateExpense(app, tenantId, merged as never, e!.categoryId);
    const data: Record<string, unknown> = { amount: v.amount, taxAmount: v.tax, total: v.total, approvalRequired: v.approvalRequired, payeeType: merged.payeeType, supplierId: merged.payeeType === "SUPPLIER" ? merged.supplierId ?? null : null, technicianId: merged.payeeType === "TECHNICIAN" ? merged.technicianId ?? null : null, payeeName: merged.payeeName ?? null, currency: merged.currency, expenseDate: merged.expenseDate, method: merged.method, cashBankAccountId: merged.cashBankAccountId ?? (await defaultCashBankAccountId(app.prisma, tenantId, merged.method)), reference: merged.reference ?? null, description: merged.description ?? null, attachmentFileId: merged.attachmentFileId ?? null, updatedBy: req.user!.id };
    const updated = await app.prisma.expense.update({ where: { id: e!.id }, data: data as never });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: "EXPENSE_UPDATED", entityType: "Expense", entityId: e!.id, before: { total: e!.total.toString() }, after: { total: updated.total.toString() }, ...requestMeta(req) });
    return toWire(updated);
  });

  app.post<{ Params: { id: string } }>("/expenses/:id/submit", { preHandler: [app.requirePermission("expenses.update")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const e = await app.prisma.expense.findFirst({ where: { id: req.params.id, tenantId } });
    if (!e) notFound("Expense");
    requireState(e!.status, ["DRAFT"], "Expense");
    const updated = await app.prisma.expense.update({ where: { id: e!.id }, data: { status: e!.approvalRequired ? "PENDING_APPROVAL" : "APPROVED", updatedBy: req.user!.id } });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: "EXPENSE_SUBMITTED", entityType: "Expense", entityId: e!.id, after: { status: updated.status }, ...requestMeta(req) });
    return toWire(updated);
  });

  app.post<{ Params: { id: string } }>("/expenses/:id/approve", { preHandler: [app.requirePermission("expenses.approve")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const e = await app.prisma.expense.findFirst({ where: { id: req.params.id, tenantId } });
    if (!e) notFound("Expense");
    requireState(e!.status, ["PENDING_APPROVAL"], "Expense");
    if (e!.createdBy === req.user!.id) throw new AppError(409, "FOUR_EYES_VIOLATION", "The creator cannot approve the expense they created");
    const updated = await app.prisma.expense.update({ where: { id: e!.id }, data: { status: "APPROVED", approvedBy: req.user!.id, approvedAt: new Date(), updatedBy: req.user!.id } });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: "EXPENSE_APPROVED", entityType: "Expense", entityId: e!.id, ...requestMeta(req) });
    return toWire(updated);
  });

  app.post<{ Params: { id: string } }>("/expenses/:id/post", { preHandler: [app.requirePermission("expenses.post")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const settings = await getFinanceSettings(app, tenantId);
    const result = await app.prisma.$transaction(async (tx) => {
      const e = await tx.expense.findFirst({ where: { id: req.params.id, tenantId } });
      if (!e) notFound("Expense");
      requireState(e!.status, ["APPROVED"], "Expense");
      await lockTenantKey(tx, `expense:${tenantId}:${e!.id}`);
      await requireAttachment(app, tenantId, "EXPENSE", e!.id, settings.expenses.requireAttachment, e!.attachmentFileId);
      const cat = await tx.expenseCategory.findFirst({ where: { id: e!.categoryId, tenantId } });
      if (!cat) throw new AppError(400, "INVALID_REFERENCE", "Expense category no longer exists");
      const rate = await rateFor(tx, tenantId, e!.currency, e!.expenseDate);
      const template = await loadFinTemplate(tx, tenantId, "EXPENSE_DOCUMENT");
      const cashCode = await cashGlCode(tx, tenantId, e!.method as "CASH" | "BANK", e!.cashBankAccountId, template);
      const posted = await postFinance(app, tx, {
        tenantId,
        userId: req.user!.id,
        sourceType: "EXPENSE",
        sourceId: e!.id,
        sourceNumber: e!.expenseNumber,
        description: `Expense ${e!.expenseNumber} (${cat.code})${e!.reference ? ` ref ${e!.reference}` : ""}`,
        entryDate: e!.expenseDate,
        currency: e!.currency,
        rate,
        eventType: "EXPENSE_DOCUMENT",
        amounts: { CASH_BY_METHOD: new D(e!.total), INPUT_VAT: new D(e!.taxAmount), expenseByCode: { [cat.expenseAccountCode]: new D(e!.amount) } },
        cashGlCode: cashCode,
        dims: { supplierId: e!.supplierId, technicianId: e!.technicianId },
        idempotencyKey: `EXPENSE:Expense:${e!.id}:POST`,
      });
      return { expense: await tx.expense.update({ where: { id: e!.id }, data: { status: "POSTED", postedBy: req.user!.id, postedAt: new Date(), journalEntryId: posted.entryId, exchangeRate: rate, updatedBy: req.user!.id } }), posted };
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: "EXPENSE_POSTED", entityType: "Expense", entityId: result.expense.id, after: { expenseNumber: result.expense.expenseNumber, total: result.expense.total.toString(), journal: result.posted.entryNumber }, ...requestMeta(req) });
    return toWire({ ...result.expense, journalEntryNumber: result.posted.entryNumber });
  });

  app.post<{ Params: { id: string } }>("/expenses/:id/reverse", { preHandler: [app.requirePermission("expenses.reverse")] }, async (req) => {
    const body = parseBody(z.object({ reason: z.string().trim().min(3).max(500) }), req.body);
    const tenantId = req.user!.tenantId;
    const updated = await app.prisma.$transaction(async (tx) => {
      const e = await tx.expense.findFirst({ where: { id: req.params.id, tenantId } });
      if (!e) notFound("Expense");
      requireState(e!.status, ["POSTED"], "Expense");
      if (e!.journalEntryId) await reverseFinance(app, tx, { tenantId, userId: req.user!.id, originalId: e!.journalEntryId, reason: `Expense ${e!.expenseNumber} reversed: ${body.reason}`, description: `Reversal of expense ${e!.expenseNumber}`, sourceTypeOverride: "EXPENSE" });
      return tx.expense.update({ where: { id: e!.id }, data: { status: "REVERSED", voidedBy: req.user!.id, voidedAt: new Date(), voidReason: body.reason, updatedBy: req.user!.id } });
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: "EXPENSE_REVERSED", entityType: "Expense", entityId: updated.id, after: { reason: body.reason }, ...requestMeta(req) });
    return toWire(updated);
  });

  app.post<{ Params: { id: string } }>("/expenses/:id/void", { preHandler: [app.requirePermission("expenses.update")] }, async (req) => {
    const body = parseBody(z.object({ reason: z.string().trim().min(3).max(500) }), req.body);
    const tenantId = req.user!.tenantId;
    const e = await app.prisma.expense.findFirst({ where: { id: req.params.id, tenantId } });
    if (!e) notFound("Expense");
    requireState(e!.status, ["DRAFT", "PENDING_APPROVAL", "APPROVED"], "Expense");
    const updated = await app.prisma.expense.update({ where: { id: e!.id }, data: { status: "VOID", voidedBy: req.user!.id, voidedAt: new Date(), voidReason: body.reason, updatedBy: req.user!.id } });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: "EXPENSE_VOIDED", entityType: "Expense", entityId: e!.id, after: { reason: body.reason }, ...requestMeta(req) });
    return toWire(updated);
  });
}

export { requireAttachment };
