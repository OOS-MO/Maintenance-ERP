// ============================================================
// PART 07 - Stock issues: COGS at the moving weighted average,
// internal-use / write-off postings, insufficient stock, rounding
// residue, reversal (goods return), approval threshold, RBAC and the
// stock reports (balances / movements / valuation).
// ============================================================
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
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
async function issue(payload: Record<string, unknown>, token = iw.invToken) {
  const r = await app.inject({ method: "POST", url: "/api/inventory/issues", headers: auth(token), payload });
  expect(r.statusCode).toBe(201);
  return j(r);
}
async function postIssue(id: string, token = iw.invToken) {
  return app.inject({ method: "POST", url: `/api/inventory/issues/${id}/post`, headers: auth(token), payload: {} });
}
const balanceOf = (itemId: string) =>
  app.prisma.stockBalance.findUniqueOrThrow({ where: { tenantId_itemId_warehouseId: { tenantId: iw.tenantId, itemId, warehouseId: iw.warehouseId } } });

beforeAll(async () => {
  app = await makeApp();
  iw = await createInventoryWorld(app);
  // weighted-average setup: 10 @ 100 + 10 @ 120 => 20 on hand, avg 110
  await receipt(iw.itemA.id, "10", "100", "2026-12-01");
  await receipt(iw.itemA.id, "10", "120", "2026-12-02");
  await receipt(iw.itemB.id, "3", "33.3333", "2026-12-01"); // 99.9999 -> value 100.00
});
afterAll(async () => { await app.close(); });

describe("issue posting", () => {
  it("job consumption posts Dr COGS 5100 / Cr Inventory 1400 at the weighted average", async () => {
    const i1 = await issue(issueBody(iw, [{ itemId: iw.itemA.id, quantity: "5" }]));
    expect(i1.status).toBe("DRAFT");
    const p = await postIssue(i1.id);
    expect(p.statusCode).toBe(200);
    const pr = j(p);
    expect(pr.status).toBe("POSTED");
    expect(d2(pr.costTotal)).toBe("550.00");
    expect(await entryLines(app, pr.journalEntryId)).toEqual([
      ["5100", "550.00", "0.00"],
      ["1400", "0.00", "550.00"],
    ]);
    expect(await accountNet(app, iw.tenantId, "5100")).toBe("550.00");
    const b = await balanceOf(iw.itemA.id);
    expect(b.quantity.toFixed(3)).toBe("15.000");
    expect(b.value.toFixed(2)).toBe("1650.00");
    expect(b.avgCost.toFixed(6)).toBe("110.000000");
    const line = await app.prisma.stockIssueLine.findFirstOrThrow({ where: { issueId: i1.id } });
    expect(line.unitCost.toFixed(6)).toBe("110.000000");
    expect(line.costAmount.toFixed(2)).toBe("550.00");
    expect((await postIssue(i1.id)).statusCode).toBe(409); // already posted
  });

  it("write-off needs a reason and posts the operating expense (INVENTORY_ISSUE)", async () => {
    const noReason = await app.inject({ method: "POST", url: "/api/inventory/issues", headers: auth(iw.invToken), payload: issueBody(iw, [{ itemId: iw.itemA.id, quantity: "1" }], { issueType: "WRITE_OFF" }) });
    expect(noReason.statusCode).toBe(400);
    expect(j(noReason).error.code).toBe("REASON_REQUIRED");
    const w = await issue(issueBody(iw, [{ itemId: iw.itemA.id, quantity: "1" }], { issueType: "WRITE_OFF", reason: "Damaged in handling" }));
    const p = j(await postIssue(w.id));
    expect(p.status).toBe("POSTED");
    expect(d2(p.costTotal)).toBe("110.00");
    expect(await entryLines(app, p.journalEntryId)).toEqual([
      ["5390", "110.00", "0.00"],
      ["1400", "0.00", "110.00"],
    ]);
    const ev = await app.prisma.accountingEvent.findFirstOrThrow({ where: { tenantId: iw.tenantId, sourceId: w.id, eventType: "INVENTORY_ISSUE_POSTED" } });
    expect(ev.status).toBe("POSTED");
  });

  it("internal use can book to a specific operating expense account", async () => {
    const u = await issue(issueBody(iw, [{ itemId: iw.itemA.id, quantity: "2" }], { issueType: "INTERNAL_USE", expenseAccountCode: "5310" }));
    const p = j(await postIssue(u.id));
    expect(d2(p.costTotal)).toBe("220.00");
    expect(await entryLines(app, p.journalEntryId)).toEqual([
      ["5310", "220.00", "0.00"],
      ["1400", "0.00", "220.00"],
    ]);
    const bad = await app.inject({ method: "POST", url: "/api/inventory/issues", headers: auth(iw.invToken), payload: issueBody(iw, [{ itemId: iw.itemA.id, quantity: "1" }], { issueType: "INTERNAL_USE", expenseAccountCode: "1400" }) });
    expect(bad.statusCode).toBe(400);
    expect(j(bad).error.code).toBe("INVALID_ACCOUNT");
  });

  it("work-order issues need an existing work order", async () => {
    const missing = await app.inject({ method: "POST", url: "/api/inventory/issues", headers: auth(iw.invToken), payload: issueBody(iw, [{ itemId: iw.itemA.id, quantity: "1" }], { issueType: "WORK_ORDER" }) });
    expect(missing.statusCode).toBe(400);
    expect(j(missing).error.code).toBe("WORK_ORDER_REQUIRED");
    const bogus = await app.inject({ method: "POST", url: "/api/inventory/issues", headers: auth(iw.invToken), payload: issueBody(iw, [{ itemId: iw.itemA.id, quantity: "1" }], { issueType: "WORK_ORDER", workOrderId: "nope" }) });
    expect(bogus.statusCode).toBe(400);
  });

  it("insufficient stock is refused without changing anything", async () => {
    const before = await balanceOf(iw.itemA.id);
    const mvBefore = await app.prisma.inventoryMovement.count({ where: { tenantId: iw.tenantId } });
    const i = await issue(issueBody(iw, [{ itemId: iw.itemA.id, quantity: "1000" }]));
    const p = await postIssue(i.id);
    expect(p.statusCode).toBe(409);
    expect(j(p).error.code).toBe("INSUFFICIENT_STOCK");
    const after = await balanceOf(iw.itemA.id);
    expect(after.quantity.equals(before.quantity)).toBe(true);
    expect(after.value.equals(before.value)).toBe(true);
    expect(await app.prisma.inventoryMovement.count({ where: { tenantId: iw.tenantId } })).toBe(mvBefore);
    const st = await app.prisma.stockIssue.findUniqueOrThrow({ where: { id: i.id } });
    expect(st.status).toBe("DRAFT");
    const bad = await app.inject({ method: "POST", url: "/api/inventory/issues", headers: auth(iw.invToken), payload: issueBody(iw, [{ itemId: "nope", quantity: "1" }]) });
    expect(bad.statusCode).toBe(400);
  });

  it("issuing the whole remaining quantity takes the full value (no rounding residue)", async () => {
    const one = await issue(issueBody(iw, [{ itemId: iw.itemB.id, quantity: "1" }]));
    const p1 = j(await postIssue(one.id));
    expect(d2(p1.costTotal)).toBe("33.33");
    const rest = await issue(issueBody(iw, [{ itemId: iw.itemB.id, quantity: "2" }]));
    const p2 = j(await postIssue(rest.id));
    expect(d2(p2.costTotal)).toBe("66.67");
    const b = await balanceOf(iw.itemB.id);
    expect(b.quantity.toFixed(3)).toBe("0.000");
    expect(b.value.toFixed(2)).toBe("0.00");
    expect(b.avgCost.toFixed(6)).toBe("0.000000");
    const none = await issue(issueBody(iw, [{ itemId: iw.itemB.id, quantity: "1" }]));
    expect((await postIssue(none.id)).statusCode).toBe(409);
  });
});

describe("issue reversal (goods return)", () => {
  it("returns the stock at the issued cost and reverses COGS", async () => {
    const cogsBefore = await accountNet(app, iw.tenantId, "5100");
    const valueBefore = (await balanceOf(iw.itemA.id)).value.toFixed(2);
    const i = await issue(issueBody(iw, [{ itemId: iw.itemA.id, quantity: "4" }]));
    const p = j(await postIssue(i.id));
    expect(d2(p.costTotal)).toBe("440.00");
    const rev = await app.inject({ method: "POST", url: `/api/inventory/issues/${i.id}/reverse`, headers: auth(iw.invToken), payload: { reason: "Technician returned unused parts" } });
    expect(rev.statusCode).toBe(200);
    expect(j(rev).status).toBe("REVERSED");
    expect(await accountNet(app, iw.tenantId, "5100")).toBe(cogsBefore);
    const revLines = await entryLines(app, j(rev).reversalEntryId);
    expect(revLines).toEqual([
      ["5100", "0.00", "440.00"],
      ["1400", "440.00", "0.00"],
    ]);
    expect((await balanceOf(iw.itemA.id)).value.toFixed(2)).toBe(valueBefore);
    const mv = await app.prisma.inventoryMovement.findMany({ where: { tenantId: iw.tenantId, documentId: i.id } });
    expect(mv.map((m) => m.movementType).sort()).toEqual(["ISSUE", "ISSUE_REVERSAL"]);
    const again = await app.inject({ method: "POST", url: `/api/inventory/issues/${i.id}/reverse`, headers: auth(iw.invToken), payload: { reason: "again please" } });
    expect(again.statusCode).toBe(409);
  });
});

const setIssueSettings = (threshold: string) =>
  app.inject({ method: "PUT", url: "/api/settings/inventory", headers: auth(iw.invToken), payload: { receipts: { requireApproval: false, approvalThreshold: "10000.00" }, issues: { requireApproval: false, approvalThreshold: threshold }, valuation: { method: "WEIGHTED_AVERAGE" }, openingCreditAccount: "3100" } });

describe("approval threshold and RBAC", () => {
  it("issues at/above the threshold need a different approver; storekeeper cannot approve", async () => {
    expect((await setIssueSettings("100.00")).statusCode).toBe(200);
    const i = await issue(issueBody(iw, [{ itemId: iw.itemA.id, quantity: "3" }]));
    expect(i.approvalRequired).toBe(true);
    expect(d2(i.costTotal)).toBe("330.00"); // estimated at the current average
    expect((await postIssue(i.id)).statusCode).toBe(409);
    await app.inject({ method: "POST", url: `/api/inventory/issues/${i.id}/submit`, headers: auth(iw.invToken), payload: {} });
    const store = await app.inject({ method: "POST", url: `/api/inventory/issues/${i.id}/approve`, headers: auth(iw.invStore), payload: {} });
    expect(store.statusCode).toBe(403);
    const self = await app.inject({ method: "POST", url: `/api/inventory/issues/${i.id}/approve`, headers: auth(iw.invToken), payload: {} });
    expect(self.statusCode).toBe(409);
    expect(j(self).error.code).toBe("FOUR_EYES_VIOLATION");
    const ok = await app.inject({ method: "POST", url: `/api/inventory/issues/${i.id}/approve`, headers: auth(iw.invToken2), payload: {} });
    expect(ok.statusCode).toBe(200);
    expect((await postIssue(i.id)).statusCode).toBe(200);
  });

  it("storekeeper can create/post issues but not reverse them; viewer is read-only", async () => {
    expect((await setIssueSettings("0")).statusCode).toBe(200);
    const payload = issueBody(iw, [{ itemId: iw.itemA.id, quantity: "1" }]);
    expect((await app.inject({ method: "POST", url: "/api/inventory/issues", headers: auth(iw.invViewer), payload })).statusCode).toBe(403);
    const made = await issue(payload, iw.invStore);
    expect(made.approvalRequired).toBe(false);
    const p = await postIssue(made.id, iw.invStore);
    expect(p.statusCode).toBe(200);
    const rev = await app.inject({ method: "POST", url: `/api/inventory/issues/${made.id}/reverse`, headers: auth(iw.invStore), payload: { reason: "test" } });
    expect(rev.statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url: "/api/inventory/issues", headers: auth(iw.invViewer) })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: `/api/inventory/issues/${made.id}`, headers: auth(iw.invViewer) })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/api/inventory/movements", headers: auth(iw.invViewer) })).statusCode).toBe(200);
  });
});

describe("stock reports", () => {
  it("balance, movement ledger and valuation agree with the 1400 ledger", async () => {
    const net1400 = Number(await accountNet(app, iw.tenantId, "1400"));
    const balances = await app.prisma.stockBalance.findMany({ where: { tenantId: iw.tenantId } });
    let total = 0;
    for (const b of balances) total += Number(b.value);
    expect(total.toFixed(2)).toBe(net1400.toFixed(2));
    const val = j(await app.inject({ method: "GET", url: "/api/inventory/valuation", headers: auth(iw.invToken) }));
    expect(d2(val.totalValue)).toBe(net1400.toFixed(2));
    expect(val.byWarehouse[0].code).toBe("MAIN");
    expect(val.byCategory[0].code).toBe("SPARE");
    expect((await app.inject({ method: "GET", url: "/api/inventory/valuation", headers: auth(iw.invViewer) })).statusCode).toBe(200);

    const bal = j(await app.inject({ method: "GET", url: `/api/inventory/balances?itemId=${iw.itemA.id}`, headers: auth(iw.invToken) }));
    expect(bal.total).toBe(1);
    expect(bal.items[0].itemCode).toBe("ITM-A");
    expect(bal.items[0].warehouseCode).toBe("MAIN");
    expect(d2(bal.items[0].value)).toBe((await balanceOf(iw.itemA.id)).value.toFixed(2));

    const mv = j(await app.inject({ method: "GET", url: `/api/inventory/movements?itemId=${iw.itemA.id}`, headers: auth(iw.invToken) }));
    expect(mv.total).toBeGreaterThan(0);
    for (const m of mv.items) expect(m.item.code).toBe("ITM-A");
    // the movement ledger reproduces the on-hand balance of the item
    const card = j(await app.inject({ method: "GET", url: `/api/inventory/items/${iw.itemA.id}/stock`, headers: auth(iw.invToken) }));
    expect(Number(card.totalValue).toFixed(2)).toBe((await balanceOf(iw.itemA.id)).value.toFixed(2));
    expect(Number(card.totalQuantity)).toBe(Number((await balanceOf(iw.itemA.id)).quantity));
    expect(card.movements.length).toBe(mv.total);
    expect((await app.inject({ method: "GET", url: "/api/inventory/items/nope/stock", headers: auth(iw.invToken) })).statusCode).toBe(404);
  });

  it("low-stock filter uses the reorder level", async () => {
    const all = j(await app.inject({ method: "GET", url: "/api/inventory/balances?lowStock=true&onlyWithStock=false", headers: auth(iw.invToken) }));
    // itemB is fully issued (0 on hand, no reorder level) -> hidden; itemA reorder 5, on hand well above
    expect(all.items.some((r: { itemCode: string }) => r.itemCode === "ITM-A")).toBe(false);
    const withZero = j(await app.inject({ method: "GET", url: "/api/inventory/balances?onlyWithStock=false", headers: auth(iw.invToken) }));
    expect(withZero.items.some((r: { itemCode: string; quantity: unknown }) => r.itemCode === "ITM-B" && Number(r.quantity) === 0)).toBe(true);
  });
});
