// ============================================================
// PART 07 - Inventory stock core
//
// The ONLY place stock balances and the movement ledger change.
// Valuation = moving weighted average per (item, warehouse):
//   receipt: value += line amount, qty += qty, avg = value / qty
//   issue:   cost = qty == on-hand ? full remaining value
//                 : round(qty * avg, 2)
// Balances are Decimal only (no floating point). Concurrency is
// serialised per (item, warehouse) with advisory xact locks taken in
// sorted key order (no deadlocks between documents sharing items).
// ============================================================
import type { Prisma } from "@prisma/client";
import { AppError } from "../../plugins/errors.js";
import { D, roundMoney, type Decimal } from "../commercial/money.js";
import { lockTenantKey } from "../finance/common.js";

export type Tx = Prisma.TransactionClient;

export interface StockKey {
  itemId: string;
  warehouseId: string;
}

/** Lock every (item, warehouse) pair of a document in a deterministic order. */
export async function lockStock(tx: Tx, tenantId: string, pairs: StockKey[]): Promise<void> {
  const keys = [...new Set(pairs.map((p) => `stock:${tenantId}:${p.itemId}:${p.warehouseId}`))].sort();
  for (const k of keys) await lockTenantKey(tx, k);
}

export function roundQty(v: Decimal): Decimal {
  return v.toDecimalPlaces(3, D.ROUND_HALF_UP);
}

export function avgOf(quantity: Decimal, value: Decimal): Decimal {
  if (quantity.isZero()) return new D(0);
  return value.div(quantity).toDecimalPlaces(6, D.ROUND_HALF_UP);
}

export interface Balance {
  quantity: Decimal;
  value: Decimal;
  avgCost: Decimal;
}

/** Current balance of one item in one warehouse (zeros when no row yet). */
export async function getBalance(tx: Tx | { stockBalance: Prisma.TransactionClient["stockBalance"] }, tenantId: string, itemId: string, warehouseId: string): Promise<Balance> {
  const b = await tx.stockBalance.findUnique({ where: { tenantId_itemId_warehouseId: { tenantId, itemId, warehouseId } } });
  if (!b) return { quantity: new D(0), value: new D(0), avgCost: new D(0) };
  return { quantity: new D(b.quantity), value: new D(b.value), avgCost: new D(b.avgCost) };
}

export interface MoveInput {
  tenantId: string;
  itemId: string;
  warehouseId: string;
  /** signed quantity (receipt +, issue -) */
  quantity: Decimal;
  /** signed value (receipt +, issue -) */
  value: Decimal;
  movementType: "RECEIPT" | "ISSUE" | "RECEIPT_REVERSAL" | "ISSUE_REVERSAL" | "TRANSFER_OUT" | "TRANSFER_IN" | "TRANSFER_OUT_REVERSAL" | "TRANSFER_IN_REVERSAL";
  // PART 08: SUPPLIER_BILL = PARTS bill lines capitalised into stock
  // PART 09: STOCK_TRANSFER / STOCK_COUNT = transfers and count adjustments
  documentType: "STOCK_RECEIPT" | "STOCK_ISSUE" | "SUPPLIER_BILL" | "STOCK_TRANSFER" | "STOCK_COUNT";
  documentId: string;
  documentNumber: string;
  lineId: string;
  movementDate: Date;
  userId: string | null;
  /** error message context (item code) */
  itemCode?: string;
}

// ------------------------- PART 10: valuation method -------------------------

export type ValuationMethod = "WEIGHTED_AVERAGE" | "FIFO";

/** Current valuation method of the tenant (inventory settings key
 * "valuation"; falls back to WEIGHTED_AVERAGE, the documented default). */
export async function valuationMethod(tx: Tx | { setting: { findFirst: (a: { where: { tenantId: string; module: string; key: string } } ) => Promise<{ value: unknown } | null> } }, tenantId: string): Promise<ValuationMethod> {
  const row = await tx.setting.findFirst({ where: { tenantId, module: "inventory", key: "valuation" } });
  const method = (row?.value as { method?: unknown } | null)?.method;
  return method === "FIFO" ? "FIFO" : "WEIGHTED_AVERAGE";
}

/** Cost of taking `quantity` out of one (item, warehouse): weighted
 * average or FIFO layer consumption depending on the tenant method.
 * Issuing the whole remaining quantity takes the full remaining value
 * (no rounding residue). Pure preview - nothing is written. */
export async function issueCost(
  tx: Tx | Prisma.TransactionClient,
  tenantId: string,
  itemId: string,
  warehouseId: string,
  quantity: Decimal
): Promise<{ unitCost: Decimal; cost: Decimal; onHand: Balance }> {
  const b = await getBalance(tx, tenantId, itemId, warehouseId);
  if (b.quantity.lessThan(quantity)) {
    return { unitCost: b.avgCost, cost: new D(0), onHand: b };
  }
  if (quantity.equals(b.quantity)) return { unitCost: avgOf(b.quantity, b.value), cost: roundMoney(b.value), onHand: b };
  if ((await valuationMethod(tx, tenantId)) === "FIFO") {
    const layers = await (tx as Tx).stockLayer.findMany({
      where: { tenantId, itemId, warehouseId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    let left = quantity;
    let cost = new D(0);
    for (const l of layers) {
      if (left.lessThanOrEqualTo(0)) break;
      const remainingQty = new D(l.remainingQty);
      const remainingValue = new D(l.remainingValue);
      const take = D.min(left, remainingQty);
      const value = take.equals(remainingQty) ? roundMoney(remainingValue) : roundMoney(take.times(remainingValue).div(remainingQty));
      cost = cost.plus(value);
      left = left.minus(take);
    }
    if (left.greaterThan(0)) {
      // defensive: layers drifted from the balance - fall back to the average
      cost = cost.plus(roundMoney(left.times(b.avgCost)));
    }
    return { unitCost: avgOf(quantity, cost), cost: roundMoney(cost), onHand: b };
  }
  return { unitCost: b.avgCost, cost: roundMoney(quantity.times(b.avgCost)), onHand: b };
}

/** Consume `quantity` from the FIFO layers of one (item, warehouse),
 * oldest first. Whole layers give up their exact remaining value (no
 * rounding residue). Returns the consumed value. Caller holds the lock. */
async function consumeLayersFifo(tx: Tx, tenantId: string, itemId: string, warehouseId: string, quantity: Decimal, itemCode?: string): Promise<Decimal> {
  const layers = await tx.stockLayer.findMany({ where: { tenantId, itemId, warehouseId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  let left = quantity;
  let value = new D(0);
  for (const l of layers) {
    if (left.lessThanOrEqualTo(0)) break;
    const remainingQty = new D(l.remainingQty);
    const take = D.min(left, remainingQty);
    if (take.equals(remainingQty)) {
      value = value.plus(roundMoney(new D(l.remainingValue)));
      await tx.stockLayer.delete({ where: { id: l.id } });
    } else {
      const part = roundMoney(take.times(new D(l.remainingValue)).div(remainingQty));
      value = value.plus(part);
      await tx.stockLayer.update({ where: { id: l.id }, data: { remainingQty: remainingQty.minus(take), remainingValue: roundMoney(new D(l.remainingValue).minus(part)) } });
    }
    left = left.minus(take);
  }
  if (left.greaterThan(0)) {
    throw new AppError(409, "INSUFFICIENT_STOCK", `Not enough stock of ${itemCode ?? itemId} in this warehouse: the FIFO layers cover less than the requested quantity`);
  }
  return roundMoney(value);
}

/** PART 10 - FIFO branch of moveStock. Layer rules:
 *  - every inbound move (+qty) creates a layer carrying the move's value;
 *  - an ISSUE recomputes its value by consuming the oldest layers first
 *    (the caller's estimate is replaced by the authoritative layer cost);
 *  - a document-specific outbound reversal (RECEIPT_REVERSAL of a receipt
 *    or supplier-bill PARTS line, TRANSFER_IN_REVERSAL of a transfer,
 *    count surplus reversal) consumes the layer the document created -
 *    blocked with 409 INSUFFICIENT_STOCK_TO_REVERSE when that layer was
 *    already (partially) issued, so the mirrored journal always matches
 *    the stock value change exactly. */
async function moveStockFifo(tx: Tx, m: MoveInput): Promise<Balance> {
  const current = await getBalance(tx, m.tenantId, m.itemId, m.warehouseId);
  const qty = roundQty(current.quantity.plus(m.quantity));
  const label = m.itemCode ?? m.itemId;
  let value: Decimal;
  if (m.quantity.greaterThan(0)) {
    // inbound: the caller's value is authoritative (receipt amount,
    // transferred value, issued cost on goods return, count surplus)
    value = roundMoney(current.value.plus(m.value));
    if (qty.lessThan(0) || value.lessThan(0)) {
      throw new AppError(409, "STOCK_VALUE_NEGATIVE", `The movement would drive the stock value of ${label} below zero`);
    }
    await tx.stockLayer.create({
      data: {
        tenantId: m.tenantId,
        itemId: m.itemId,
        warehouseId: m.warehouseId,
        remainingQty: m.quantity,
        remainingValue: roundMoney(m.value),
        unitCost: avgOf(m.quantity, m.value),
        layerDate: m.movementDate,
        documentType: m.documentType,
        documentId: m.documentId,
        lineId: m.lineId,
      },
    });
  } else if (m.movementType === "ISSUE" || m.movementType === "TRANSFER_OUT") {
    // generic outbound: consume the oldest layers, ignore the caller's estimate
    if (current.quantity.lessThan(m.quantity.abs())) {
      throw new AppError(409, "INSUFFICIENT_STOCK", `Not enough stock of ${label} in this warehouse: on hand ${current.quantity.toString()}, required ${m.quantity.abs().toString()}`);
    }
    let consumed: Decimal;
    if (m.quantity.abs().equals(current.quantity)) {
      // full remaining quantity: consume the layers, taking their exact values
      await consumeLayersFifo(tx, m.tenantId, m.itemId, m.warehouseId, m.quantity.abs(), m.itemCode);
      consumed = roundMoney(current.value); // by construction == layer sum
    } else {
      consumed = await consumeLayersFifo(tx, m.tenantId, m.itemId, m.warehouseId, m.quantity.abs(), m.itemCode);
    }
    value = roundMoney(current.value.minus(consumed));
    if (value.lessThan(0)) {
      throw new AppError(409, "STOCK_VALUE_NEGATIVE", `The movement would drive the stock value of ${label} below zero`);
    }
  } else {
    // document-specific outbound reversal (RECEIPT_REVERSAL of a receipt or
    // supplier-bill PARTS line, TRANSFER_IN_REVERSAL of a transfer, count
    // surplus reversal): consume the layer this document created, at its
    // stored value (the journal mirrors the original)
    const layer = await tx.stockLayer.findFirst({ where: { tenantId: m.tenantId, itemId: m.itemId, warehouseId: m.warehouseId, documentType: m.documentType, documentId: m.documentId, lineId: m.lineId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
    const need = m.quantity.abs();
    if (!layer || new D(layer.remainingQty).lessThan(need)) {
      throw new AppError(409, "INSUFFICIENT_STOCK_TO_REVERSE", `Not enough stock of ${label} to reverse at the original cost: the received layer was already issued - reverse the issues first`);
    }
    const layerQty = new D(layer.remainingQty);
    const layerValue = new D(layer.remainingValue);
    const taken = need.equals(layerQty) ? roundMoney(layerValue) : roundMoney(need.times(layerValue).div(layerQty));
    if (need.equals(layerQty)) {
      await tx.stockLayer.delete({ where: { id: layer.id } });
    } else {
      await tx.stockLayer.update({ where: { id: layer.id }, data: { remainingQty: layerQty.minus(need), remainingValue: roundMoney(layerValue.minus(taken)) } });
    }
    value = roundMoney(current.value.minus(taken));
    if (value.lessThan(0) || (qty.lessThan(0))) {
      throw new AppError(409, "STOCK_VALUE_NEGATIVE", `The movement would drive the stock value of ${label} below zero`);
    }
    return finishMove(tx, m, current, qty, value);
  }
  return finishMove(tx, m, current, qty, value);
}

/** Shared tail of both moveStock branches: update the balance row and
 * append the immutable movement ledger row. */
async function finishMove(tx: Tx, m: MoveInput, current: Balance, qty: Decimal, value: Decimal): Promise<Balance> {
  const avgCost = avgOf(qty, value);
  await tx.stockBalance.upsert({
    where: { tenantId_itemId_warehouseId: { tenantId: m.tenantId, itemId: m.itemId, warehouseId: m.warehouseId } },
    update: { quantity: qty, value, avgCost },
    create: { tenantId: m.tenantId, itemId: m.itemId, warehouseId: m.warehouseId, quantity: qty, value, avgCost },
  });
  await tx.inventoryMovement.create({
    data: {
      tenantId: m.tenantId,
      itemId: m.itemId,
      warehouseId: m.warehouseId,
      movementType: m.movementType,
      documentType: m.documentType,
      documentId: m.documentId,
      documentNumber: m.documentNumber,
      lineId: m.lineId,
      quantity: m.quantity,
      unitCost: avgOf(m.quantity.abs(), value.minus(current.value).abs()),
      value: roundMoney(value.minus(current.value)),
      balanceQty: qty,
      balanceValue: value,
      movementDate: m.movementDate,
      createdBy: m.userId,
    },
  });
  return { quantity: qty, value, avgCost };
}

/** Apply one signed movement: validate, update the balance, append the
 * ledger row. Caller must hold the (item, warehouse) lock. */
export async function moveStock(tx: Tx, m: MoveInput): Promise<Balance> {
  if ((await valuationMethod(tx, m.tenantId)) === "FIFO") return moveStockFifo(tx, m);
  const current = await getBalance(tx, m.tenantId, m.itemId, m.warehouseId);
  const qty = roundQty(current.quantity.plus(m.quantity));
  let value = roundMoney(current.value.plus(m.value));
  const label = m.itemCode ?? m.itemId;
  if (qty.lessThan(0)) {
    throw new AppError(409, "INSUFFICIENT_STOCK", `Not enough stock of ${label} in this warehouse: on hand ${current.quantity.toString()}, required ${m.quantity.abs().toString()}`);
  }
  if (value.lessThan(0)) {
    throw new AppError(409, "STOCK_VALUE_NEGATIVE", `The movement would drive the stock value of ${label} below zero (on-hand value ${current.value.toString()})`);
  }
  if (qty.isZero()) {
    if (!value.isZero()) throw new AppError(409, "STOCK_VALUE_WITHOUT_QUANTITY", `${label} would have value ${value.toString()} with zero quantity on hand`);
    value = new D(0);
  }
  return finishMove(tx, m, current, qty, value);
}
