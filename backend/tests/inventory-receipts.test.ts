// ============================================================
// PART 07 - Goods receipts: posting (Dr 1400 / Dr 1300 / Cr 2110),
// supplier AP open item + payment settlement, contributed stock,
// moving weighted-average valuation, reversal rules, four-eyes
// approval, duplicate supplier reference, RBAC, cross-tenant isolation.
// ============================================================
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { Prisma } from "@prisma/client";
import { makeApp, auth } from "./helpers.js";
import { entryLines, accountNet, d2, makeQuotation } from "./finance-helpers.js";
import { createInventoryWorld, type InventoryWorld } from "./inventory-helpers.js";

let app: FastifyInstance;
let iw: InventoryWorld;
const j = (r: { json: () => unknown }): any => r.json();

async function createReceipt(payload: Record<string, unknown>, token = iw.invToken) {
  const res = await app.inject({ method: "POST", url: "/api/inventory/receipts", headers: auth(token), payload });
  expect(res.statusCode).toBe(201);
  return j(res);
}
async function submit(id: string, token = iw.invToken) {
  return app.inject({ method: "POST", url: `/api/inventory/receipts/${id}/submit`, headers: auth(token), payload: {} });
}
async function post(id: string, token = iw.invToken) {
  return app.inject({ method: "POST", url: `/api/inventory/receipts/${id}/post`, headers: auth(token), payload: {} });
}
const balanceOf = (itemId: string) =>
  app.prisma.stockBalance.findUniqueOrThrow({ where: { tenantId_itemId_warehouseId: { tenantId: iw.tenantId, itemId, warehouseId: iw.warehouseId } } });

let r1: any;
let itemC: { id: string; code: string };

beforeAll(async () => {
  app = await makeApp();
  iw = await createInventoryWorld(app);
  const item = await app.prisma.inventoryItem.findFirstOrThrow({ where: { tenantId: iw.tenantId, code: "ITM-A" } });
  itemC = { id: item.id, code: item.code };
});
afterAll(async () => { await app.close(); });

describe("goods receipt posting and valuation", () => {
  it("posts Dr Inventory + Dr Input VAT / Cr AP and creates the supplier open item", async () => {
    r1 = await createReceipt({
      warehouseId: iw.warehouseId,
      supplierId: iw.supplierId,
      supplierReference: "INV-SUP-001",
      receiptDate: "2026-12-05",
      lines: [{ itemId: iw.itemA.id, quantity: "10", unitCost: "100", taxRate: "14" }],
    });
    expect(r1.status).toBe("DRAFT");
    expect(d2(r1.subtotal)).toBe("1000.00");
    expect(d2(r1.taxTotal)).toBe("140.00");
    expect(d2(r1.total)).toBe("1140.00");
    expect((await submit(r1.id)).statusCode).toBe(200);
    const p = await post(r1.id);
    expect(p.statusCode).toBe(200);
    const pr = j(p);
    expect(pr.status).toBe("POSTED");
    expect(await entryLines(app, pr.journalEntryId)).toEqual([
      ["1400", "1000.00", "0.00"],
      ["1300", "140.00", "0.00"],
      ["2110", "0.00", "1140.00"],
    ]);
    expect(await accountNet(app, iw.tenantId, "1400")).toBe("1000.00");
    expect(await accountNet(app, iw.tenantId, "2110")).toBe("-1140.00");
    const b = await balanceOf(iw.itemA.id);
    expect(b.quantity.toFixed(3)).toBe("10.000");
    expect(b.value.toFixed(2)).toBe("1000.00");
    expect(b.avgCost.toFixed(6)).toBe("100.000000");
    const oi = await app.prisma.supplierOpenItem.findFirstOrThrow({ where: { tenantId: iw.tenantId, originType: "STOCK_RECEIPT", originId: r1.id } });
    expect(oi.openAmount.toFixed(2)).toBe("1140.00");
    expect(oi.status).toBe("OPEN");
    // movement ledger row
    const mv = await app.prisma.inventoryMovement.findMany({ where: { tenantId: iw.tenantId, documentId: r1.id } });
    expect(mv).toHaveLength(1);
    expect(mv[0].movementType).toBe("RECEIPT");
    expect(mv[0].value.toFixed(2)).toBe("1000.00");
    // posting twice is blocked
    expect((await post(r1.id)).statusCode).toBe(409);
  });

  it("rejects a duplicate supplier reference (409)", async () => {
    const dup = await app.inject({ method: "POST", url: "/api/inventory/receipts", headers: auth(iw.invToken), payload: { warehouseId: iw.warehouseId, supplierId: iw.supplierId, supplierReference: "INV-SUP-001", receiptDate: "2026-12-06", lines: [{ itemId: iw.itemA.id, quantity: "1", unitCost: "10" }] } });
    expect(dup.statusCode).toBe(409);
    expect(j(dup).error.code).toBe("DUPLICATE_SUPPLIER_REFERENCE");
  });

  it("second receipt moves the weighted average ((10x100 + 10x120) / 20 = 110)", async () => {
    const r2 = await createReceipt({ warehouseId: iw.warehouseId, supplierId: iw.supplierId, receiptDate: "2026-12-06", lines: [{ itemId: iw.itemA.id, quantity: "10", unitCost: "120" }] });
    const p = j(await post(r2.id));
    expect(p.status).toBe("POSTED");
    const b = await balanceOf(iw.itemA.id);
    expect(b.quantity.toFixed(3)).toBe("20.000");
    expect(b.value.toFixed(2)).toBe("2200.00");
    expect(b.avgCost.toFixed(6)).toBe("110.000000");
  });

  it("receipt without supplier credits the configured opening account (contributed stock)", async () => {
    const r = await createReceipt({ warehouseId: iw.warehouseId, receiptDate: "2026-12-07", lines: [{ itemId: iw.itemB.id, quantity: "5", unitCost: "40" }] });
    const p = j(await post(r.id));
    expect(p.status).toBe("POSTED");
    expect(await entryLines(app, p.journalEntryId)).toEqual([
      ["1400", "200.00", "0.00"],
      ["3100", "0.00", "200.00"],
    ]);
    expect(await app.prisma.supplierOpenItem.count({ where: { tenantId: iw.tenantId, originId: r.id } })).toBe(0);
    // a control account cannot be used as the credit account
    const bad = await app.inject({ method: "POST", url: "/api/inventory/receipts", headers: auth(iw.invToken), payload: { warehouseId: iw.warehouseId, creditAccountCode: "2110", receiptDate: "2026-12-07", lines: [{ itemId: iw.itemB.id, quantity: "1", unitCost: "1" }] } });
    expect(bad.statusCode).toBe(400);
    expect(j(bad).error.code).toBe("INVALID_ACCOUNT");
  });

  it("validates warehouse, item and quantity", async () => {
    const noItem = await app.inject({ method: "POST", url: "/api/inventory/receipts", headers: auth(iw.invToken), payload: { warehouseId: iw.warehouseId, receiptDate: "2026-12-07", lines: [{ itemId: "nope", quantity: "1", unitCost: "1" }] } });
    expect(noItem.statusCode).toBe(400);
    const zero = await app.inject({ method: "POST", url: "/api/inventory/receipts", headers: auth(iw.invToken), payload: { warehouseId: iw.warehouseId, receiptDate: "2026-12-07", lines: [{ itemId: iw.itemA.id, quantity: "0", unitCost: "1" }] } });
    expect(zero.statusCode).toBe(400);
    const zeroValue = await app.inject({ method: "POST", url: "/api/inventory/receipts", headers: auth(iw.invToken), payload: { warehouseId: iw.warehouseId, receiptDate: "2026-12-07", lines: [{ itemId: iw.itemA.id, quantity: "1", unitCost: "0" }] } });
    expect(zeroValue.statusCode).toBe(400);
    expect(j(zeroValue).error.code).toBe("INVALID_AMOUNT");
  });
});

describe("supplier payments settle goods-receipt open items (PART 06 integration)", () => {
  it("a supplier payment is applied FIFO to the goods receipt and reverses cleanly", async () => {
    const pay = await app.inject({ method: "POST", url: "/api/finance/payments", headers: auth(iw.invToken), payload: { payeeType: "SUPPLIER", supplierId: iw.supplierId, amount: "500.00", method: "CASH", paymentDate: "2026-12-12" } });
    expect(pay.statusCode).toBe(201);
    const pp = j(pay);
    if (pp.status === "PENDING_APPROVAL") {
      const ap = await app.inject({ method: "POST", url: `/api/finance/payments/${pp.id}/approve`, headers: auth(iw.invToken2), payload: {} });
      expect(ap.statusCode).toBe(200);
    }
    const posted = await app.inject({ method: "POST", url: `/api/finance/payments/${pp.id}/post`, headers: auth(iw.invToken), payload: {} });
    expect(posted.statusCode).toBe(200);
    const alloc = j(posted).allocations;
    expect(alloc[0].targetType).toBe("STOCK_RECEIPT");
    expect(alloc[0].targetId).toBe(r1.id);
    expect(d2(alloc[0].amount)).toBe("500.00");
    const r1db = await app.prisma.stockReceipt.findUniqueOrThrow({ where: { id: r1.id } });
    expect(r1db.balance.toFixed(2)).toBe("640.00");
    const oi = await app.prisma.supplierOpenItem.findFirstOrThrow({ where: { tenantId: iw.tenantId, originType: "STOCK_RECEIPT", originId: r1.id } });
    expect(oi.openAmount.toFixed(2)).toBe("640.00");
    // paid receipts cannot be reversed
    const rev = await app.inject({ method: "POST", url: `/api/inventory/receipts/${r1.id}/reverse`, headers: auth(iw.invToken), payload: { reason: "supplier sent wrong parts" } });
    expect(rev.statusCode).toBe(409);
    expect(j(rev).error.code).toBe("RECEIPT_HAS_PAYMENTS");
    // reversing the payment restores the receipt balance
    const rp = await app.inject({ method: "POST", url: `/api/finance/payments/${pp.id}/reverse`, headers: auth(iw.invToken), payload: { reason: "wrong amount" } });
    expect(rp.statusCode).toBe(200);
    const r1after = await app.prisma.stockReceipt.findUniqueOrThrow({ where: { id: r1.id } });
    expect(r1after.balance.toFixed(2)).toBe("1140.00");
  });
});

describe("reversal", () => {
  it("reverses a receipt (stock and journal) and blocks it when the stock was issued", async () => {
    // R3: itemB +5 @ 40 -> on hand 10; reverse restores 5
    const r3 = await createReceipt({ warehouseId: iw.warehouseId, receiptDate: "2026-12-08", lines: [{ itemId: iw.itemB.id, quantity: "5", unitCost: "40" }] });
    const p3 = j(await post(r3.id));
    expect((await balanceOf(iw.itemB.id)).quantity.toFixed(3)).toBe("10.000");
    const net1400Before = await accountNet(app, iw.tenantId, "1400");
    const noReason = await app.inject({ method: "POST", url: `/api/inventory/receipts/${r3.id}/reverse`, headers: auth(iw.invToken), payload: {} });
    expect(noReason.statusCode).toBe(400);
    const rev = await app.inject({ method: "POST", url: `/api/inventory/receipts/${r3.id}/reverse`, headers: auth(iw.invToken), payload: { reason: "counted twice" } });
    expect(rev.statusCode).toBe(200);
    expect(j(rev).status).toBe("REVERSED");
    expect((await balanceOf(iw.itemB.id)).quantity.toFixed(3)).toBe("5.000");
    expect((await balanceOf(iw.itemB.id)).value.toFixed(2)).toBe("200.00");
    // the reversed receipt removes exactly its 200 value from the 1400 ledger (receipt + reversal net to zero)
    expect(await accountNet(app, iw.tenantId, "1400")).toBe(d2(Number(net1400Before) - 200));
    const revLines = await entryLines(app, j(rev).reversalEntryId);
    expect(revLines).toEqual([
      ["1400", "0.00", "200.00"],
      ["3100", "200.00", "0.00"],
    ]);
    const mv = await app.prisma.inventoryMovement.findMany({ where: { tenantId: iw.tenantId, documentId: r3.id } });
    expect(mv.map((m) => m.movementType).sort()).toEqual(["RECEIPT", "RECEIPT_REVERSAL"]);
    expect(p3.journalEntryId).toBeTruthy();

    // R4: itemB +10 @ 40 (on hand 15), then issue 12 -> reverse blocked
    const r4 = await createReceipt({ warehouseId: iw.warehouseId, receiptDate: "2026-12-09", lines: [{ itemId: iw.itemB.id, quantity: "10", unitCost: "40" }] });
    const p4 = j(await post(r4.id));
    expect(p4.status).toBe("POSTED");
    const iss = await app.inject({ method: "POST", url: "/api/inventory/issues", headers: auth(iw.invToken), payload: { warehouseId: iw.warehouseId, issueType: "TECHNICIAN", technicianId: iw.technicianId, issueDate: "2026-12-10", lines: [{ itemId: iw.itemB.id, quantity: "12" }] } });
    expect(iss.statusCode).toBe(201);
    const ip = await app.inject({ method: "POST", url: `/api/inventory/issues/${j(iss).id}/post`, headers: auth(iw.invToken), payload: {} });
    expect(ip.statusCode).toBe(200);
    expect((await balanceOf(iw.itemB.id)).quantity.toFixed(3)).toBe("3.000");
    const blocked = await app.inject({ method: "POST", url: `/api/inventory/receipts/${r4.id}/reverse`, headers: auth(iw.invToken), payload: { reason: "supplier error" } });
    expect(blocked.statusCode).toBe(409);
    expect(j(blocked).error.code).toBe("INSUFFICIENT_STOCK_TO_REVERSE");
  });
});

describe("approval (four-eyes)", () => {
  it("receipts at/above the threshold need a different approver", async () => {
    const put = await app.inject({ method: "PUT", url: "/api/settings/inventory", headers: auth(iw.invToken), payload: { receipts: { requireApproval: false, approvalThreshold: "1000.00" }, issues: { requireApproval: false, approvalThreshold: "0" }, valuation: { method: "WEIGHTED_AVERAGE" }, openingCreditAccount: "3100" } });
    expect(put.statusCode).toBe(200);
    const r = await createReceipt({ warehouseId: iw.warehouseId, receiptDate: "2026-12-11", lines: [{ itemId: itemC.id, quantity: "1", unitCost: "1500" }] });
    expect(r.approvalRequired).toBe(true);
    // posting before approval is refused
    const early = await post(r.id);
    expect(early.statusCode).toBe(409);
    await submit(r.id);
    const st = await app.prisma.stockReceipt.findUniqueOrThrow({ where: { id: r.id } });
    expect(st.status).toBe("PENDING_APPROVAL");
    const self = await app.inject({ method: "POST", url: `/api/inventory/receipts/${r.id}/approve`, headers: auth(iw.invToken), payload: {} });
    expect(self.statusCode).toBe(409);
    expect(j(self).error.code).toBe("FOUR_EYES_VIOLATION");
    const ok = await app.inject({ method: "POST", url: `/api/inventory/receipts/${r.id}/approve`, headers: auth(iw.invToken2), payload: {} });
    expect(ok.statusCode).toBe(200);
    const p = await post(r.id);
    expect(p.statusCode).toBe(200);
    expect(j(p).status).toBe("POSTED");
  });
});

describe("RBAC and tenant isolation", () => {
  it("viewer cannot create; storekeeper can create/post but not reverse or approve", async () => {
    const payload = { warehouseId: iw.warehouseId, receiptDate: "2026-12-12", lines: [{ itemId: iw.itemA.id, quantity: "1", unitCost: "110" }] };
    expect((await app.inject({ method: "GET", url: "/api/inventory/receipts", headers: auth(iw.invViewer) })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: "/api/inventory/receipts", headers: auth(iw.invViewer), payload })).statusCode).toBe(403);
    const made = await app.inject({ method: "POST", url: "/api/inventory/receipts", headers: auth(iw.invStore), payload });
    expect(made.statusCode).toBe(201);
    const posted = await post(j(made).id, iw.invStore);
    expect(posted.statusCode).toBe(200);
    const rev = await app.inject({ method: "POST", url: `/api/inventory/receipts/${j(made).id}/reverse`, headers: auth(iw.invStore), payload: { reason: "test" } });
    expect(rev.statusCode).toBe(403);
    const appr = await app.inject({ method: "POST", url: `/api/inventory/receipts/${r1.id}/approve`, headers: auth(iw.invStore), payload: {} });
    expect(appr.statusCode).toBe(403);
  });

  it("another tenant cannot see this tenant's receipts", async () => {
    const other = await createInventoryWorld(app);
    const list = j(await app.inject({ method: "GET", url: "/api/inventory/receipts", headers: auth(other.invToken) }));
    expect(list.items).toHaveLength(0);
    expect((await app.inject({ method: "GET", url: `/api/inventory/receipts/${r1.id}`, headers: auth(other.invToken) })).statusCode).toBe(404);
    const otherBal = j(await app.inject({ method: "GET", url: "/api/inventory/balances", headers: auth(other.invToken) }));
    expect(otherBal.items).toHaveLength(0);
  });
});

describe("seed idempotency", () => {
  it("posting-rule placeholders became ACTIVE and the valuation report totals the stock value", async () => {
    const rules = await app.prisma.postingRule.findMany({ where: { tenantId: iw.tenantId, code: { in: ["INVENTORY_RECEIPT", "INVENTORY_ISSUE", "INVENTORY_COGS"] } } });
    expect(rules).toHaveLength(3);
    for (const r of rules) expect(r.status).toBe("ACTIVE");
    const v = j(await app.inject({ method: "GET", url: "/api/inventory/valuation", headers: auth(iw.invToken) }));
    // 1400 ledger balance equals the valuation report total
    const net = new Prisma.Decimal(await accountNet(app, iw.tenantId, "1400"));
    expect(d2(v.totalValue)).toBe(net.toFixed(2));
    expect((await app.inject({ method: "GET", url: "/api/inventory/valuation", headers: auth(iw.invViewer) })).statusCode).toBe(200);
    expect((await makeQuotation(app, iw)).id).toBeTruthy(); // world still healthy
  });
});
