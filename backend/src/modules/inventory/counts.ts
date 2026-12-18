// ============================================================
// PART 09 - Stock counts  /api/inventory/counts
//
//  GET    list, GET :id
//  POST   create DRAFT (warehouse, date, counted qty per item,
//         optional unit cost for surplus lines)
//  PATCH  :id        edit DRAFT
//  POST   :id/post   four-eyes (poster != creator). Per line:
//                    diff = counted - system on hand. Surplus moves
//                    in at the current average (or the entered unit
//                    cost), shortage moves out at the current
//                    average (full remaining value when the shelf is
//                    counted empty). The NET value difference posts
//                    through postFinance:
//                      net surplus  -> INVENTORY_ADJUST
//                        (Dr Inventory 1400 / Cr stock-adjustment
//                         expense, default 5390)
//                      net shortage -> INVENTORY_ISSUE
//                        (Dr expense / Cr Inventory 1400)
//  POST   :id/reverse undoes every adjustment (stock first, then
//                    the mirrored journal) - reason required
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { listQuerySchema, buildOrderBy, pageWindow, parseBody } from "../../services/list-query.js";
import { getInventorySettings } from "../../services/settings.js";
import { allocateDocumentNumber } from "../../services/numbering.js";
import { D, roundMoney, type Decimal } from "../commercial/money.js";
import { ZDATE, lockTenantKey, notFound, postFinance, rateFor, requireReason, requireState, reverseFinance, toWire } from "../finance/common.js";
import { getBalance, issueCost, lockStock, moveStock, roundQty } from "./stock.js";
import { ZQTY, ZUNIT } from "./receipts.js";

const lineSchema = z.object({ itemId: z.string().min(1), countedQty: ZQTY, unitCost: ZUNIT.optional() });
const createSchema = z.object({
  warehouseId: z.string().min(1),
  countDate: ZDATE,
  notes: z.string().trim().max(2000).optional(),
  lines: z.array(lineSchema).min(1).max(200),
});
const patchSchema = createSchema.partial().omit({ warehouseId: true });
const reverseSchema = z.object({ reason: z.string().trim().min(3).max(500) });

type LineInput = z.infer<typeof lineSchema>;

/** Resolve + validate the stock-adjustment expense account (setting
 * stockAdjust.defaultAccountCode, default 5390). */
async function resolveAdjustAccount(app: FastifyInstance, tenantId: string): Promise<string> {
  const settings = await getInventorySettings(app, tenantId);
  const code = settings.stockAdjust.defaultAccountCode;
  const a = await app.prisma.account.findFirst({ where: { tenantId, code, status: "ACTIVE", isPostable: true } });
  if (!a || a.type !== "EXPENSE") throw new AppError(400, "INVALID_ACCOUNT", `Stock-adjustment account ${code} does not exist, is not postable or is not an EXPENSE account (Settings > Inventory > stockAdjust.defaultAccountCode)`);
  return a.code;
}

async function validateCount(app: FastifyInstance, tenantId: string, data: { warehouseId: string; lines: LineInput[] }) {
  const warehouse = await app.prisma.warehouse.findFirst({ where: { id: data.warehouseId, tenantId } });
  if (!warehouse) throw new AppError(400, "INVALID_REFERENCE", "Warehouse does not exist in this tenant");
  if (!warehouse!.isActive) throw new AppError(409, "WAREHOUSE_INACTIVE", `Warehouse ${warehouse!.code} is not active`);
  const rows: { itemId: string; countedQty: Decimal; unitCost: Decimal; sortOrder: number }[] = [];
  let sortOrder = 1;
  for (const l of data.lines) {
    const counted = roundQty(new D(l.countedQty));
    // a physical count can legitimately be zero (shelves empty)
    if (counted.lessThan(0)) throw new AppError(400, "INVALID_QUANTITY", "Counted quantity cannot be negative");
    const item = await app.prisma.inventoryItem.findFirst({ where: { id: l.itemId, tenantId } });
    if (!item) throw new AppError(400, "INVALID_REFERENCE", "Item does not exist in this tenant");
    if (item!.status !== "ACTIVE") throw new AppError(409, "ITEM_INACTIVE", `Item ${item!.code} is not active`);
    rows.push({ itemId: item!.id, countedQty: counted, unitCost: l.unitCost ? new D(l.unitCost) : new D(0), sortOrder: sortOrder++ });
  }
  return rows;
}

export default async function stockCountRoutes(app: FastifyInstance) {
  const view = { preHandler: [app.requirePermission("inventory.transactions.view")] };

  const load = async (tenantId: string, id: string) => {
    const r = await app.prisma.stockCount.findFirst({ where: { id, tenantId }, include: { lines: { orderBy: { sortOrder: "asc" } } } });
    if (!r) notFound("Stock count");
    return r!;
  };

  app.get("/counts", view, async (req) => {
    const q = listQuerySchema.extend({
      status: z.string().optional(),
      warehouseId: z.string().optional(),
      from: ZDATE.optional(),
      to: ZDATE.optional(),
    }).parse(req.query);
    const where = {
      tenantId: req.user!.tenantId,
      ...(q.status ? { status: { in: q.status.split(",") as unknown as never[] } } : {}),
      ...(q.warehouseId ? { warehouseId: q.warehouseId } : {}),
      ...(q.from || q.to ? { countDate: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) } } : {}),
    };
    const [total, items] = await Promise.all([
      app.prisma.stockCount.count({ where }),
      app.prisma.stockCount.findMany({ where, orderBy: buildOrderBy(q, { countDate: "countDate", countNumber: "countNumber", createdAt: "createdAt" }), ...pageWindow(q), include: { lines: true } }),
    ]);
    return { total, page: q.page, limit: q.limit, items: toWire(items) };
  });

  app.get<{ Params: { id: string } }>("/counts/:id", view, async (req) => {
    const r = await load(req.user!.tenantId, req.params.id);
    const [warehouse, items] = await Promise.all([
      app.prisma.warehouse.findFirst({ where: { id: r.warehouseId, tenantId: req.user!.tenantId } }),
      app.prisma.inventoryItem.findMany({ where: { tenantId: req.user!.tenantId, id: { in: r.lines.map((l) => l.itemId) } }, include: { uom: { select: { code: true, nameEn: true } } } }),
    ]);
    return toWire({ ...r, warehouse, lines: r.lines.map((l) => ({ ...l, item: items.find((i) => i.id === l.itemId) ?? null })) });
  });

  app.post("/counts", { preHandler: [app.requirePermission("inventory.counts.create")] }, async (req, reply) => {
    const body = parseBody(createSchema, req.body);
    const tenantId = req.user!.tenantId;
    const rows = await validateCount(app, tenantId, body);
    const created = await app.prisma.$transaction(async (tx) => {
      const countNumber = await allocateDocumentNumber(app, tenantId, "STOCK_COUNT", body.countDate, tx);
      return tx.stockCount.create({
        data: {
          tenantId,
          countNumber,
          status: "DRAFT",
          warehouseId: body.warehouseId,
          countDate: body.countDate,
          notes: body.notes ?? null,
          createdBy: req.user!.id,
          updatedBy: req.user!.id,
          lines: { create: rows.map((r) => ({ tenantId, ...r })) },
        },
        include: { lines: true },
      });
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "inventory", action: "STOCK_COUNT_CREATED", entityType: "StockCount", entityId: created.id, after: { countNumber: created.countNumber, lines: rows.length, warehouseId: body.warehouseId }, ...requestMeta(req) });
    reply.status(201);
    return toWire(created);
  });

  app.patch<{ Params: { id: string } }>("/counts/:id", { preHandler: [app.requirePermission("inventory.counts.create")] }, async (req) => {
    const body = parseBody(patchSchema, req.body);
    const tenantId = req.user!.tenantId;
    const r = await load(tenantId, req.params.id);
    requireState(r.status, ["DRAFT"], "Stock count");
    const rows = await validateCount(app, tenantId, { warehouseId: r.warehouseId, lines: body.lines ?? r.lines.map((l) => ({ itemId: l.itemId, countedQty: l.countedQty.toString(), ...(new D(l.unitCost).greaterThan(0) ? { unitCost: l.unitCost.toString() } : {}) })) });
    const updated = await app.prisma.$transaction(async (tx) => {
      await lockTenantKey(tx, `count:${tenantId}:${r.id}`);
      if (body.lines) await tx.stockCountLine.deleteMany({ where: { tenantId, countId: r.id } });
      return tx.stockCount.update({
        where: { id: r.id },
        data: {
          countDate: body.countDate ?? r.countDate,
          notes: body.notes !== undefined ? body.notes : r.notes,
          updatedBy: req.user!.id,
          ...(body.lines ? { lines: { create: rows.map((row) => ({ tenantId, ...row })) } } : {}),
        },
        include: { lines: true },
      });
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "inventory", action: "STOCK_COUNT_UPDATED", entityType: "StockCount", entityId: r.id, after: { countNumber: r.countNumber, lines: rows.length }, ...requestMeta(req) });
    return toWire(updated);
  });

  app.post<{ Params: { id: string } }>("/counts/:id/post", { preHandler: [app.requirePermission("inventory.counts.post")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const result = await app.prisma.$transaction(async (tx) => {
      const r0 = await tx.stockCount.findFirst({ where: { id: req.params.id, tenantId } });
      if (!r0) notFound("Stock count");
      requireState(r0!.status, ["DRAFT"], "Stock count");
      // four-eyes: the creator cannot post their own count
      if (r0!.createdBy === req.user!.id) throw new AppError(409, "FOUR_EYES_VIOLATION", "The creator cannot post the stock count they created");
      await lockTenantKey(tx, `count:${tenantId}:${r0!.id}`);
      const r = await tx.stockCount.findUniqueOrThrow({ where: { id: r0!.id }, include: { lines: { orderBy: { sortOrder: "asc" } } } });
      if (r.status === "POSTED") throw new AppError(409, "ALREADY_POSTED", `Stock count ${r.countNumber} is already posted`);
      const warehouse = await tx.warehouse.findFirst({ where: { id: r.warehouseId, tenantId } });
      if (!warehouse || !warehouse.isActive) throw new AppError(409, "WAREHOUSE_INACTIVE", "The warehouse of this count is not active");
      await lockStock(tx, tenantId, r.lines.map((l) => ({ itemId: l.itemId, warehouseId: r.warehouseId })));
      const items = await tx.inventoryItem.findMany({ where: { tenantId, id: { in: r.lines.map((l) => l.itemId) } }, select: { id: true, code: true } });
      const countDate = r.countDate;
      // compute every line's adjustment first (fail before any write)
      const plan: { lineId: string; itemId: string; itemCode: string; systemQty: Decimal; diffQty: Decimal; unitCost: Decimal; diffValue: Decimal; movementType: "RECEIPT" | "ISSUE" }[] = [];
      for (const l of r.lines) {
        const code = items.find((i) => i.id === l.itemId)?.code ?? l.itemId;
        const b = await getBalance(tx, tenantId, l.itemId, r.warehouseId);
        const counted = new D(l.countedQty);
        const diff = roundQty(counted.minus(b.quantity));
        let unitCost = new D(0);
        let diffValue = new D(0);
        let movementType: "RECEIPT" | "ISSUE";
        if (diff.greaterThan(0)) {
          // surplus: at the entered cost, else the current average
          movementType = "RECEIPT";
          unitCost = new D(l.unitCost).greaterThan(0) ? new D(l.unitCost) : b.avgCost;
          if (unitCost.lessThanOrEqualTo(0)) {
            throw new AppError(400, "UNIT_COST_REQUIRED", `Item ${code} is not on hand, so the surplus needs an entered unit cost (there is no average to value it at)`);
          }
          diffValue = roundMoney(diff.times(unitCost));
        } else if (diff.lessThan(0)) {
          // shortage: at the current average / FIFO layers (full remaining value when counted to zero)
          movementType = "ISSUE";
          const outQty = diff.neg();
          const cost = await issueCost(tx, tenantId, l.itemId, r.warehouseId, outQty);
          unitCost = cost.unitCost;
          diffValue = cost.cost.neg();
        } else {
          continue; // counted = system: no adjustment for this line
        }
        plan.push({ lineId: l.id, itemId: l.itemId, itemCode: code, systemQty: b.quantity, diffQty: diff, unitCost, diffValue, movementType });
      }
      for (const p of plan) {
        await moveStock(tx, {
          tenantId,
          itemId: p.itemId,
          warehouseId: r.warehouseId,
          quantity: p.diffQty,
          value: p.diffValue,
          movementType: p.movementType,
          documentType: "STOCK_COUNT",
          documentId: r.id,
          documentNumber: r.countNumber,
          lineId: p.lineId,
          movementDate: countDate,
          userId: req.user!.id,
          itemCode: p.itemCode,
        });
        await tx.stockCountLine.update({ where: { id: p.lineId }, data: { systemQty: p.systemQty, diffQty: p.diffQty, unitCost: p.unitCost.toDecimalPlaces(6, D.ROUND_HALF_UP), diffValue: p.diffValue } });
      }
      // net value difference (surplus - shortage) -> one journal entry
      const net = roundMoney(plan.reduce((s, p) => s.plus(p.diffValue), new D(0)));
      let posted: { entryId: string; entryNumber: string } | null = null;
      if (!net.isZero()) {
        const settings = await getInventorySettings(app, tenantId);
        const acct = await tx.account.findFirst({ where: { tenantId, code: settings.stockAdjust.defaultAccountCode, status: "ACTIVE", isPostable: true } });
        if (!acct || acct.type !== "EXPENSE") throw new AppError(400, "INVALID_ACCOUNT", `Stock-adjustment account ${settings.stockAdjust.defaultAccountCode} does not exist, is not postable or is not an EXPENSE account (Settings > Inventory > stockAdjust.defaultAccountCode)`);
        const rate = await rateFor(tx, tenantId, r.currency, countDate);
        posted = await postFinance(app, tx, {
          tenantId,
          userId: req.user!.id,
          sourceType: "STOCK_COUNT",
          sourceId: r.id,
          sourceNumber: r.countNumber,
          description: `Stock count ${r.countNumber} (${warehouse.code}): net ${net.greaterThan(0) ? "surplus" : "shortage"} ${net.abs().toString()}`,
          entryDate: countDate,
          currency: r.currency,
          rate,
          eventType: net.greaterThan(0) ? "INVENTORY_ADJUST" : "INVENTORY_ISSUE",
          amounts: net.greaterThan(0) ? { INVENTORY: net, EXPENSE: net } : { INVENTORY: net.abs(), expenseByCode: { [acct.code]: net.abs() } },
          ...(net.greaterThan(0) ? { roleCodes: { EXPENSE: acct.code } } : {}),
          idempotencyKey: `STOCK_COUNT:StockCount:${r.id}:POST`,
        });
      }
      const updated = await tx.stockCount.update({ where: { id: r.id }, data: { status: "POSTED", adjustmentTotal: net, postedBy: req.user!.id, postedAt: new Date(), journalEntryId: posted?.entryId ?? null, updatedBy: req.user!.id } });
      return { count: updated, posted };
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "inventory", action: "STOCK_COUNT_POSTED", entityType: "StockCount", entityId: result.count.id, after: { countNumber: result.count.countNumber, adjustmentTotal: result.count.adjustmentTotal.toString(), journal: result.posted?.entryNumber ?? null }, ...requestMeta(req) });
    return toWire({ ...result.count, journalEntryNumber: result.posted?.entryNumber ?? null });
  });

  app.post<{ Params: { id: string } }>("/counts/:id/reverse", { preHandler: [app.requirePermission("inventory.counts.reverse")] }, async (req) => {
    const body = parseBody(reverseSchema, req.body);
    const tenantId = req.user!.tenantId;
    const updated = await app.prisma.$transaction(async (tx) => {
      const r0 = await tx.stockCount.findFirst({ where: { id: req.params.id, tenantId } });
      if (!r0) notFound("Stock count");
      requireState(r0!.status, ["POSTED"], "Stock count");
      await lockTenantKey(tx, `count:${tenantId}:${r0!.id}`);
      const r = await tx.stockCount.findUniqueOrThrow({ where: { id: r0!.id }, include: { lines: { orderBy: { sortOrder: "asc" } } } });
      await lockStock(tx, tenantId, r.lines.map((l) => ({ itemId: l.itemId, warehouseId: r.warehouseId })));
      // pre-check: surplus stock must still be on hand to be taken back out
      for (const l of r.lines) {
        const diff = new D(l.diffQty);
        if (diff.lessThanOrEqualTo(0)) continue;
        const b = await getBalance(tx, tenantId, l.itemId, r.warehouseId);
        if (b.quantity.lessThan(diff)) {
          throw new AppError(409, "INSUFFICIENT_STOCK_TO_REVERSE", `Item ${l.itemId}: only ${b.quantity.toString()} on hand in this warehouse, the count added ${diff.toString()} - reverse the issues first`);
        }
      }
      for (const l of r.lines) {
        const diffQty = new D(l.diffQty);
        const diffValue = new D(l.diffValue);
        if (diffQty.isZero()) continue;
        await moveStock(tx, {
          tenantId,
          itemId: l.itemId,
          warehouseId: r.warehouseId,
          quantity: diffQty.neg(),
          value: diffValue.neg(),
          movementType: diffQty.greaterThan(0) ? "RECEIPT_REVERSAL" : "ISSUE_REVERSAL",
          documentType: "STOCK_COUNT",
          documentId: r.id,
          documentNumber: r.countNumber,
          lineId: l.id,
          movementDate: new Date(),
          userId: req.user!.id,
        });
      }
      const reversed = r.journalEntryId
        ? await reverseFinance(app, tx, { tenantId, userId: req.user!.id, originalId: r.journalEntryId, reason: `Stock count ${r.countNumber} reversed: ${body.reason}`, description: `Reversal of stock count ${r.countNumber}`, sourceTypeOverride: "STOCK_COUNT" })
        : null;
      return tx.stockCount.update({ where: { id: r.id }, data: { status: "REVERSED", reversedBy: req.user!.id, reversedAt: new Date(), reversalReason: requireReason(body.reason), reversalEntryId: reversed?.entryId ?? null, updatedBy: req.user!.id } });
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "inventory", action: "STOCK_COUNT_REVERSED", entityType: "StockCount", entityId: updated.id, after: { countNumber: updated.countNumber, reason: body.reason }, ...requestMeta(req) });
    return toWire(updated);
  });
}
