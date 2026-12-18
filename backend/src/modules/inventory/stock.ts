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

/** Apply one signed movement: validate, update the balance, append the
 * ledger row. Caller must hold the (item, warehouse) lock. */
export async function moveStock(tx: Tx, m: MoveInput): Promise<Balance> {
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
      unitCost: avgOf(m.quantity.abs(), m.value.abs()),
      value: m.value,
      balanceQty: qty,
      balanceValue: value,
      movementDate: m.movementDate,
      createdBy: m.userId,
    },
  });
  return { quantity: qty, value, avgCost };
}
