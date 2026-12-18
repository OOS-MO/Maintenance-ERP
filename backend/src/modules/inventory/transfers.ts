// ============================================================
// PART 09 - Stock transfers  /api/inventory/transfers
//
//  GET    list, GET :id
//  POST   create DRAFT (from -> to warehouse, both ACTIVE, distinct)
//  PATCH  :id        edit DRAFT (date / notes / lines)
//  POST   :id/post   four-eyes (poster != creator): stock leaves the
//                    source warehouse at the current moving weighted
//                    average and arrives at the destination at the
//                    same value (TRANSFER_OUT / TRANSFER_IN
//                    movements). NO journal entries: the company
//                    still owns the stock, only its location changes.
//  POST   :id/reverse while the transferred stock is still on hand
//                    at the destination (reason required)
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { listQuerySchema, buildOrderBy, pageWindow, parseBody } from "../../services/list-query.js";
import { allocateDocumentNumber } from "../../services/numbering.js";
import { D, type Decimal } from "../commercial/money.js";
import { ZDATE, lockTenantKey, notFound, requireReason, requireState, toWire } from "../finance/common.js";
import { getBalance, issueCost, lockStock, moveStock, roundQty } from "./stock.js";
import { ZQTY, positiveQty } from "./receipts.js";

const lineSchema = z.object({ itemId: z.string().min(1), quantity: ZQTY });
const createSchema = z.object({
  fromWarehouseId: z.string().min(1),
  toWarehouseId: z.string().min(1),
  transferDate: ZDATE,
  notes: z.string().trim().max(2000).optional(),
  lines: z.array(lineSchema).min(1).max(200),
});
const patchSchema = z.object({
  transferDate: ZDATE.optional(),
  notes: z.string().trim().max(2000).optional(),
  lines: z.array(lineSchema).min(1).max(200).optional(),
});
const reverseSchema = z.object({ reason: z.string().trim().min(3).max(500) });

type LineInput = z.infer<typeof lineSchema>;

async function validateWarehouse(app: FastifyInstance, tenantId: string, id: string, role: "source" | "destination") {
  const w = await app.prisma.warehouse.findFirst({ where: { id, tenantId } });
  if (!w) throw new AppError(400, "INVALID_REFERENCE", `The ${role} warehouse does not exist in this tenant`);
  if (!w!.isActive) throw new AppError(409, "WAREHOUSE_INACTIVE", `Warehouse ${w!.code} is not active`);
  return w!;
}

/** Validate both warehouses and every line; returns normalized rows. */
async function validateTransfer(app: FastifyInstance, tenantId: string, data: { fromWarehouseId: string; toWarehouseId: string; lines: LineInput[] }) {
  const from = await validateWarehouse(app, tenantId, data.fromWarehouseId, "source");
  const to = await validateWarehouse(app, tenantId, data.toWarehouseId, "destination");
  if (from.id === to.id) throw new AppError(400, "SAME_WAREHOUSE", "The source and destination warehouses of a transfer must differ");
  const rows: { itemId: string; quantity: Decimal; sortOrder: number }[] = [];
  let sortOrder = 1;
  for (const l of data.lines) {
    const qty = roundQty(new D(l.quantity));
    positiveQty(qty);
    const item = await app.prisma.inventoryItem.findFirst({ where: { id: l.itemId, tenantId } });
    if (!item) throw new AppError(400, "INVALID_REFERENCE", "Item does not exist in this tenant");
    if (item!.status !== "ACTIVE") throw new AppError(409, "ITEM_INACTIVE", `Item ${item!.code} is not active`);
    rows.push({ itemId: item!.id, quantity: qty, sortOrder: sortOrder++ });
  }
  return rows;
}

export default async function stockTransferRoutes(app: FastifyInstance) {
  const view = { preHandler: [app.requirePermission("inventory.transactions.view")] };

  const load = async (tenantId: string, id: string) => {
    const r = await app.prisma.stockTransfer.findFirst({ where: { id, tenantId }, include: { lines: { orderBy: { sortOrder: "asc" } } } });
    if (!r) notFound("Stock transfer");
    return r!;
  };

  app.get("/transfers", view, async (req) => {
    const q = listQuerySchema.extend({
      status: z.string().optional(),
      fromWarehouseId: z.string().optional(),
      toWarehouseId: z.string().optional(),
      from: ZDATE.optional(),
      to: ZDATE.optional(),
    }).parse(req.query);
    const where = {
      tenantId: req.user!.tenantId,
      ...(q.status ? { status: { in: q.status.split(",") as unknown as never[] } } : {}),
      ...(q.fromWarehouseId ? { fromWarehouseId: q.fromWarehouseId } : {}),
      ...(q.toWarehouseId ? { toWarehouseId: q.toWarehouseId } : {}),
      ...(q.from || q.to ? { transferDate: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) } } : {}),
    };
    const [total, items] = await Promise.all([
      app.prisma.stockTransfer.count({ where }),
      app.prisma.stockTransfer.findMany({ where, orderBy: buildOrderBy(q, { transferDate: "transferDate", transferNumber: "transferNumber", createdAt: "createdAt" }), ...pageWindow(q), include: { lines: true } }),
    ]);
    return { total, page: q.page, limit: q.limit, items: toWire(items) };
  });

  app.get<{ Params: { id: string } }>("/transfers/:id", view, async (req) => {
    const r = await load(req.user!.tenantId, req.params.id);
    const [from, to, items] = await Promise.all([
      app.prisma.warehouse.findFirst({ where: { id: r.fromWarehouseId, tenantId: req.user!.tenantId } }),
      app.prisma.warehouse.findFirst({ where: { id: r.toWarehouseId, tenantId: req.user!.tenantId } }),
      app.prisma.inventoryItem.findMany({ where: { tenantId: req.user!.tenantId, id: { in: r.lines.map((l) => l.itemId) } }, include: { uom: { select: { code: true, nameEn: true } } } }),
    ]);
    return toWire({ ...r, fromWarehouse: from, toWarehouse: to, lines: r.lines.map((l) => ({ ...l, item: items.find((i) => i.id === l.itemId) ?? null })) });
  });

  app.post("/transfers", { preHandler: [app.requirePermission("inventory.transfers.create")] }, async (req, reply) => {
    const body = parseBody(createSchema, req.body);
    const tenantId = req.user!.tenantId;
    const rows = await validateTransfer(app, tenantId, body);
    const created = await app.prisma.$transaction(async (tx) => {
      const transferNumber = await allocateDocumentNumber(app, tenantId, "STOCK_TRANSFER", body.transferDate, tx);
      return tx.stockTransfer.create({
        data: {
          tenantId,
          transferNumber,
          status: "DRAFT",
          fromWarehouseId: body.fromWarehouseId,
          toWarehouseId: body.toWarehouseId,
          transferDate: body.transferDate,
          notes: body.notes ?? null,
          createdBy: req.user!.id,
          updatedBy: req.user!.id,
          lines: { create: rows.map((r) => ({ tenantId, ...r })) },
        },
        include: { lines: true },
      });
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "inventory", action: "STOCK_TRANSFER_CREATED", entityType: "StockTransfer", entityId: created.id, after: { transferNumber: created.transferNumber, lines: rows.length, fromWarehouseId: body.fromWarehouseId, toWarehouseId: body.toWarehouseId }, ...requestMeta(req) });
    reply.status(201);
    return toWire(created);
  });

  app.patch<{ Params: { id: string } }>("/transfers/:id", { preHandler: [app.requirePermission("inventory.transfers.create")] }, async (req) => {
    const body = parseBody(patchSchema, req.body);
    const tenantId = req.user!.tenantId;
    const r = await load(tenantId, req.params.id);
    requireState(r.status, ["DRAFT"], "Stock transfer");
    const rows = await validateTransfer(app, tenantId, { fromWarehouseId: r.fromWarehouseId, toWarehouseId: r.toWarehouseId, lines: body.lines ?? r.lines.map((l) => ({ itemId: l.itemId, quantity: l.quantity.toString() })) });
    const updated = await app.prisma.$transaction(async (tx) => {
      await lockTenantKey(tx, `transfer:${tenantId}:${r.id}`);
      if (body.lines) await tx.stockTransferLine.deleteMany({ where: { tenantId, transferId: r.id } });
      return tx.stockTransfer.update({
        where: { id: r.id },
        data: {
          transferDate: body.transferDate ?? r.transferDate,
          notes: body.notes !== undefined ? body.notes : r.notes,
          updatedBy: req.user!.id,
          ...(body.lines ? { lines: { create: rows.map((row) => ({ tenantId, ...row })) } } : {}),
        },
        include: { lines: true },
      });
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "inventory", action: "STOCK_TRANSFER_UPDATED", entityType: "StockTransfer", entityId: r.id, after: { transferNumber: r.transferNumber, lines: rows.length }, ...requestMeta(req) });
    return toWire(updated);
  });

  app.post<{ Params: { id: string } }>("/transfers/:id/post", { preHandler: [app.requirePermission("inventory.transfers.post")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const result = await app.prisma.$transaction(async (tx) => {
      const r0 = await tx.stockTransfer.findFirst({ where: { id: req.params.id, tenantId } });
      if (!r0) notFound("Stock transfer");
      requireState(r0!.status, ["DRAFT"], "Stock transfer");
      // four-eyes: the creator cannot post their own transfer
      if (r0!.createdBy === req.user!.id) throw new AppError(409, "FOUR_EYES_VIOLATION", "The creator cannot post the stock transfer they created");
      await lockTenantKey(tx, `transfer:${tenantId}:${r0!.id}`);
      const r = await tx.stockTransfer.findUniqueOrThrow({ where: { id: r0!.id }, include: { lines: { orderBy: { sortOrder: "asc" } } } });
      if (r.status === "POSTED") throw new AppError(409, "ALREADY_POSTED", `Stock transfer ${r.transferNumber} is already posted`);
      const [from, to] = await Promise.all([
        tx.warehouse.findFirst({ where: { id: r.fromWarehouseId, tenantId } }),
        tx.warehouse.findFirst({ where: { id: r.toWarehouseId, tenantId } }),
      ]);
      if (!from || !from.isActive) throw new AppError(409, "WAREHOUSE_INACTIVE", "The source warehouse of this transfer is not active");
      if (!to || !to.isActive) throw new AppError(409, "WAREHOUSE_INACTIVE", "The destination warehouse of this transfer is not active");
      // lock every (item, source) and (item, destination) pair
      await lockStock(tx, tenantId, r.lines.flatMap((l) => [{ itemId: l.itemId, warehouseId: r.fromWarehouseId }, { itemId: l.itemId, warehouseId: r.toWarehouseId }]));
      const items = await tx.inventoryItem.findMany({ where: { tenantId, id: { in: r.lines.map((l) => l.itemId) } }, select: { id: true, code: true } });
      // validate + cost first (fail before any write)
      const costs: { lineId: string; quantity: Decimal; unitCost: Decimal; cost: Decimal; itemId: string; itemCode: string }[] = [];
      for (const l of r.lines) {
        const code = items.find((i) => i.id === l.itemId)?.code ?? l.itemId;
        const b = await getBalance(tx, tenantId, l.itemId, r.fromWarehouseId);
        if (b.quantity.lessThan(new D(l.quantity))) {
          throw new AppError(409, "INSUFFICIENT_STOCK", `Not enough stock of ${code} in warehouse ${from.code}: on hand ${b.quantity.toString()}, required ${new D(l.quantity).toString()}`);
        }
        // method-aware cost (weighted average or FIFO layer consumption)
        const { unitCost, cost } = await issueCost(tx, tenantId, l.itemId, r.fromWarehouseId, new D(l.quantity));
        costs.push({ lineId: l.id, quantity: new D(l.quantity), unitCost, cost, itemId: l.itemId, itemCode: code });
      }
      const transferDate = r.transferDate;
      for (const c of costs) {
        // out of the source at the current weighted average
        await moveStock(tx, {
          tenantId,
          itemId: c.itemId,
          warehouseId: r.fromWarehouseId,
          quantity: c.quantity.neg(),
          value: c.cost.neg(),
          movementType: "TRANSFER_OUT",
          documentType: "STOCK_TRANSFER",
          documentId: r.id,
          documentNumber: r.transferNumber,
          lineId: c.lineId,
          movementDate: transferDate,
          userId: req.user!.id,
          itemCode: c.itemCode,
        });
        // into the destination at the same value (weighted average recalculates)
        await moveStock(tx, {
          tenantId,
          itemId: c.itemId,
          warehouseId: r.toWarehouseId,
          quantity: c.quantity,
          value: c.cost,
          movementType: "TRANSFER_IN",
          documentType: "STOCK_TRANSFER",
          documentId: r.id,
          documentNumber: r.transferNumber,
          lineId: c.lineId,
          movementDate: transferDate,
          userId: req.user!.id,
          itemCode: c.itemCode,
        });
        await tx.stockTransferLine.update({ where: { id: c.lineId }, data: { unitCost: c.unitCost, costAmount: c.cost } });
      }
      return tx.stockTransfer.update({ where: { id: r.id }, data: { status: "POSTED", postedBy: req.user!.id, postedAt: new Date(), updatedBy: req.user!.id }, include: { lines: true } });
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "inventory", action: "STOCK_TRANSFER_POSTED", entityType: "StockTransfer", entityId: result.id, after: { transferNumber: result.transferNumber, lines: result.lines.length }, ...requestMeta(req) });
    return toWire(result);
  });

  app.post<{ Params: { id: string } }>("/transfers/:id/reverse", { preHandler: [app.requirePermission("inventory.transfers.reverse")] }, async (req) => {
    const body = parseBody(reverseSchema, req.body);
    const tenantId = req.user!.tenantId;
    const updated = await app.prisma.$transaction(async (tx) => {
      const r0 = await tx.stockTransfer.findFirst({ where: { id: req.params.id, tenantId } });
      if (!r0) notFound("Stock transfer");
      requireState(r0!.status, ["POSTED"], "Stock transfer");
      await lockTenantKey(tx, `transfer:${tenantId}:${r0!.id}`);
      const r = await tx.stockTransfer.findUniqueOrThrow({ where: { id: r0!.id }, include: { lines: { orderBy: { sortOrder: "asc" } } } });
      await lockStock(tx, tenantId, r.lines.flatMap((l) => [{ itemId: l.itemId, warehouseId: r.fromWarehouseId }, { itemId: l.itemId, warehouseId: r.toWarehouseId }]));
      // pre-check: the transferred stock must still be on hand at the destination
      for (const l of r.lines) {
        const b = await getBalance(tx, tenantId, l.itemId, r.toWarehouseId);
        if (b.quantity.lessThan(new D(l.quantity))) {
          throw new AppError(409, "INSUFFICIENT_STOCK_TO_REVERSE", `Item ${l.itemId}: only ${b.quantity.toString()} on hand at the destination warehouse, the transfer moved ${new D(l.quantity).toString()} there - reverse the issues first`);
        }
      }
      for (const l of r.lines) {
        // back out of the destination
        await moveStock(tx, {
          tenantId,
          itemId: l.itemId,
          warehouseId: r.toWarehouseId,
          quantity: new D(l.quantity).neg(),
          value: new D(l.costAmount).neg(),
          movementType: "TRANSFER_IN_REVERSAL",
          documentType: "STOCK_TRANSFER",
          documentId: r.id,
          documentNumber: r.transferNumber,
          lineId: l.id,
          movementDate: new Date(),
          userId: req.user!.id,
        });
        // back into the source at the transferred value
        await moveStock(tx, {
          tenantId,
          itemId: l.itemId,
          warehouseId: r.fromWarehouseId,
          quantity: new D(l.quantity),
          value: new D(l.costAmount),
          movementType: "TRANSFER_OUT_REVERSAL",
          documentType: "STOCK_TRANSFER",
          documentId: r.id,
          documentNumber: r.transferNumber,
          lineId: l.id,
          movementDate: new Date(),
          userId: req.user!.id,
        });
      }
      return tx.stockTransfer.update({ where: { id: r.id }, data: { status: "REVERSED", reversedBy: req.user!.id, reversedAt: new Date(), reversalReason: requireReason(body.reason), updatedBy: req.user!.id } });
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "inventory", action: "STOCK_TRANSFER_REVERSED", entityType: "StockTransfer", entityId: updated.id, after: { transferNumber: updated.transferNumber, reason: body.reason }, ...requestMeta(req) });
    return toWire(updated);
  });
}
