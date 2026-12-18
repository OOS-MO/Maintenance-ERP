// ============================================================
// PART 09 - Stock counts: surplus at the current average (or the
// entered unit cost), shortage at the current average (full
// remaining value when counted to zero), the net difference posted
// against the stock-adjustment expense account (INVENTORY_ISSUE for
// net shortage / INVENTORY_ADJUST for net surplus), zero-diff
// counts without a journal, reversal rules, four-eyes posting,
// RBAC, cross-tenant isolation and 1400 ledger = valuation.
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

async function receipt(itemId: string, quantity: string, unitCost: string, date: string) {
  const r = j(await app.inject({ method: "POST", url: "/api/inventory/receipts", headers: auth(iw.invToken), payload: { warehouseId: iw.warehouseId, receiptDate: date, lines: [{ itemId, quantity, unitCost }] } }));
  const p = await app.inject({ method: "POST", url: `/api/inventory/receipts/${r.id}/post`, headers: auth(iw.invToken), payload: {} });
  expect(p.statusCode).toBe(200);
  return r;
}

async function createCount(lines: { itemId: string; countedQty: string; unitCost?: string }[], token = iw.invToken, extra: Record<string, unknown> = {}) {
  const res = await app.inject({
    method: "POST",
    url: "/api/inventory/counts",
    headers: auth(token),
    payload: { warehouseId: iw.warehouseId, countDate: "2026-12-15", lines, ...extra },
  });
  expect(res.statusCode).toBe(201);
  return j(res);
}

async function postCount(id: string, token = iw.invToken2) {
  return app.inject({ method: "POST", url: `/api/inventory/counts/${id}/post`, headers: auth(token), payload: {} });
}

const balanceOf = (itemId: string) =>
  app.prisma.stockBalance.findUniqueOrThrow({ where: { tenantId_itemId_warehouseId: { tenantId: iw.tenantId, itemId, warehouseId: iw.warehouseId } } });

async function expectValuationEqualsLedger() {
  const net = new Prisma.Decimal(await accountNet(app, iw.tenantId, "1400"));
  let total = new Prisma.Decimal(0);
  const balances = await app.prisma.stockBalance.findMany({ where: { tenantId: iw.tenantId } });
  for (const b of balances) total = total.add(b.value);
  expect(total.toFixed(2)).toBe(net.toFixed(2));
  const v = j(await app.inject({ method: "GET", url: "/api/inventory/valuation", headers: auth(iw.invToken) }));
  expect(d2(v.totalValue)).toBe(net.toFixed(2));
}

beforeAll(async () => {
  app = await makeApp();
  iw = await createInventoryWorld(app);
  // weighted-average setup in MAIN: 10 @ 100 + 10 @ 120 => 20 on hand, avg 110
  await receipt(iw.itemA.id, "10", "100", "2026-12-01");
  await receipt(iw.itemA.id, "10", "120", "2026-12-02");
  await receipt(iw.itemB.id, "3", "33.3333", "2026-12-01"); // value 100.00, avg 33.333333
});
afterAll(async () => { await app.close(); });

describe("count posting", () => {
  it("mixed count posts the NET difference through the GL (net shortage -> INVENTORY_ISSUE)", async () => {
    const c = await createCount([
      { itemId: iw.itemA.id, countedQty: "18" }, // shortage 2 @ 110 = 220
      { itemId: iw.itemB.id, countedQty: "4" }, // surplus 1 @ 33.333333 = 33.33
    ]);
    expect(c.status).toBe("DRAFT");
    expect(c.countNumber).toMatch(/^CNT-/);

    // four-eyes: the creator cannot post their own count
    const self = await postCount(c.id, iw.invToken);
    expect(self.statusCode).toBe(409);
    expect(j(self).error.code).toBe("FOUR_EYES_VIOLATION");

    const p = await postCount(c.id);
    expect(p.statusCode).toBe(200);
    const pc = j(p);
    expect(pc.status).toBe("POSTED");
    expect(d2(pc.adjustmentTotal)).toBe("-186.67"); // 33.33 - 220.00
    expect(await entryLines(app, pc.journalEntryId)).toEqual([
      ["5390", "186.67", "0.00"],
      ["1400", "0.00", "186.67"],
    ]);
    const ev = await app.prisma.accountingEvent.findFirstOrThrow({ where: { tenantId: iw.tenantId, sourceId: c.id, eventType: "INVENTORY_ISSUE_POSTED" } });
    expect(ev.status).toBe("POSTED");

    // stock: itemA 18 @ 1980, itemB 4 @ 133.33
    const a = await balanceOf(iw.itemA.id);
    expect(a.quantity.toFixed(3)).toBe("18.000");
    expect(a.value.toFixed(2)).toBe("1980.00");
    const b = await balanceOf(iw.itemB.id);
    expect(b.quantity.toFixed(3)).toBe("4.000");
    expect(b.value.toFixed(2)).toBe("133.33");

    // movement ledger rows
    const movements = await app.prisma.inventoryMovement.findMany({ where: { tenantId: iw.tenantId, documentType: "STOCK_COUNT", documentId: c.id } });
    expect(movements).toHaveLength(2);
    const shortage = movements.find((m) => m.itemId === iw.itemA.id)!;
    expect(shortage.movementType).toBe("ISSUE");
    expect(shortage.quantity.toFixed(3)).toBe("-2.000");
    expect(shortage.value.toFixed(2)).toBe("-220.00");
    const surplus = movements.find((m) => m.itemId === iw.itemB.id)!;
    expect(surplus.movementType).toBe("RECEIPT");
    expect(surplus.value.toFixed(2)).toBe("33.33");

    // lines capture system / diff / value
    const lines = await app.prisma.stockCountLine.findMany({ where: { countId: c.id }, orderBy: { sortOrder: "asc" } });
    expect(lines[0].systemQty.toFixed(3)).toBe("20.000");
    expect(lines[0].diffQty.toFixed(3)).toBe("-2.000");
    expect(lines[0].diffValue.toFixed(2)).toBe("-220.00");
    expect(lines[0].unitCost.toFixed(6)).toBe("110.000000");
    expect(lines[1].diffQty.toFixed(3)).toBe("1.000");
    expect(lines[1].diffValue.toFixed(2)).toBe("33.33");

    await expectValuationEqualsLedger();
    expect((await postCount(c.id)).statusCode).toBe(409); // already posted
  });

  it("net surplus posts INVENTORY_ADJUST (Dr Inventory / Cr expense)", async () => {
    const c = await createCount([{ itemId: iw.itemA.id, countedQty: "21" }]); // surplus 3 @ 110 = 330
    const p = j(await postCount(c.id));
    expect(p.status).toBe("POSTED");
    expect(d2(p.adjustmentTotal)).toBe("330.00");
    expect(await entryLines(app, p.journalEntryId)).toEqual([
      ["1400", "330.00", "0.00"],
      ["5390", "0.00", "330.00"],
    ]);
    const ev = await app.prisma.accountingEvent.findFirstOrThrow({ where: { tenantId: iw.tenantId, sourceId: c.id, eventType: "INVENTORY_ADJUST_POSTED" } });
    expect(ev.status).toBe("POSTED");
    const a = await balanceOf(iw.itemA.id);
    expect(a.quantity.toFixed(3)).toBe("21.000");
    expect(a.value.toFixed(2)).toBe("2310.00");
    await expectValuationEqualsLedger();
  });

  it("surplus can be valued at an entered unit cost instead of the average", async () => {
    const c = await createCount([{ itemId: iw.itemA.id, countedQty: "22", unitCost: "90" }]); // surplus 1 @ 90 (not 110)
    const p = j(await postCount(c.id));
    expect(d2(p.adjustmentTotal)).toBe("90.00");
    expect(await entryLines(app, p.journalEntryId)).toEqual([
      ["1400", "90.00", "0.00"],
      ["5390", "0.00", "90.00"],
    ]);
    const a = await balanceOf(iw.itemA.id);
    expect(a.quantity.toFixed(3)).toBe("22.000");
    expect(a.value.toFixed(2)).toBe("2400.00"); // 2310 + 90
  });

  it("counting a shelf to zero takes the full remaining value (no residue)", async () => {
    const c = await createCount([{ itemId: iw.itemB.id, countedQty: "0" }]); // shortage 4 = all on hand
    const p = j(await postCount(c.id));
    expect(d2(p.adjustmentTotal)).toBe("-133.33");
    const b = await balanceOf(iw.itemB.id);
    expect(b.quantity.toFixed(3)).toBe("0.000");
    expect(b.value.toFixed(2)).toBe("0.00"); // full 133.33 removed, no rounding residue
    await expectValuationEqualsLedger();
  });

  it("requires an entered unit cost when there is no stock to average from", async () => {
    const cat = await app.prisma.itemCategory.findFirstOrThrow({ where: { tenantId: iw.tenantId, code: "SPARE" } });
    const uom = await app.prisma.unitOfMeasure.findFirstOrThrow({ where: { tenantId: iw.tenantId, code: "PCS" } });
    const itemC = await app.prisma.inventoryItem.create({ data: { tenantId: iw.tenantId, code: "ITM-C", nameEn: "Never received item", categoryId: cat.id, uomId: uom.id, itemType: "SPARE_PART" } });
    const bad = await app.inject({ method: "POST", url: "/api/inventory/counts", headers: auth(iw.invToken), payload: { warehouseId: iw.warehouseId, countDate: "2026-12-15", lines: [{ itemId: itemC.id, countedQty: "5" }] } });
    expect(bad.statusCode).toBe(201); // draft is fine, the error surfaces at posting
    const c = j(bad);
    const p = await postCount(c.id);
    expect(p.statusCode).toBe(400);
    expect(j(p).error.code).toBe("UNIT_COST_REQUIRED");
    const ok = await createCount([{ itemId: itemC.id, countedQty: "5", unitCost: "25" }]);
    const posted = j(await postCount(ok.id));
    expect(d2(posted.adjustmentTotal)).toBe("125.00");
    expect(await entryLines(app, posted.journalEntryId)).toEqual([
      ["1400", "125.00", "0.00"],
      ["5390", "0.00", "125.00"],
    ]);
  });

  it("a count that matches the system posts without any journal", async () => {
    const c = await createCount([{ itemId: iw.itemA.id, countedQty: "22" }]); // == system
    const p = j(await postCount(c.id));
    expect(p.status).toBe("POSTED");
    expect(d2(p.adjustmentTotal)).toBe("0.00");
    expect(p.journalEntryId).toBeNull();
    expect(p.journalEntryNumber).toBeNull();
    expect(await app.prisma.inventoryMovement.count({ where: { documentId: c.id } })).toBe(0);
    const a = await balanceOf(iw.itemA.id);
    expect(a.quantity.toFixed(3)).toBe("22.000");
    expect(a.value.toFixed(2)).toBe("2400.00");
  });

  it("posts against the configured stockAdjust.defaultAccountCode", async () => {
    const put = await app.inject({
      method: "PUT",
      url: "/api/settings/inventory",
      headers: auth(iw.invToken),
      payload: {
        receipts: { requireApproval: false, approvalThreshold: "10000.00" },
        issues: { requireApproval: false, approvalThreshold: "0" },
        valuation: { method: "WEIGHTED_AVERAGE" },
        openingCreditAccount: "3100",
        stockAdjust: { defaultAccountCode: "5310" },
      },
    });
    expect(put.statusCode).toBe(200);
    const c = await createCount([{ itemId: iw.itemA.id, countedQty: "21" }]); // shortage 1 @ avg 2400/22 = 109.09
    const p = j(await postCount(c.id));
    expect(d2(p.adjustmentTotal)).toBe("-109.09");
    expect(await entryLines(app, p.journalEntryId)).toEqual([
      ["5310", "109.09", "0.00"],
      ["1400", "0.00", "109.09"],
    ]);
    // restore the default for the remaining tests
    await app.inject({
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
  });
});

describe("count reversal", () => {
  it("undoes the stock and reverses the adjustment journal (reason required)", async () => {
    // fresh surplus count to reverse: itemA currently 21 @ 2310 - 110 = 2200... state: 21 after the settings test
    const c = await createCount([{ itemId: iw.itemA.id, countedQty: "23", unitCost: "50" }]); // surplus 2 @ 50 = 100
    const posted = j(await postCount(c.id));
    expect(d2(posted.adjustmentTotal)).toBe("100.00");
    const before = await balanceOf(iw.itemA.id);

    const noReason = await app.inject({ method: "POST", url: `/api/inventory/counts/${c.id}/reverse`, headers: auth(iw.invToken), payload: {} });
    expect(noReason.statusCode).toBe(400);

    const rev = await app.inject({ method: "POST", url: `/api/inventory/counts/${c.id}/reverse`, headers: auth(iw.invToken), payload: { reason: "Recount proved the shelf" } });
    expect(rev.statusCode).toBe(200);
    const rc = j(rev);
    expect(rc.status).toBe("REVERSED");
    expect(rc.reversalReason).toBe("Recount proved the shelf");

    const after = await balanceOf(iw.itemA.id);
    expect(after.quantity.toFixed(3)).toBe(before.quantity.minus(2).toFixed(3));
    expect(after.value.toFixed(2)).toBe(before.value.minus(100).toFixed(2));

    // the journal is reversed (mirrored entry, original marked REVERSED)
    const entry = await app.prisma.journalEntry.findUniqueOrThrow({ where: { id: posted.journalEntryId } });
    expect(entry.status).toBe("REVERSED");
    expect(rc.reversalEntryId).toBeTruthy();
    expect(await app.prisma.inventoryMovement.count({ where: { documentId: c.id, movementType: "RECEIPT_REVERSAL" } })).toBe(1);
    await expectValuationEqualsLedger();
    // reversing twice is rejected
    expect((await app.inject({ method: "POST", url: `/api/inventory/counts/${c.id}/reverse`, headers: auth(iw.invToken), payload: { reason: "again" } })).statusCode).toBe(409);
  });

  it("is blocked when the surplus stock was already issued", async () => {
    const c = await createCount([{ itemId: iw.itemB.id, countedQty: "2", unitCost: "40" }]); // surplus 2 @ 40
    const posted = j(await postCount(c.id));
    expect(d2(posted.adjustmentTotal)).toBe("80.00");
    // consume the surplus
    const issue = j(await app.inject({ method: "POST", url: "/api/inventory/issues", headers: auth(iw.invToken), payload: issueBody(iw, [{ itemId: iw.itemB.id, quantity: "2" }]) }));
    expect((await app.inject({ method: "POST", url: `/api/inventory/issues/${issue.id}/post`, headers: auth(iw.invToken), payload: {} })).statusCode).toBe(200);

    const rev = await app.inject({ method: "POST", url: `/api/inventory/counts/${c.id}/reverse`, headers: auth(iw.invToken), payload: { reason: "try" } });
    expect(rev.statusCode).toBe(409);
    expect(j(rev).error.code).toBe("INSUFFICIENT_STOCK_TO_REVERSE");
  });
});

describe("RBAC and tenant isolation", () => {
  it("viewer cannot create/post; storekeepers can create and post each other's counts but not reverse", async () => {
    const payload = { warehouseId: iw.warehouseId, countDate: "2026-12-17", lines: [{ itemId: iw.itemA.id, countedQty: "21" }] };
    expect((await app.inject({ method: "POST", url: "/api/inventory/counts", headers: auth(iw.invViewer), payload })).statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url: "/api/inventory/counts", headers: auth(iw.invViewer) })).statusCode).toBe(200);
    const made = await app.inject({ method: "POST", url: "/api/inventory/counts", headers: auth(iw.invStore), payload });
    expect(made.statusCode).toBe(201);
    const selfPost = await postCount(j(made).id, iw.invStore);
    expect(selfPost.statusCode).toBe(409);
    expect(j(selfPost).error.code).toBe("FOUR_EYES_VIOLATION");
    expect((await postCount(j(made).id, iw.invStore2)).statusCode).toBe(200);
    const rev = await app.inject({ method: "POST", url: `/api/inventory/counts/${j(made).id}/reverse`, headers: auth(iw.invStore), payload: { reason: "no rights" } });
    expect(rev.statusCode).toBe(403);
  });

  it("another tenant cannot see this tenant's counts", async () => {
    const other = await createInventoryWorld(app);
    const list = j(await app.inject({ method: "GET", url: "/api/inventory/counts", headers: auth(other.invToken) }));
    expect(list.items).toHaveLength(0);
    const mine = j(await app.inject({ method: "GET", url: "/api/inventory/counts", headers: auth(iw.invToken) }));
    const anyId = mine.items[0].id;
    expect((await app.inject({ method: "GET", url: `/api/inventory/counts/${anyId}`, headers: auth(other.invToken) })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: `/api/inventory/counts/${anyId}/post`, headers: auth(other.invToken), payload: {} })).statusCode).toBe(404);
  });
});
