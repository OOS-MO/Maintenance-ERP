// ============================================================
// PART 09 - Stock transfers: stock moves between warehouses of the
// same company at the current weighted average with NO journal
// entries, four-eyes posting (poster != creator), reversal while the
// destination still holds the stock, insufficient-stock guards,
// validation, RBAC, cross-tenant isolation and the standing
// invariant: 1400 ledger = stock valuation after every step.
// ============================================================
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { Prisma } from "@prisma/client";
import { makeApp, auth } from "./helpers.js";
import { accountNet, d2 } from "./finance-helpers.js";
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

async function createTransfer(lines: { itemId: string; quantity: string }[], token = iw.invToken, extra: Record<string, unknown> = {}) {
  const res = await app.inject({
    method: "POST",
    url: "/api/inventory/transfers",
    headers: auth(token),
    payload: { fromWarehouseId: iw.warehouseId, toWarehouseId: iw.warehouse2Id, transferDate: "2026-12-15", lines, ...extra },
  });
  expect(res.statusCode).toBe(201);
  return j(res);
}

async function postTransfer(id: string, token = iw.invToken2) {
  return app.inject({ method: "POST", url: `/api/inventory/transfers/${id}/post`, headers: auth(token), payload: {} });
}

const balanceOf = (itemId: string, warehouseId: string) =>
  app.prisma.stockBalance.findUnique({ where: { tenantId_itemId_warehouseId: { tenantId: iw.tenantId, itemId, warehouseId } } });

/** The standing invariant: net of the 1400 ledger = stock valuation. */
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
  await receipt(iw.itemB.id, "3", "33.3333", "2026-12-01"); // value 100.00
});
afterAll(async () => { await app.close(); });

describe("transfer posting", () => {
  it("moves stock at the current weighted average without any journal entry", async () => {
    const t = await createTransfer([{ itemId: iw.itemA.id, quantity: "5" }, { itemId: iw.itemB.id, quantity: "1" }]);
    expect(t.status).toBe("DRAFT");
    expect(t.transferNumber).toMatch(/^TRF-/);

    // four-eyes: the creator cannot post their own transfer
    const self = await postTransfer(t.id, iw.invToken);
    expect(self.statusCode).toBe(409);
    expect(j(self).error.code).toBe("FOUR_EYES_VIOLATION");

    const p = await postTransfer(t.id);
    expect(p.statusCode).toBe(200);
    const pt = j(p);
    expect(pt.status).toBe("POSTED");

    // source: 15 itemA @ avg 110 => 1650; 2 itemB => 66.67
    const a1 = await balanceOf(iw.itemA.id, iw.warehouseId);
    expect(a1!.quantity.toFixed(3)).toBe("15.000");
    expect(a1!.value.toFixed(2)).toBe("1650.00");
    expect(a1!.avgCost.toFixed(6)).toBe("110.000000");
    const b1 = await balanceOf(iw.itemB.id, iw.warehouseId);
    expect(b1!.quantity.toFixed(3)).toBe("2.000");
    expect(b1!.value.toFixed(2)).toBe("66.67");

    // destination: 5 @ 550 (avg 110), 1 @ 33.33
    const a2 = await balanceOf(iw.itemA.id, iw.warehouse2Id);
    expect(a2!.quantity.toFixed(3)).toBe("5.000");
    expect(a2!.value.toFixed(2)).toBe("550.00");
    const b2 = await balanceOf(iw.itemB.id, iw.warehouse2Id);
    expect(b2!.quantity.toFixed(3)).toBe("1.000");
    expect(b2!.value.toFixed(2)).toBe("33.33");

    // transfer lines carry the weighted-average cost
    const lines = await app.prisma.stockTransferLine.findMany({ where: { transferId: t.id }, orderBy: { sortOrder: "asc" } });
    expect(lines[0].unitCost.toFixed(6)).toBe("110.000000");
    expect(lines[0].costAmount.toFixed(2)).toBe("550.00");
    expect(lines[1].costAmount.toFixed(2)).toBe("33.33");

    // movement ledger: TRANSFER_OUT at source, TRANSFER_IN at destination
    const outs = await app.prisma.inventoryMovement.findMany({ where: { tenantId: iw.tenantId, documentType: "STOCK_TRANSFER", documentId: t.id, movementType: "TRANSFER_OUT" }, orderBy: { lineId: "asc" } });
    const ins = await app.prisma.inventoryMovement.findMany({ where: { tenantId: iw.tenantId, documentType: "STOCK_TRANSFER", documentId: t.id, movementType: "TRANSFER_IN" }, orderBy: { lineId: "asc" } });
    expect(outs).toHaveLength(2);
    expect(ins).toHaveLength(2);
    expect(outs.every((m) => m.warehouseId === iw.warehouseId)).toBe(true);
    expect(ins.every((m) => m.warehouseId === iw.warehouse2Id)).toBe(true);
    const outValues = outs.map((m) => m.value.toFixed(2)).sort();
    const inValues = ins.map((m) => m.value.toFixed(2)).sort();
    expect(outValues).toEqual(["-33.33", "-550.00"].sort());
    expect(inValues).toEqual(["33.33", "550.00"].sort());

    // NO journal entries for transfers (same company, value unchanged)
    expect(await app.prisma.journalEntry.count({ where: { tenantId: iw.tenantId, sourceNumber: { startsWith: "TRF-" } } })).toBe(0);

    await expectValuationEqualsLedger();
    expect((await postTransfer(t.id)).statusCode).toBe(409); // already posted
  });

  it("rejects insufficient stock at the source", async () => {
    const t = await createTransfer([{ itemId: iw.itemA.id, quantity: "100" }]);
    const p = await postTransfer(t.id);
    expect(p.statusCode).toBe(409);
    expect(j(p).error.code).toBe("INSUFFICIENT_STOCK");
    // nothing moved
    const a1 = await balanceOf(iw.itemA.id, iw.warehouseId);
    expect(a1!.quantity.toFixed(3)).toBe("15.000");
    expect(await app.prisma.stockTransfer.findUniqueOrThrow({ where: { id: t.id } })).toMatchObject({ status: "DRAFT" });
  });

  it("validates warehouses and lines", async () => {
    const same = await app.inject({ method: "POST", url: "/api/inventory/transfers", headers: auth(iw.invToken), payload: { fromWarehouseId: iw.warehouseId, toWarehouseId: iw.warehouseId, transferDate: "2026-12-15", lines: [{ itemId: iw.itemA.id, quantity: "1" }] } });
    expect(same.statusCode).toBe(400);
    expect(j(same).error.code).toBe("SAME_WAREHOUSE");
    const zero = await app.inject({ method: "POST", url: "/api/inventory/transfers", headers: auth(iw.invToken), payload: { fromWarehouseId: iw.warehouseId, toWarehouseId: iw.warehouse2Id, transferDate: "2026-12-15", lines: [{ itemId: iw.itemA.id, quantity: "0" }] } });
    expect(zero.statusCode).toBe(400);
    const ghost = await app.inject({ method: "POST", url: "/api/inventory/transfers", headers: auth(iw.invToken), payload: { fromWarehouseId: "nope", toWarehouseId: iw.warehouse2Id, transferDate: "2026-12-15", lines: [{ itemId: iw.itemA.id, quantity: "1" }] } });
    expect(ghost.statusCode).toBe(400);
    expect(j(ghost).error.code).toBe("INVALID_REFERENCE");
    // inactive warehouse rejected
    const wh3 = await app.prisma.warehouse.create({ data: { tenantId: iw.tenantId, code: "CLOSED", nameEn: "Closed Warehouse", isActive: false } });
    const inact = await app.inject({ method: "POST", url: "/api/inventory/transfers", headers: auth(iw.invToken), payload: { fromWarehouseId: iw.warehouseId, toWarehouseId: wh3.id, transferDate: "2026-12-15", lines: [{ itemId: iw.itemA.id, quantity: "1" }] } });
    expect(inact.statusCode).toBe(409);
    expect(j(inact).error.code).toBe("WAREHOUSE_INACTIVE");
  });
});

describe("transfer reversal", () => {
  it("puts the stock back at the transferred value", async () => {
    const t = await createTransfer([{ itemId: iw.itemA.id, quantity: "5" }]);
    const p = await postTransfer(t.id);
    expect(p.statusCode).toBe(200);

    const noReason = await app.inject({ method: "POST", url: `/api/inventory/transfers/${t.id}/reverse`, headers: auth(iw.invToken), payload: {} });
    expect(noReason.statusCode).toBe(400);

    const rev = await app.inject({ method: "POST", url: `/api/inventory/transfers/${t.id}/reverse`, headers: auth(iw.invToken), payload: { reason: "Wrong destination" } });
    expect(rev.statusCode).toBe(200);
    const rt = j(rev);
    expect(rt.status).toBe("REVERSED");
    expect(rt.reversalReason).toBe("Wrong destination");

    // stock is back at the source at the transferred value (SECOND keeps
    // the 5 units moved by the first test)
    const a1 = await balanceOf(iw.itemA.id, iw.warehouseId);
    expect(a1!.quantity.toFixed(3)).toBe("15.000");
    expect(a1!.value.toFixed(2)).toBe("1650.00");
    const a2 = await balanceOf(iw.itemA.id, iw.warehouse2Id);
    expect(a2!.quantity.toFixed(3)).toBe("5.000");
    expect(a2!.value.toFixed(2)).toBe("550.00");

    // reversal movements are recorded
    const revs = await app.prisma.inventoryMovement.count({ where: { tenantId: iw.tenantId, documentId: t.id, movementType: { in: ["TRANSFER_OUT_REVERSAL", "TRANSFER_IN_REVERSAL"] } } });
    expect(revs).toBe(2);
    expect(await app.prisma.journalEntry.count({ where: { tenantId: iw.tenantId, sourceNumber: { startsWith: "TRF-" } } })).toBe(0);
    await expectValuationEqualsLedger();
  });

  it("is blocked when the destination stock was already issued", async () => {
    const t = await createTransfer([{ itemId: iw.itemA.id, quantity: "3" }]);
    expect((await postTransfer(t.id)).statusCode).toBe(200);
    // consume almost all the transferred stock at the destination
    const issue = j(await app.inject({ method: "POST", url: "/api/inventory/issues", headers: auth(iw.invToken), payload: issueBody(iw, [{ itemId: iw.itemA.id, quantity: "6" }], { warehouseId: iw.warehouse2Id, issueDate: "2026-12-16" }) }));
    const posted = await app.inject({ method: "POST", url: `/api/inventory/issues/${issue.id}/post`, headers: auth(iw.invToken), payload: {} });
    expect(posted.statusCode).toBe(200);

    const rev = await app.inject({ method: "POST", url: `/api/inventory/transfers/${t.id}/reverse`, headers: auth(iw.invToken), payload: { reason: "try" } });
    expect(rev.statusCode).toBe(409);
    expect(j(rev).error.code).toBe("INSUFFICIENT_STOCK_TO_REVERSE");
  });
});

describe("RBAC and tenant isolation", () => {
  it("viewer cannot create/post; storekeepers can create and post each other's transfers but not reverse", async () => {
    const payload = { fromWarehouseId: iw.warehouseId, toWarehouseId: iw.warehouse2Id, transferDate: "2026-12-17", lines: [{ itemId: iw.itemA.id, quantity: "1" }] };
    expect((await app.inject({ method: "POST", url: "/api/inventory/transfers", headers: auth(iw.invViewer), payload })).statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url: "/api/inventory/transfers", headers: auth(iw.invViewer) })).statusCode).toBe(200);
    // storekeeper 1 creates, storekeeper 2 posts (four-eyes across the desk)
    const made = await app.inject({ method: "POST", url: "/api/inventory/transfers", headers: auth(iw.invStore), payload });
    expect(made.statusCode).toBe(201);
    const selfPost = await postTransfer(j(made).id, iw.invStore);
    expect(selfPost.statusCode).toBe(409);
    expect(j(selfPost).error.code).toBe("FOUR_EYES_VIOLATION");
    expect((await postTransfer(j(made).id, iw.invStore2)).statusCode).toBe(200);
    // storekeepers cannot reverse
    const rev = await app.inject({ method: "POST", url: `/api/inventory/transfers/${j(made).id}/reverse`, headers: auth(iw.invStore), payload: { reason: "no rights" } });
    expect(rev.statusCode).toBe(403);
  });

  it("another tenant cannot see this tenant's transfers", async () => {
    const other = await createInventoryWorld(app);
    const list = j(await app.inject({ method: "GET", url: "/api/inventory/transfers", headers: auth(other.invToken) }));
    expect(list.items).toHaveLength(0);
    const mine = j(await app.inject({ method: "GET", url: "/api/inventory/transfers", headers: auth(iw.invToken) }));
    const anyId = mine.items[0].id;
    expect((await app.inject({ method: "GET", url: `/api/inventory/transfers/${anyId}`, headers: auth(other.invToken) })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: `/api/inventory/transfers/${anyId}/reverse`, headers: auth(other.invToken), payload: { reason: "cross tenant" } })).statusCode).toBe(404);
  });
});
