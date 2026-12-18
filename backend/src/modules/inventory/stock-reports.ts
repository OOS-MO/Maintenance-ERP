// ============================================================
// PART 07 - Stock reports  /api/inventory/balances | movements |
// valuation | items/:id/stock
//
//  GET /balances      on-hand per item + warehouse (weighted average,
//                     value, reorder / min-stock flags)
//  GET /movements     immutable stock movement ledger (filters)
//  GET /valuation     stock value by warehouse and item category
//  GET /items/:id/stock  stock card of one item (balances + movements)
// Lists return { items, total, page, limit } with Decimal strings.
// ============================================================
import type { FastifyInstance } from "fastify";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { listQuerySchema, pageWindow } from "../../services/list-query.js";
import { D, roundMoney, type Decimal } from "../commercial/money.js";
import { ZDATE, notFound, toWire } from "../finance/common.js";

const MOVEMENT_TYPES = ["RECEIPT", "ISSUE", "RECEIPT_REVERSAL", "ISSUE_REVERSAL", "TRANSFER_OUT", "TRANSFER_IN", "TRANSFER_OUT_REVERSAL", "TRANSFER_IN_REVERSAL"] as const;

export default async function stockReportRoutes(app: FastifyInstance) {
  const view = { preHandler: [app.requirePermission("inventory.transactions.view")] };
  const valuation = { preHandler: [app.requirePermission("inventory.valuation.view")] };

  async function itemIdsForQuery(tenantId: string, q?: string, categoryId?: string): Promise<string[] | null> {
    if (!q && !categoryId) return null;
    const items = await app.prisma.inventoryItem.findMany({
      where: {
        tenantId,
        ...(categoryId ? { categoryId } : {}),
        ...(q ? { OR: [{ code: { contains: q, mode: "insensitive" } }, { nameEn: { contains: q, mode: "insensitive" } }, { nameAr: { contains: q } }] } : {}),
      },
      select: { id: true },
      take: 5000,
    });
    return items.map((i) => i.id);
  }

  // ---------------- Balances ----------------
  app.get("/balances", view, async (req) => {
    const q = listQuerySchema.extend({
      q: z.string().trim().max(120).optional(),
      itemId: z.string().optional(),
      categoryId: z.string().optional(),
      warehouseId: z.string().optional(),
      onlyWithStock: z.enum(["true", "false"]).optional(),
      lowStock: z.enum(["true", "false"]).optional(),
    }).parse(req.query);
    const tenantId = req.user!.tenantId;
    const ids = await itemIdsForQuery(tenantId, q.q, q.categoryId);
    if (ids && ids.length === 0) return { items: [], total: 0, page: q.page, limit: q.limit };
    const where: Prisma.StockBalanceWhereInput = {
      tenantId,
      ...(q.itemId ? { itemId: q.itemId } : {}),
      ...(ids ? { itemId: { in: ids } } : {}),
      ...(q.warehouseId ? { warehouseId: q.warehouseId } : {}),
      ...(q.onlyWithStock !== "false" ? { quantity: { gt: 0 } } : {}),
    };
    const all = await app.prisma.stockBalance.findMany({ where });
    const [items, warehouses] = await Promise.all([
      app.prisma.inventoryItem.findMany({ where: { tenantId, id: { in: all.map((b) => b.itemId) } }, include: { category: { select: { id: true, code: true, nameEn: true } }, uom: { select: { code: true, nameEn: true } } } }),
      app.prisma.warehouse.findMany({ where: { tenantId, id: { in: all.map((b) => b.warehouseId) } } }),
    ]);
    let rows = all.map((b) => {
      const item = items.find((i) => i.id === b.itemId);
      const wh = warehouses.find((w) => w.id === b.warehouseId);
      const quantity = new D(b.quantity);
      const reorderLevel = item ? new D(item.reorderLevel) : new D(0);
      const minStockLevel = item ? new D(item.minStockLevel) : new D(0);
      return {
        itemId: b.itemId,
        itemCode: item?.code ?? null,
        itemName: item?.nameEn ?? null,
        category: item?.category ?? null,
        uom: item?.uom ?? null,
        warehouseId: b.warehouseId,
        warehouseCode: wh?.code ?? null,
        warehouseName: wh?.nameEn ?? null,
        quantity,
        avgCost: new D(b.avgCost),
        value: new D(b.value),
        reorderLevel,
        minStockLevel,
        belowReorder: reorderLevel.greaterThan(0) && quantity.lessThanOrEqualTo(reorderLevel),
        belowMin: minStockLevel.greaterThan(0) && quantity.lessThan(minStockLevel),
        updatedAt: b.updatedAt,
      };
    });
    if (q.lowStock === "true") rows = rows.filter((r) => r.belowReorder || r.belowMin);
    rows.sort((a, b) => `${a.itemCode ?? ""}:${a.warehouseCode ?? ""}`.localeCompare(`${b.itemCode ?? ""}:${b.warehouseCode ?? ""}`));
    const total = rows.length;
    const pageRows = rows.slice((q.page - 1) * q.limit, q.page * q.limit);
    return { items: toWire(pageRows), total, page: q.page, limit: q.limit };
  });

  // ---------------- Movements ----------------
  app.get("/movements", view, async (req) => {
    const q = listQuerySchema.extend({
      itemId: z.string().optional(),
      warehouseId: z.string().optional(),
      movementType: z.string().optional(),
      documentNumber: z.string().trim().max(60).optional(),
      documentType: z.enum(["STOCK_RECEIPT", "STOCK_ISSUE", "SUPPLIER_BILL", "STOCK_TRANSFER", "STOCK_COUNT"]).optional(),
      from: ZDATE.optional(),
      to: ZDATE.optional(),
    }).parse(req.query);
    const types = q.movementType ? (q.movementType.split(",").filter((t) => (MOVEMENT_TYPES as readonly string[]).includes(t)) as unknown as never[]) : undefined;
    const where: Prisma.InventoryMovementWhereInput = {
      tenantId: req.user!.tenantId,
      ...(q.itemId ? { itemId: q.itemId } : {}),
      ...(q.warehouseId ? { warehouseId: q.warehouseId } : {}),
      ...(types ? { movementType: { in: types } } : {}),
      ...(q.documentType ? { documentType: q.documentType } : {}),
      ...(q.documentNumber ? { documentNumber: { contains: q.documentNumber, mode: "insensitive" } } : {}),
      ...(q.from || q.to ? { movementDate: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) } } : {}),
    };
    const [total, rows] = await Promise.all([
      app.prisma.inventoryMovement.count({ where }),
      app.prisma.inventoryMovement.findMany({ where, orderBy: [{ movementDate: q.sortDir }, { createdAt: q.sortDir }], ...pageWindow(q) }),
    ]);
    const items = await app.prisma.inventoryItem.findMany({ where: { tenantId: req.user!.tenantId, id: { in: rows.map((r) => r.itemId) } }, select: { id: true, code: true, nameEn: true } });
    return { items: toWire(rows.map((r) => ({ ...r, item: items.find((i) => i.id === r.itemId) ?? null }))), total, page: q.page, limit: q.limit };
  });

  // ---------------- Valuation ----------------
  app.get("/valuation", valuation, async (req) => {
    const q = listQuerySchema.pick({}).extend({ warehouseId: z.string().optional(), categoryId: z.string().optional() }).parse(req.query);
    const tenantId = req.user!.tenantId;
    const balances = await app.prisma.stockBalance.findMany({
      where: { tenantId, quantity: { gt: 0 }, ...(q.warehouseId ? { warehouseId: q.warehouseId } : {}) },
    });
    const [items, warehouses] = await Promise.all([
      app.prisma.inventoryItem.findMany({ where: { tenantId, id: { in: balances.map((b) => b.itemId) } }, include: { category: { select: { id: true, code: true, nameEn: true } } } }),
      app.prisma.warehouse.findMany({ where: { tenantId }, orderBy: [{ isMain: "desc" }, { code: "asc" }] }),
    ]);
    const byWarehouse = new Map<string, { warehouseId: string; code: string; name: string; itemCount: number; value: Decimal }>();
    const byCategory = new Map<string, { categoryId: string; code: string; name: string; itemCount: number; value: Decimal }>();
    const byItem = new Map<string, { itemId: string; code: string; name: string; quantity: Decimal; value: Decimal }>();
    let totalValue = new D(0);
    for (const b of balances) {
      const item = items.find((i) => i.id === b.itemId);
      if (q.categoryId && item?.categoryId !== q.categoryId) continue;
      const value = new D(b.value);
      totalValue = totalValue.plus(value);
      const wh = warehouses.find((w) => w.id === b.warehouseId);
      const w = byWarehouse.get(b.warehouseId) ?? { warehouseId: b.warehouseId, code: wh?.code ?? b.warehouseId, name: wh?.nameEn ?? "", itemCount: 0, value: new D(0) };
      w.itemCount += 1;
      w.value = w.value.plus(value);
      byWarehouse.set(b.warehouseId, w);
      const catKey = item?.categoryId ?? "NONE";
      const c = byCategory.get(catKey) ?? { categoryId: item?.categoryId ?? "", code: item?.category.code ?? "UNCATEGORISED", name: item?.category.nameEn ?? "Uncategorised", itemCount: 0, value: new D(0) };
      c.itemCount += 1;
      c.value = c.value.plus(value);
      byCategory.set(catKey, c);
      const it = byItem.get(b.itemId) ?? { itemId: b.itemId, code: item?.code ?? b.itemId, name: item?.nameEn ?? "", quantity: new D(0), value: new D(0) };
      it.quantity = it.quantity.plus(new D(b.quantity));
      it.value = it.value.plus(value);
      byItem.set(b.itemId, it);
    }
    for (const w of warehouses) if (!byWarehouse.has(w.id)) byWarehouse.set(w.id, { warehouseId: w.id, code: w.code, name: w.nameEn, itemCount: 0, value: new D(0) });
    const itemsOut = [...byItem.values()].map((i) => ({ ...i, avgCost: i.quantity.isZero() ? new D(0) : i.value.div(i.quantity).toDecimalPlaces(6, D.ROUND_HALF_UP) }));
    return toWire({
      totalValue: roundMoney(totalValue),
      itemCount: byItem.size,
      byWarehouse: [...byWarehouse.values()].map((w) => ({ ...w, value: roundMoney(w.value) })),
      byCategory: [...byCategory.values()].map((c) => ({ ...c, value: roundMoney(c.value) })).sort((a, b) => b.value.comparedTo(a.value)),
      items: itemsOut.sort((a, b) => b.value.comparedTo(a.value)),
    });
  });

  // ---------------- Item stock card ----------------
  app.get<{ Params: { id: string } }>("/items/:id/stock", view, async (req) => {
    const tenantId = req.user!.tenantId;
    const item = await app.prisma.inventoryItem.findFirst({ where: { id: req.params.id, tenantId }, include: { category: true, uom: true } });
    if (!item) notFound("Item");
    const balances = await app.prisma.stockBalance.findMany({ where: { tenantId, itemId: item!.id } });
    const warehouses = await app.prisma.warehouse.findMany({ where: { tenantId, id: { in: balances.map((b) => b.warehouseId) } } });
    const movements = await app.prisma.inventoryMovement.findMany({ where: { tenantId, itemId: item!.id }, orderBy: [{ movementDate: "desc" }, { createdAt: "desc" }], take: 100 });
    let qty = new D(0);
    let value = new D(0);
    for (const b of balances) {
      qty = qty.plus(new D(b.quantity));
      value = value.plus(new D(b.value));
    }
    return toWire({
      item,
      totalQuantity: qty,
      totalValue: roundMoney(value),
      avgCost: qty.isZero() ? new D(0) : value.div(qty).toDecimalPlaces(6, D.ROUND_HALF_UP),
      balances: balances.map((b) => {
        const w = warehouses.find((x) => x.id === b.warehouseId);
        return { warehouseId: b.warehouseId, warehouseCode: w?.code ?? null, warehouseName: w?.nameEn ?? null, quantity: b.quantity, avgCost: b.avgCost, value: b.value, updatedAt: b.updatedAt };
      }),
      movements,
    });
  });
}
