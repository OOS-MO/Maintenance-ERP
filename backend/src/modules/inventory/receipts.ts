// ============================================================
// PART 07 - Goods receipts (GRN)  /api/inventory/receipts
//
//  GET    list, GET :id
//  POST   create DRAFT (supplier purchase or contributed stock)
//  PATCH  :id        edit DRAFT
//  POST   :id/submit DRAFT -> PENDING_APPROVAL | APPROVED
//  POST   :id/approve four-eyes approval of PENDING_APPROVAL
//  POST   :id/post   stock in at line cost (moving weighted average) +
//                    journal: Dr Inventory 1400 + Dr Input VAT 1300 /
//                    Cr AP - Suppliers 2110 (AP open item), or Cr the
//                    receipt's credit account when there is no supplier
//  POST   :id/reverse while the received stock is still on hand
// ============================================================
import type { FastifyInstance } from "fastify";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { listQuerySchema, buildOrderBy, pageWindow, parseBody } from "../../services/list-query.js";
import { getFinanceSettings, getInventorySettings } from "../../services/settings.js";
import { allocateDocumentNumber } from "../../services/numbering.js";
import { D, roundMoney, type Decimal } from "../commercial/money.js";
import { ZCURRENCY, ZDATE, addDays, lockTenantKey, notFound, parsePaymentTerms, postFinance, rateFor, requireState, reverseFinance, toWire } from "../finance/common.js";
import { getBalance, lockStock, moveStock, roundQty } from "./stock.js";

export const ZQTY = z
  .string()
  .trim()
  .regex(/^\d{1,10}(\.\d{1,3})?$/, "Quantity must be a positive decimal string with at most 3 decimals");
export const ZUNIT = z
  .string()
  .trim()
  .regex(/^\d{1,10}(\.\d{1,4})?$/, "Unit cost must be a non-negative decimal string with at most 4 decimals");
export const ZTAXRATE = z.string().trim().regex(/^\d{1,3}(\.\d{1,2})?$/, "Tax rate must be a decimal string with at most 2 decimals");

const receiptLineSchema = z.object({
  itemId: z.string().min(1),
  quantity: ZQTY,
  unitCost: ZUNIT,
  taxRate: ZTAXRATE.optional(),
});
const createSchema = z.object({
  warehouseId: z.string().min(1),
  supplierId: z.string().min(1).optional(),
  supplierReference: z.string().trim().max(100).optional(),
  creditAccountCode: z.string().trim().max(20).optional(),
  receiptDate: ZDATE,
  dueDate: ZDATE.optional(),
  currency: ZCURRENCY.default("EGP"),
  notes: z.string().trim().max(2000).optional(),
  lines: z.array(receiptLineSchema).min(1).max(200),
});
const patchSchema = createSchema.partial().omit({ warehouseId: true });
const reverseSchema = z.object({ reason: z.string().trim().min(3).max(500) });

export type ReceiptLineInput = z.infer<typeof receiptLineSchema>;

export interface ReceiptLineRow {
  itemId: string;
  quantity: Decimal;
  unitCost: Decimal;
  amount: Decimal;
  taxRate: Decimal;
  taxAmount: Decimal;
  sortOrder: number;
}

export function positiveQty(v: Decimal, what = "Quantity"): void {
  if (!v.greaterThan(0)) throw new AppError(400, "INVALID_QUANTITY", `${what} must be greater than zero`);
}

/** Amount-based approval decision (settings threshold "0" = disabled). */
export function approvalFor(settings: { requireApproval: boolean; approvalThreshold: string }, total: Decimal): { required: boolean; threshold: Decimal | null } {
  const threshold = new D(settings.approvalThreshold);
  const above = threshold.greaterThan(0) && total.greaterThanOrEqualTo(threshold);
  return { required: settings.requireApproval || above, threshold: above ? threshold : null };
}

/** Validate warehouse, supplier / credit account and lines; returns
 * normalized rows and totals. */
export async function validateReceipt(app: FastifyInstance, tenantId: string, data: { warehouseId: string; supplierId?: string | null; creditAccountCode?: string | null; currency: string; lines: ReceiptLineInput[] }) {
  const warehouse = await app.prisma.warehouse.findFirst({ where: { id: data.warehouseId, tenantId } });
  if (!warehouse) throw new AppError(400, "INVALID_REFERENCE", "Warehouse does not exist in this tenant");
  if (!warehouse!.isActive) throw new AppError(409, "WAREHOUSE_INACTIVE", `Warehouse ${warehouse!.code} is not active`);
  if (data.supplierId) {
    const s = await app.prisma.supplier.findFirst({ where: { id: data.supplierId, tenantId, status: "ACTIVE" } });
    if (!s) throw new AppError(400, "INVALID_REFERENCE", "Supplier does not exist or is not ACTIVE");
  }
  const rows: ReceiptLineRow[] = [];
  let sortOrder = 1;
  for (const l of data.lines) {
    const qty = roundQty(new D(l.quantity));
    positiveQty(qty);
    const unitCost = new D(l.unitCost);
    const rate = l.taxRate ? new D(l.taxRate) : new D(0);
    if (rate.greaterThan(100)) throw new AppError(400, "INVALID_TAX_RATE", "Tax rate cannot exceed 100%");
    const item = await app.prisma.inventoryItem.findFirst({ where: { id: l.itemId, tenantId } });
    if (!item) throw new AppError(400, "INVALID_REFERENCE", "Item does not exist in this tenant");
    if (item!.status !== "ACTIVE") throw new AppError(409, "ITEM_INACTIVE", `Item ${item!.code} is not active`);
    const amount = roundMoney(qty.times(unitCost));
    const taxAmount = roundMoney(amount.times(rate).div(100));
    rows.push({ itemId: item!.id, quantity: qty, unitCost, amount, taxRate: rate, taxAmount, sortOrder: sortOrder++ });
  }
  const subtotal = roundMoney(rows.reduce((s, r) => s.plus(r.amount), new D(0)));
  const taxTotal = roundMoney(rows.reduce((s, r) => s.plus(r.taxAmount), new D(0)));
  const total = roundMoney(subtotal.plus(taxTotal));
  if (!total.greaterThan(0)) throw new AppError(400, "INVALID_AMOUNT", "The receipt total must be greater than zero");
  return { rows, subtotal, taxTotal, total };
}

/** Resolve + validate the credit account used when there is no supplier. */
export async function resolveCreditAccount(app: FastifyInstance, tenantId: string, code: string | null | undefined): Promise<string> {
  const settings = await getInventorySettings(app, tenantId);
  const wanted = code || settings.openingCreditAccount;
  const acct = await app.prisma.account.findFirst({ where: { tenantId, code: wanted, status: "ACTIVE", isPostable: true } });
  if (!acct) throw new AppError(400, "INVALID_ACCOUNT", `Credit account ${wanted} does not exist or is not a postable ACTIVE account`);
  if (acct!.isControl) throw new AppError(400, "INVALID_ACCOUNT", `Account ${wanted} is a control account and cannot be credited by a stock receipt`);
  if (!["ASSET", "LIABILITY", "EQUITY", "REVENUE"].includes(acct!.type)) throw new AppError(400, "INVALID_ACCOUNT", `Account ${wanted} (${acct!.type}) cannot be credited by a stock receipt`);
  return acct!.code;
}

export default async function stockReceiptRoutes(app: FastifyInstance) {
  const view = { preHandler: [app.requirePermission("inventory.transactions.view")] };

  const load = async (tenantId: string, id: string) => {
    const r = await app.prisma.stockReceipt.findFirst({ where: { id, tenantId }, include: { lines: { orderBy: { sortOrder: "asc" } } } });
    if (!r) notFound("Goods receipt");
    return r!;
  };

  app.get("/receipts", view, async (req) => {
    const q = listQuerySchema.extend({ status: z.string().optional(), supplierId: z.string().optional(), warehouseId: z.string().optional(), from: ZDATE.optional(), to: ZDATE.optional() }).parse(req.query);
    const where = {
      tenantId: req.user!.tenantId,
      ...(q.status ? { status: { in: q.status.split(",") as unknown as never[] } } : {}),
      ...(q.supplierId ? { supplierId: q.supplierId } : {}),
      ...(q.warehouseId ? { warehouseId: q.warehouseId } : {}),
      ...(q.from || q.to ? { receiptDate: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) } } : {}),
    };
    const [total, items] = await Promise.all([
      app.prisma.stockReceipt.count({ where }),
      app.prisma.stockReceipt.findMany({ where, orderBy: buildOrderBy(q, { receiptDate: "receiptDate", receiptNumber: "receiptNumber", createdAt: "createdAt" }), ...pageWindow(q), include: { lines: true } }),
    ]);
    return { total, page: q.page, limit: q.limit, items: toWire(items) };
  });

  app.get<{ Params: { id: string } }>("/receipts/:id", view, async (req) => {
    const r = await load(req.user!.tenantId, req.params.id);
    const [supplier, warehouse, items] = await Promise.all([
      r.supplierId ? app.prisma.supplier.findFirst({ where: { id: r.supplierId, tenantId: req.user!.tenantId } }) : null,
      app.prisma.warehouse.findFirst({ where: { id: r.warehouseId, tenantId: req.user!.tenantId } }),
      app.prisma.inventoryItem.findMany({ where: { tenantId: req.user!.tenantId, id: { in: r.lines.map((l) => l.itemId) } }, include: { uom: { select: { code: true, nameEn: true } } } }),
    ]);
    return toWire({ ...r, supplier, warehouse, lines: r.lines.map((l) => ({ ...l, item: items.find((i) => i.id === l.itemId) ?? null })) });
  });

  app.post("/receipts", { preHandler: [app.requirePermission("inventory.receipts.create")] }, async (req, reply) => {
    const body = parseBody(createSchema, req.body);
    const tenantId = req.user!.tenantId;
    const t = await validateReceipt(app, tenantId, body);
    const creditAccountCode = body.supplierId ? null : await resolveCreditAccount(app, tenantId, body.creditAccountCode);
    const settings = await getInventorySettings(app, tenantId);
    const approval = approvalFor(settings.receipts, t.total);
    const created = await app.prisma.$transaction(async (tx) => {
      await lockTenantKey(tx, `grn-create:${tenantId}:${body.supplierId ?? "none"}`);
      if (body.supplierReference && body.supplierId) {
        const dup = await tx.stockReceipt.findFirst({ where: { tenantId, supplierId: body.supplierId, supplierReference: body.supplierReference } });
        if (dup) throw new AppError(409, "DUPLICATE_SUPPLIER_REFERENCE", `Receipt reference ${body.supplierReference} already exists for this supplier (${dup.receiptNumber})`);
      }
      const receiptNumber = await allocateDocumentNumber(app, tenantId, "GOODS_RECEIPT", body.receiptDate, tx);
      return tx.stockReceipt.create({
        data: {
          tenantId,
          receiptNumber,
          status: "DRAFT",
          warehouseId: body.warehouseId,
          supplierId: body.supplierId ?? null,
          supplierReference: body.supplierReference ?? null,
          creditAccountCode,
          receiptDate: body.receiptDate,
          dueDate: body.dueDate ?? null,
          currency: body.currency,
          exchangeRate: new D(1),
          subtotal: t.subtotal,
          taxTotal: t.taxTotal,
          total: t.total,
          approvalRequired: approval.required,
          approvalThreshold: approval.threshold,
          notes: body.notes ?? null,
          createdBy: req.user!.id,
          updatedBy: req.user!.id,
          lines: { create: t.rows.map((r) => ({ tenantId, ...r })) },
        },
        include: { lines: true },
      });
    }).catch((e) => {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new AppError(409, "DUPLICATE_SUPPLIER_REFERENCE", "This supplier reference was just recorded on another receipt");
      throw e;
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "inventory", action: "GOODS_RECEIPT_CREATED", entityType: "StockReceipt", entityId: created.id, after: { receiptNumber: created.receiptNumber, total: t.total.toString(), lines: t.rows.length, supplierId: body.supplierId ?? null, approvalRequired: approval.required }, ...requestMeta(req) });
    reply.status(201);
    return toWire(created);
  });

  app.patch<{ Params: { id: string } }>("/receipts/:id", { preHandler: [app.requirePermission("inventory.receipts.create")] }, async (req) => {
    const body = parseBody(patchSchema, req.body);
    const tenantId = req.user!.tenantId;
    const r = await load(tenantId, req.params.id);
    requireState(r.status, ["DRAFT"], "Goods receipt");
    const lines = body.lines ?? r.lines.map((l) => ({ itemId: l.itemId, quantity: l.quantity.toString(), unitCost: l.unitCost.toString(), taxRate: new D(l.taxRate).isZero() ? undefined : l.taxRate.toString() }));
    const t = await validateReceipt(app, tenantId, { warehouseId: r.warehouseId, supplierId: r.supplierId, currency: body.currency ?? r.currency, lines });
    let creditAccountCode = r.creditAccountCode;
    if (!r.supplierId && (body.creditAccountCode !== undefined || creditAccountCode)) creditAccountCode = await resolveCreditAccount(app, tenantId, body.creditAccountCode ?? creditAccountCode);
    const settings = await getInventorySettings(app, tenantId);
    const approval = approvalFor(settings.receipts, t.total);
    const updated = await app.prisma.$transaction(async (tx) => {
      await lockTenantKey(tx, `grn:${tenantId}:${r.id}`);
      if (body.supplierReference && r.supplierId) {
        const dup = await tx.stockReceipt.findFirst({ where: { tenantId, supplierId: r.supplierId, supplierReference: body.supplierReference, NOT: { id: r.id } } });
        if (dup) throw new AppError(409, "DUPLICATE_SUPPLIER_REFERENCE", `Receipt reference ${body.supplierReference} already exists for this supplier (${dup.receiptNumber})`);
      }
      if (body.lines) await tx.stockReceiptLine.deleteMany({ where: { tenantId, receiptId: r.id } });
      return tx.stockReceipt.update({
        where: { id: r.id },
        data: {
          supplierReference: body.supplierReference !== undefined ? body.supplierReference : r.supplierReference,
          creditAccountCode,
          receiptDate: body.receiptDate ?? r.receiptDate,
          dueDate: body.dueDate !== undefined ? body.dueDate : r.dueDate,
          currency: body.currency ?? r.currency,
          notes: body.notes !== undefined ? body.notes : r.notes,
          subtotal: t.subtotal,
          taxTotal: t.taxTotal,
          total: t.total,
          approvalRequired: approval.required,
          approvalThreshold: approval.threshold,
          updatedBy: req.user!.id,
          ...(body.lines ? { lines: { create: t.rows.map((row) => ({ tenantId, ...row })) } } : {}),
        },
        include: { lines: true },
      });
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "inventory", action: "GOODS_RECEIPT_UPDATED", entityType: "StockReceipt", entityId: r.id, before: { total: r.total.toString() }, after: { total: updated.total.toString() }, ...requestMeta(req) });
    return toWire(updated);
  });

  app.post<{ Params: { id: string } }>("/receipts/:id/submit", { preHandler: [app.requirePermission("inventory.receipts.create")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const r = await load(tenantId, req.params.id);
    requireState(r.status, ["DRAFT"], "Goods receipt");
    const updated = await app.prisma.stockReceipt.update({ where: { id: r.id }, data: { status: r.approvalRequired ? "PENDING_APPROVAL" : "APPROVED", updatedBy: req.user!.id } });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "inventory", action: "GOODS_RECEIPT_SUBMITTED", entityType: "StockReceipt", entityId: r.id, after: { status: updated.status }, ...requestMeta(req) });
    return toWire(updated);
  });

  app.post<{ Params: { id: string } }>("/receipts/:id/approve", { preHandler: [app.requirePermission("inventory.receipts.approve")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const r = await load(tenantId, req.params.id);
    requireState(r.status, ["PENDING_APPROVAL"], "Goods receipt");
    if (r.createdBy === req.user!.id) throw new AppError(409, "FOUR_EYES_VIOLATION", "The creator cannot approve the goods receipt they created");
    const updated = await app.prisma.stockReceipt.update({ where: { id: r.id }, data: { status: "APPROVED", approvedBy: req.user!.id, approvedAt: new Date(), updatedBy: req.user!.id } });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "inventory", action: "GOODS_RECEIPT_APPROVED", entityType: "StockReceipt", entityId: r.id, after: { receiptNumber: r.receiptNumber }, ...requestMeta(req) });
    return toWire(updated);
  });

  app.post<{ Params: { id: string } }>("/receipts/:id/post", { preHandler: [app.requirePermission("inventory.receipts.post")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const result = await app.prisma.$transaction(async (tx) => {
      const r0 = await tx.stockReceipt.findFirst({ where: { id: req.params.id, tenantId } });
      if (!r0) notFound("Goods receipt");
      // DRAFT may be posted directly when no approval is required
      if (!(r0!.status === "APPROVED" || (r0!.status === "DRAFT" && !r0!.approvalRequired))) {
        requireState(r0!.status, ["APPROVED"], "Goods receipt");
      }
      await lockTenantKey(tx, `grn:${tenantId}:${r0!.id}`);
      const r = await tx.stockReceipt.findUniqueOrThrow({ where: { id: r0!.id }, include: { lines: { orderBy: { sortOrder: "asc" } } } });
      if (r.status === "POSTED") throw new AppError(409, "ALREADY_POSTED", `Goods receipt ${r.receiptNumber} is already posted`);
      const warehouse = await tx.warehouse.findFirst({ where: { id: r.warehouseId, tenantId } });
      if (!warehouse || !warehouse.isActive) throw new AppError(409, "WAREHOUSE_INACTIVE", "The warehouse of this receipt is not active");
      await lockStock(tx, tenantId, r.lines.map((l) => ({ itemId: l.itemId, warehouseId: r.warehouseId })));
      const items = await tx.inventoryItem.findMany({ where: { tenantId, id: { in: r.lines.map((l) => l.itemId) } }, select: { id: true, code: true } });
      const receiptDate = r.receiptDate;
      const rate = await rateFor(tx, tenantId, r.currency, receiptDate);
      for (const l of r.lines) {
        positiveQty(new D(l.quantity), `Line quantity of ${items.find((i) => i.id === l.itemId)?.code ?? l.itemId}`);
        await moveStock(tx, {
          tenantId,
          itemId: l.itemId,
          warehouseId: r.warehouseId,
          quantity: new D(l.quantity),
          value: new D(l.amount),
          movementType: "RECEIPT",
          documentType: "STOCK_RECEIPT",
          documentId: r.id,
          documentNumber: r.receiptNumber,
          lineId: l.id,
          movementDate: receiptDate,
          userId: req.user!.id,
          itemCode: items.find((i) => i.id === l.itemId)?.code,
        });
      }
      const posted = await postFinance(app, tx, {
        tenantId,
        userId: req.user!.id,
        sourceType: "STOCK_RECEIPT",
        sourceId: r.id,
        sourceNumber: r.receiptNumber,
        description: `Goods receipt ${r.receiptNumber} (${warehouse.code})`,
        entryDate: receiptDate,
        currency: r.currency,
        rate,
        eventType: "INVENTORY_RECEIPT",
        amounts: { INVENTORY: new D(r.subtotal), INPUT_VAT: new D(r.taxTotal), AP: new D(r.total) },
        ...(r.supplierId || !r.creditAccountCode ? {} : { roleCodes: { AP: r.creditAccountCode } }),
        dims: { supplierId: r.supplierId },
        idempotencyKey: `STOCK_RECEIPT:StockReceipt:${r.id}:POST`,
      });
      let dueDate: Date | null = null;
      if (r.supplierId) {
        const supplier = await tx.supplier.findFirst({ where: { id: r.supplierId, tenantId } });
        const fin = await getFinanceSettings(app, tenantId);
        dueDate = r.dueDate ?? addDays(receiptDate, parsePaymentTerms(supplier?.paymentTerms ?? null, fin.supplierBills.defaultDueDays));
        await tx.supplierOpenItem.upsert({
          where: { tenantId_originType_originId: { tenantId, originType: "STOCK_RECEIPT", originId: r.id } },
          update: {},
          create: { tenantId, supplierId: r.supplierId, originType: "STOCK_RECEIPT", originId: r.id, originNumber: r.receiptNumber, dueDate, originalAmount: new D(r.total), openAmount: new D(r.total), currency: r.currency, status: "OPEN", journalEntryId: posted.entryId },
        });
      }
      const updated = await tx.stockReceipt.update({
        where: { id: r.id },
        data: { status: "POSTED", dueDate: dueDate ?? r.dueDate, postedBy: req.user!.id, postedAt: new Date(), journalEntryId: posted.entryId, exchangeRate: rate, balance: r.supplierId ? new D(r.total) : new D(0), updatedBy: req.user!.id },
      });
      return { receipt: updated, posted };
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "inventory", action: "GOODS_RECEIPT_POSTED", entityType: "StockReceipt", entityId: result.receipt.id, after: { receiptNumber: result.receipt.receiptNumber, total: result.receipt.total.toString(), journal: result.posted.entryNumber }, ...requestMeta(req) });
    return toWire({ ...result.receipt, journalEntryNumber: result.posted.entryNumber });
  });

  app.post<{ Params: { id: string } }>("/receipts/:id/reverse", { preHandler: [app.requirePermission("inventory.receipts.reverse")] }, async (req) => {
    const body = parseBody(reverseSchema, req.body);
    const tenantId = req.user!.tenantId;
    const updated = await app.prisma.$transaction(async (tx) => {
      const r0 = await tx.stockReceipt.findFirst({ where: { id: req.params.id, tenantId } });
      if (!r0) notFound("Goods receipt");
      requireState(r0!.status, ["POSTED"], "Goods receipt");
      await lockTenantKey(tx, `grn:${tenantId}:${r0!.id}`);
      const r = await tx.stockReceipt.findUniqueOrThrow({ where: { id: r0!.id }, include: { lines: { orderBy: { sortOrder: "asc" } } } });
      if (new D(r.amountPaid).greaterThan(0)) throw new AppError(409, "RECEIPT_HAS_PAYMENTS", `Goods receipt ${r.receiptNumber} has supplier payments (${r.amountPaid.toString()}) - the AP open item must be settled first`);
      await lockStock(tx, tenantId, r.lines.map((l) => ({ itemId: l.itemId, warehouseId: r.warehouseId })));
      // pre-check: every line's stock must still be on hand
      for (const l of r.lines) {
        const b = await getBalance(tx, tenantId, l.itemId, r.warehouseId);
        if (b.quantity.lessThan(new D(l.quantity))) {
          throw new AppError(409, "INSUFFICIENT_STOCK_TO_REVERSE", `Item ${l.itemId}: only ${b.quantity.toString()} on hand in this warehouse, the receipt received ${new D(l.quantity).toString()} - reverse the issues first`);
        }
      }
      for (const l of r.lines) {
        await moveStock(tx, {
          tenantId,
          itemId: l.itemId,
          warehouseId: r.warehouseId,
          quantity: new D(l.quantity).neg(),
          value: new D(l.amount).neg(),
          movementType: "RECEIPT_REVERSAL",
          documentType: "STOCK_RECEIPT",
          documentId: r.id,
          documentNumber: r.receiptNumber,
          lineId: l.id,
          movementDate: new Date(),
          userId: req.user!.id,
        });
      }
      const reversed = r.journalEntryId
        ? await reverseFinance(app, tx, { tenantId, userId: req.user!.id, originalId: r.journalEntryId, reason: `Goods receipt ${r.receiptNumber} reversed: ${body.reason}`, description: `Reversal of goods receipt ${r.receiptNumber}`, sourceTypeOverride: "STOCK_RECEIPT" })
        : null;
      await tx.supplierOpenItem.updateMany({ where: { tenantId, originType: "STOCK_RECEIPT", originId: r.id, status: "OPEN" }, data: { status: "CANCELLED", openAmount: new D(0) } });
      return tx.stockReceipt.update({ where: { id: r.id }, data: { status: "REVERSED", reversedBy: req.user!.id, reversedAt: new Date(), reversalReason: body.reason, reversalEntryId: reversed?.entryId ?? null, balance: new D(0), updatedBy: req.user!.id } });
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "inventory", action: "GOODS_RECEIPT_REVERSED", entityType: "StockReceipt", entityId: updated.id, after: { receiptNumber: updated.receiptNumber, reason: body.reason }, ...requestMeta(req) });
    return toWire(updated);
  });
}
