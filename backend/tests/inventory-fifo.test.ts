// ============================================================
// PART 10 - FIFO valuation: layers consumed oldest-first, the classic
// FIFO example, the no-residue full-quantity rule, issue reversal
// returning stock as a new layer at the issued cost, transfer and
// count costing under FIFO, the strict own-layer reversal rule, the
// method-switch lock while stock exists, and the standing invariant:
// 1400 ledger = stock valuation after every step.
// ============================================================
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { Prisma } from "@prisma/client";
import { makeApp, auth } from "./helpers.js";
import { entryLines, accountNet, d2 } from "./finance-helpers.js";
import { createInventoryWorld, issueBody, type InventoryWorld } from "./inventory-helpers.js";

let app: FastifyInstance;
let iw: InventoryWorld;
const j = (r: { json: () => unknown }): any => r.json();

async function receipt(warehouseId: string, itemId: string, quantity: string, unitCost: string, date: string) {
  const r = j(await app.inject({ method: "POST", url: "/api/inventory/receipts", headers: auth(iw.invToken), payload: { warehouseId, receiptDate: date, lines: [{ itemId, quantity, unitCost }] } }));
  const p = await app.inject({ method: "POST", url: `/api/inventory/receipts/${r.id}/post`, headers: auth(iw.invToken), payload: {} });
  expect(p.statusCode).toBe(200);
  return r;
}

async function postIssue(warehouseId: string, lines: { itemId: string; quantity: string }[]) {
  const issue = j(await app.inject({ method: "POST", url: "/api/inventory/issues", headers: auth(iw.invToken), payload: issueBody(iw, lines, { warehouseId, issueDate: "2026-12-16" }) }));
  const p = await app.inject({ method: "POST", url: `/api/inventory/issues/${issue.id}/post`, headers: auth(iw.invToken), payload: {} });
  expect(p.statusCode).toBe(200);
  return { issue, posted: j(p) };
}

const balanceOf = (itemId: string, warehouseId: string) =>
  app.prisma.stockBalance.findUnique({ where: { tenantId_itemId_warehouseId: { tenantId: iw.tenantId, itemId, warehouseId } } });
const layersOf = (itemId: string, warehouseId: string) =>
  app.prisma.stockLayer.findMany({ where: { tenantId: iw.tenantId, itemId, warehouseId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });

async function expectValuationEqualsLedger() {
  const net = new Prisma.Decimal(await accountNet(app, iw.tenantId, "1400"));
  let total = new Prisma.Decimal(0);
  const balances = await app.prisma.stockBalance.findMany({ where: { tenantId: iw.tenantId } });
  for (const b of balances) total = total.add(b.value);
  expect(total.toFixed(2)).toBe(net.toFixed(2));
  // FIFO layer invariant: every balance value equals the sum of its layers
  const layers = await app.prisma.stockLayer.findMany({ where: { tenantId: iw.tenantId } });
  const byKey = new Map<string, Prisma.Decimal>();
  for (const l of layers) {
    const key = `${l.itemId}:${l.warehouseId}`;
    byKey.set(key, (byKey.get(key) ?? new Prisma.Decimal(0)).add(l.remainingValue));
  }
  for (const b of balances) {
    const layerSum = byKey.get(`${b.itemId}:${b.warehouseId}`) ?? new Prisma.Decimal(0);
    expect(layerSum.toFixed(2)).toBe(new Prisma.Decimal(b.value).toFixed(2));
  }
}

beforeAll(async () => {
  app = await makeApp();
  iw = await createInventoryWorld(app);
  // no stock yet: switching the method to FIFO is allowed
  const put = await app.inject({
    method: "PUT",
    url: "/api/settings/inventory",
    headers: auth(iw.invToken),
    payload: {
      receipts: { requireApproval: false, approvalThreshold: "10000.00" },
      issues: { requireApproval: false, approvalThreshold: "0" },
      valuation: { method: "FIFO" },
      openingCreditAccount: "3100",
      stockAdjust: { defaultAccountCode: "5390" },
    },
  });
  expect(put.statusCode).toBe(200);
});
afterAll(async () => { await app.close(); });

describe("FIFO costing", () => {
  it("issues consume the oldest layers first (classic FIFO example)", async () => {
    await receipt(iw.warehouseId, iw.itemA.id, "10", "100", "2026-12-01"); // layer 10 / 1000.00
    await receipt(iw.warehouseId, iw.itemA.id, "10", "120", "2026-12-02"); // layer 10 / 1200.00

    // issue 5 -> entirely from the first layer: 5 x 100 = 500.00
    const first = await postIssue(iw.warehouseId, [{ itemId: iw.itemA.id, quantity: "5" }]);
    expect(d2(first.posted.costTotal)).toBe("500.00");
    expect(await entryLines(app, first.posted.journalEntryId)).toEqual([
      ["5100", "500.00", "0.00"],
      ["1400", "0.00", "500.00"],
    ]);
    let b = await balanceOf(iw.itemA.id, iw.warehouseId);
    expect(b!.quantity.toFixed(3)).toBe("15.000");
    expect(b!.value.toFixed(2)).toBe("1700.00"); // 500 + 1200
    let layers = await layersOf(iw.itemA.id, iw.warehouseId);
    expect(layers).toHaveLength(2);
    expect(layers[0].remainingQty.toFixed(3)).toBe("5.000");
    expect(layers[0].remainingValue.toFixed(2)).toBe("500.00");
    expect(layers[1].remainingValue.toFixed(2)).toBe("1200.00");

    // issue 10 -> 5 from the first layer (500) + 5 from the second (600) = 1100.00
    const second = await postIssue(iw.warehouseId, [{ itemId: iw.itemA.id, quantity: "10" }]);
    expect(d2(second.posted.costTotal)).toBe("1100.00");
    expect(await entryLines(app, second.posted.journalEntryId)).toEqual([
      ["5100", "1100.00", "0.00"],
      ["1400", "0.00", "1100.00"],
    ]);
    b = await balanceOf(iw.itemA.id, iw.warehouseId);
    expect(b!.quantity.toFixed(3)).toBe("5.000");
    expect(b!.value.toFixed(2)).toBe("600.00"); // 5 x 120
    layers = await layersOf(iw.itemA.id, iw.warehouseId);
    expect(layers).toHaveLength(1);
    expect(layers[0].remainingQty.toFixed(3)).toBe("5.000");
    expect(layers[0].remainingValue.toFixed(2)).toBe("600.00");
    expect(layers[0].unitCost.toFixed(6)).toBe("120.000000");
    await expectValuationEqualsLedger();
  });

  it("full-quantity issues take the full remaining value (no residue)", async () => {
    await receipt(iw.warehouseId, iw.itemB.id, "3", "33.3333", "2026-12-01"); // layer 3 / 100.00
    const partial = await postIssue(iw.warehouseId, [{ itemId: iw.itemB.id, quantity: "1" }]);
    expect(d2(partial.posted.costTotal)).toBe("33.33"); // round(1 x 100/3)
    let b = await balanceOf(iw.itemB.id, iw.warehouseId);
    expect(b!.quantity.toFixed(3)).toBe("2.000");
    expect(b!.value.toFixed(2)).toBe("66.67");

    const full = await postIssue(iw.warehouseId, [{ itemId: iw.itemB.id, quantity: "2" }]);
    expect(d2(full.posted.costTotal)).toBe("66.67"); // the exact remaining value
    b = await balanceOf(iw.itemB.id, iw.warehouseId);
    expect(b!.quantity.toFixed(3)).toBe("0.000");
    expect(b!.value.toFixed(2)).toBe("0.00");
    // the two issues together cost exactly what was received: no residue
    expect(new Prisma.Decimal(partial.posted.costTotal).plus(full.posted.costTotal).toFixed(2)).toBe("100.00");
    expect(await layersOf(iw.itemB.id, iw.warehouseId)).toHaveLength(0);
    await expectValuationEqualsLedger();
  });

  it("an issue reversal returns the stock as a NEW layer at the issued cost", async () => {
    // itemA: 5 @ 600 (single layer 5/600 at 120)
    const before = await balanceOf(iw.itemA.id, iw.warehouseId);
    const { issue, posted } = await postIssue(iw.warehouseId, [{ itemId: iw.itemA.id, quantity: "2" }]);
    expect(d2(posted.costTotal)).toBe("240.00"); // 2 x 120
    const rev = await app.inject({ method: "POST", url: `/api/inventory/issues/${issue.id}/reverse`, headers: auth(iw.invToken), payload: { reason: "Goods returned to the store" } });
    expect(rev.statusCode).toBe(200);
    const after = await balanceOf(iw.itemA.id, iw.warehouseId);
    expect(after!.quantity.toFixed(3)).toBe(before!.quantity.toFixed(3));
    expect(after!.value.toFixed(2)).toBe(before!.value.toFixed(2));
    const layers = await layersOf(iw.itemA.id, iw.warehouseId);
    expect(layers).toHaveLength(2);
    const returned = layers.find((l) => l.documentId === issue.id)!;
    expect(returned.remainingQty.toFixed(3)).toBe("2.000");
    expect(returned.remainingValue.toFixed(2)).toBe("240.00");
    // the returned layer is NEWEST: the next issue still costs from the older layer
    const next = await postIssue(iw.warehouseId, [{ itemId: iw.itemA.id, quantity: "1" }]);
    expect(d2(next.posted.costTotal)).toBe("120.00");
    await expectValuationEqualsLedger();
  });

  it("reversing a receipt requires its own layer to still exist (strict FIFO)", async () => {
    // fresh item with a clean layer history
    const cat = await app.prisma.itemCategory.findFirstOrThrow({ where: { tenantId: iw.tenantId, code: "SPARE" } });
    const uom = await app.prisma.unitOfMeasure.findFirstOrThrow({ where: { tenantId: iw.tenantId, code: "PCS" } });
    const itemC = await app.prisma.inventoryItem.create({ data: { tenantId: iw.tenantId, code: "ITM-F", nameEn: "FIFO fixture item", categoryId: cat.id, uomId: uom.id, itemType: "SPARE_PART" } });
    const r1 = await receipt(iw.warehouseId, itemC.id, "1", "10", "2026-12-01"); // layer 1 / 10.00
    // consume it entirely
    await postIssue(iw.warehouseId, [{ itemId: itemC.id, quantity: "1" }]);
    // new stock from a different receipt keeps the balance positive
    const r2 = await receipt(iw.warehouseId, itemC.id, "1", "20", "2026-12-02");
    // reversing r1 would now be value-wrong: its layer is gone
    const rev = await app.inject({ method: "POST", url: `/api/inventory/receipts/${r1.id}/reverse`, headers: auth(iw.invToken), payload: { reason: "try" } });
    expect(rev.statusCode).toBe(409);
    expect(j(rev).error.code).toBe("INSUFFICIENT_STOCK_TO_REVERSE");
    // reversing r2 (layer intact) works
    const rev2 = await app.inject({ method: "POST", url: `/api/inventory/receipts/${r2.id}/reverse`, headers: auth(iw.invToken), payload: { reason: "Wrong delivery" } });
    expect(rev2.statusCode).toBe(200);
    const b = await balanceOf(itemC.id, iw.warehouseId);
    expect(b!.quantity.toFixed(3)).toBe("0.000");
    expect(b!.value.toFixed(2)).toBe("0.00");
    await expectValuationEqualsLedger();
  });

  it("transfers consume source layers and create destination layers at the transferred cost", async () => {
    // itemB: empty. Receive 2 @ 100 in MAIN, transfer 1 to SECOND.
    await receipt(iw.warehouseId, iw.itemB.id, "2", "100", "2026-12-01");
    const t = j(await app.inject({ method: "POST", url: "/api/inventory/transfers", headers: auth(iw.invToken), payload: { fromWarehouseId: iw.warehouseId, toWarehouseId: iw.warehouse2Id, transferDate: "2026-12-15", lines: [{ itemId: iw.itemB.id, quantity: "1" }] } }));
    const p = await app.inject({ method: "POST", url: `/api/inventory/transfers/${t.id}/post`, headers: auth(iw.invToken2), payload: {} });
    expect(p.statusCode).toBe(200);
    const line = await app.prisma.stockTransferLine.findFirstOrThrow({ where: { transferId: t.id } });
    expect(line.unitCost.toFixed(6)).toBe("100.000000");
    expect(line.costAmount.toFixed(2)).toBe("100.00");
    // source layer 1/100, destination layer 1/100
    expect((await layersOf(iw.itemB.id, iw.warehouseId)).map((l) => l.remainingQty.toFixed(3))).toEqual(["1.000"]);
    const destLayers = await layersOf(iw.itemB.id, iw.warehouse2Id);
    expect(destLayers.map((l) => l.remainingValue.toFixed(2))).toEqual(["100.00"]);
    // issuing at the destination costs the transferred cost
    const destIssue = await postIssue(iw.warehouse2Id, [{ itemId: iw.itemB.id, quantity: "1" }]);
    expect(d2(destIssue.posted.costTotal)).toBe("100.00");
    // ...which consumed the destination layer: the transfer can no longer be reversed
    const rev = await app.inject({ method: "POST", url: `/api/inventory/transfers/${t.id}/reverse`, headers: auth(iw.invToken), payload: { reason: "try" } });
    expect(rev.statusCode).toBe(409);
    expect(j(rev).error.code).toBe("INSUFFICIENT_STOCK_TO_REVERSE");
    await expectValuationEqualsLedger();
  });

  it("a count shortage costs from the FIFO layers and posts the net journal", async () => {
    // itemB in MAIN: 1 @ 100 left after the transfer
    const c = j(await app.inject({ method: "POST", url: "/api/inventory/counts", headers: auth(iw.invToken), payload: { warehouseId: iw.warehouseId, countDate: "2026-12-15", lines: [{ itemId: iw.itemB.id, countedQty: "0" }] } }));
    const p = await app.inject({ method: "POST", url: `/api/inventory/counts/${c.id}/post`, headers: auth(iw.invToken2), payload: {} });
    expect(p.statusCode).toBe(200);
    const pc = j(p);
    expect(d2(pc.adjustmentTotal)).toBe("-100.00");
    expect(await entryLines(app, pc.journalEntryId)).toEqual([
      ["5390", "100.00", "0.00"],
      ["1400", "0.00", "100.00"],
    ]);
    expect(await layersOf(iw.itemB.id, iw.warehouseId)).toHaveLength(0);
    await expectValuationEqualsLedger();
  });

  it("the valuation method cannot be switched while stock is on hand", async () => {
    const b = await balanceOf(iw.itemA.id, iw.warehouseId);
    expect(b!.quantity.greaterThan(0)).toBe(true);
    const put = await app.inject({
      method: "PUT",
      url: "/api/settings/inventory",
      headers: auth(iw.invToken),
      payload: {
        receipts: { requireApproval: false, approvalThreshold: "10000.00" },
        issues: { requireApproval: false, approvalThreshold: "0" },
        valuation: { method: "WEIGHTED_AVERAGE" },
        openingCreditAccount: "3100",
        stockAdjust: { defaultAccountCode: "5390" },
      },
    });
    expect(put.statusCode).toBe(409);
    expect(j(put).error.code).toBe("VALUATION_METHOD_LOCKED");
    // the method is still FIFO
    const settings = j(await app.inject({ method: "GET", url: "/api/settings/inventory", headers: auth(iw.invToken) }));
    expect(settings.valuation.method).toBe("FIFO");
  });
});
