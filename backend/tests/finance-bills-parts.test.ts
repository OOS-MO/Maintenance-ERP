// ============================================================
// PART 08 - Supplier-bill PARTS lines capitalise into inventory:
// posting (Dr Inventory 1400 + Dr expense / Dr Input VAT / Cr AP),
// stock-in at unitCost = amount / qty, movement rows, valuation =
// 1400 ledger, void/reversal rules (stock must be on hand),
// posting-rule template upgrade, validation, RBAC, cross-tenant.
// ============================================================
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { Prisma } from "@prisma/client";
import { makeApp, auth } from "./helpers.js";
import { entryLines, accountNet, attach, d2 } from "./finance-helpers.js";
import { createInventoryWorld, type InventoryWorld } from "./inventory-helpers.js";
import { seedFinance } from "../src/finance-seed.js";

let app: FastifyInstance;
let iw: InventoryWorld;
const j = (r: { json: () => unknown }): any => r.json();

const billBody = (lines: unknown[], ref: string) => ({
  supplierId: iw.supplierId,
  supplierReference: ref,
  billDate: "2026-12-10",
  currency: "EGP",
  lines,
});

async function createBill(lines: unknown[], ref: string, token = iw.invToken) {
  const res = await app.inject({ method: "POST", url: "/api/finance/supplier-bills", headers: auth(token), payload: billBody(lines, ref) });
  expect(res.statusCode).toBe(201);
  return j(res);
}

async function submitPost(id: string, token = iw.invToken) {
  const sub = await app.inject({ method: "POST", url: `/api/finance/supplier-bills/${id}/submit`, headers: auth(token), payload: {} });
  expect(sub.statusCode).toBe(200);
  await attach(app, iw.tenantId, "SUPPLIER_BILL", id);
  const post = await app.inject({ method: "POST", url: `/api/finance/supplier-bills/${id}/post`, headers: auth(token), payload: {} });
  expect(post.statusCode).toBe(200);
  return j(post);
}

const balanceOf = (itemId: string, warehouseId = iw.warehouseId) =>
  app.prisma.stockBalance.findUnique({ where: { tenantId_itemId_warehouseId: { tenantId: iw.tenantId, itemId, warehouseId } } });

let postedBill: any;
let net1400Before: string;

beforeAll(async () => {
  app = await makeApp();
  iw = await createInventoryWorld(app);
});
afterAll(async () => { await app.close(); });

describe("PARTS bill lines capitalise into inventory", () => {
  it("rejects PARTS lines without item / warehouse / quantity and invalid references", async () => {
    const missing = await app.inject({ method: "POST", url: "/api/finance/supplier-bills", headers: auth(iw.invToken), payload: billBody([{ lineType: "PARTS", description: "Valves", amount: "100" }], "E-1") });
    expect(missing.statusCode).toBe(400);
    expect(j(missing).error.code).toBe("PARTS_LINE_REQUIRES_STOCK_DATA");
    const zeroQty = await app.inject({ method: "POST", url: "/api/finance/supplier-bills", headers: auth(iw.invToken), payload: billBody([{ lineType: "PARTS", description: "Valves", amount: "100", itemId: iw.itemA.id, warehouseId: iw.warehouseId, quantity: "0" }], "E-2") });
    expect(zeroQty.statusCode).toBe(400);
    expect(j(zeroQty).error.code).toBe("INVALID_QUANTITY");
    const badItem = await app.inject({ method: "POST", url: "/api/finance/supplier-bills", headers: auth(iw.invToken), payload: billBody([{ lineType: "PARTS", description: "Valves", amount: "100", itemId: "nope", warehouseId: iw.warehouseId, quantity: "2" }], "E-3") });
    expect(badItem.statusCode).toBe(400);
    expect(j(badItem).error.code).toBe("INVALID_REFERENCE");
    const badWh = await app.inject({ method: "POST", url: "/api/finance/supplier-bills", headers: auth(iw.invToken), payload: billBody([{ lineType: "PARTS", description: "Valves", amount: "100", itemId: iw.itemA.id, warehouseId: "nope", quantity: "2" }], "E-4") });
    expect(badWh.statusCode).toBe(400);
    expect(j(badWh).error.code).toBe("INVALID_REFERENCE");
    // inactive warehouse
    const wh = await app.prisma.warehouse.create({ data: { tenantId: iw.tenantId, code: "CLOSED", nameEn: "Closed warehouse", isActive: false } });
    const inactive = await app.inject({ method: "POST", url: "/api/finance/supplier-bills", headers: auth(iw.invToken), payload: billBody([{ lineType: "PARTS", description: "Valves", amount: "100", itemId: iw.itemA.id, warehouseId: wh.id, quantity: "2" }], "E-5") });
    expect(inactive.statusCode).toBe(409);
    expect(j(inactive).error.code).toBe("WAREHOUSE_INACTIVE");
    // inactive item
    const item = await app.prisma.inventoryItem.create({ data: { tenantId: iw.tenantId, code: "ITM-OFF", nameEn: "Discontinued", categoryId: (await app.prisma.itemCategory.findFirstOrThrow({ where: { tenantId: iw.tenantId } })).id, uomId: (await app.prisma.unitOfMeasure.findFirstOrThrow({ where: { tenantId: iw.tenantId } })).id, itemType: "SPARE_PART", status: "INACTIVE" } });
    const inactiveItem = await app.inject({ method: "POST", url: "/api/finance/supplier-bills", headers: auth(iw.invToken), payload: billBody([{ lineType: "PARTS", description: "Valves", amount: "100", itemId: item.id, warehouseId: iw.warehouseId, quantity: "2" }], "E-6") });
    expect(inactiveItem.statusCode).toBe(409);
    expect(j(inactiveItem).error.code).toBe("ITEM_INACTIVE");
  });

  it("posts a mixed bill: Dr Inventory 1400 (PARTS) + Dr 5390 (services) + Dr 1300 / Cr 2110, stock in at amount/qty", async () => {
    net1400Before = await accountNet(app, iw.tenantId, "1400");
    postedBill = await createBill(
      [
        { lineType: "PARTS", description: "Ball valves 10x", amount: "1000.00", taxRate: "14", itemId: iw.itemA.id, warehouseId: iw.warehouseId, quantity: "10" },
        { lineType: "SERVICES", description: "Calibration service", amount: "500.00" },
      ],
      "PB-1",
    );
    expect(postedBill.status).toBe("DRAFT");
    expect(d2(postedBill.subtotal)).toBe("1500.00");
    expect(d2(postedBill.taxTotal)).toBe("140.00");
    expect(d2(postedBill.total)).toBe("1640.00");
    const p = await submitPost(postedBill.id);
    expect(p.status).toBe("POSTED");
    expect(await entryLines(app, p.journalEntryId)).toEqual([
      ["1400", "1000.00", "0.00"],
      ["5390", "500.00", "0.00"],
      ["1300", "140.00", "0.00"],
      ["2110", "0.00", "1640.00"],
    ]);
    // stock balance: 10 units at 100 (= amount / qty)
    const b = await balanceOf(iw.itemA.id);
    expect(b!.quantity.toFixed(3)).toBe("10.000");
    expect(b!.value.toFixed(2)).toBe("1000.00");
    expect(b!.avgCost.toFixed(6)).toBe("100.000000");
    // movement row (RECEIPT, SUPPLIER_BILL document)
    const mv = await app.prisma.inventoryMovement.findMany({ where: { tenantId: iw.tenantId, documentId: postedBill.id } });
    expect(mv).toHaveLength(1);
    expect(mv[0].movementType).toBe("RECEIPT");
    expect(mv[0].documentType).toBe("SUPPLIER_BILL");
    expect(mv[0].value.toFixed(2)).toBe("1000.00");
    expect(mv[0].quantity.toFixed(3)).toBe("10.000");
    // valuation total equals the 1400 ledger balance
    const valuation = j(await app.inject({ method: "GET", url: "/api/inventory/valuation", headers: auth(iw.invToken) }));
    const net1400 = new Prisma.Decimal(await accountNet(app, iw.tenantId, "1400"));
    expect(d2(valuation.totalValue)).toBe(net1400.toFixed(2));
    expect(net1400.minus(new Prisma.Decimal(net1400Before)).toFixed(2)).toBe("1000.00");
    // line snapshot carries the derived unit cost
    const line = await app.prisma.supplierBillLine.findFirstOrThrow({ where: { tenantId: iw.tenantId, billId: postedBill.id, lineType: "PARTS" } });
    expect(line.unitCost!.toFixed(4)).toBe("100.0000");
    expect(line.itemId).toBe(iw.itemA.id);
    expect(line.warehouseId).toBe(iw.warehouseId);
    // posting twice is blocked
    const again = await app.inject({ method: "POST", url: `/api/finance/supplier-bills/${postedBill.id}/post`, headers: auth(iw.invToken), payload: {} });
    expect(again.statusCode).toBe(409);
  });

  it("does not touch stock for a services-only bill (old behaviour unchanged)", async () => {
    const b = await createBill([{ lineType: "SERVICES", description: "Inspection", amount: "300.00" }], "PB-2");
    const p = await submitPost(b.id);
    expect(await entryLines(app, p.journalEntryId)).toEqual([
      ["5390", "300.00", "0.00"],
      ["2110", "0.00", "300.00"],
    ]);
    expect(await app.prisma.inventoryMovement.count({ where: { tenantId: iw.tenantId, documentId: b.id } })).toBe(0);
  });

  it("voiding reverses the stock and the journal; blocked with 409 when the parts are no longer on hand", async () => {
    // issue the received stock first -> void must be blocked
    const iss = await app.inject({
      method: "POST",
      url: "/api/inventory/issues",
      headers: auth(iw.invToken),
      payload: { warehouseId: iw.warehouseId, issueType: "TECHNICIAN", technicianId: iw.technicianId, issueDate: "2026-12-11", lines: [{ itemId: iw.itemA.id, quantity: "10" }] },
    });
    expect(iss.statusCode).toBe(201);
    const ip = await app.inject({ method: "POST", url: `/api/inventory/issues/${j(iss).id}/post`, headers: auth(iw.invToken), payload: {} });
    expect(ip.statusCode).toBe(200);
    const blocked = await app.inject({ method: "POST", url: `/api/finance/supplier-bills/${postedBill.id}/void`, headers: auth(iw.invToken), payload: { reason: "wrong parts" } });
    expect(blocked.statusCode).toBe(409);
    expect(j(blocked).error.code).toBe("INSUFFICIENT_STOCK_TO_REVERSE");
    // put the stock back (issue reversal), then void the bill cleanly
    const rev = await app.inject({ method: "POST", url: `/api/inventory/issues/${j(iss).id}/reverse`, headers: auth(iw.invToken), payload: { reason: "goods return" } });
    expect(rev.statusCode).toBe(200);
    const voided = await app.inject({ method: "POST", url: `/api/finance/supplier-bills/${postedBill.id}/void`, headers: auth(iw.invToken), payload: { reason: "wrong parts" } });
    expect(voided.statusCode).toBe(200);
    expect(j(voided).status).toBe("REVERSED");
    const b = await balanceOf(iw.itemA.id);
    expect(b!.quantity.toFixed(3)).toBe("0.000");
    expect(b!.value.toFixed(2)).toBe("0.00");
    // bill + reversal net to zero on the 1400 ledger
    expect(await accountNet(app, iw.tenantId, "1400")).toBe(net1400Before);
    const mv = await app.prisma.inventoryMovement.findMany({ where: { tenantId: iw.tenantId, documentId: postedBill.id } });
    expect(mv.map((m) => m.movementType).sort()).toEqual(["RECEIPT", "RECEIPT_REVERSAL"]);
  });
});

describe("posting-rule template (seed)", () => {
  it("upgrades a tenant that still carries the PART 06 default SUPPLIER_BILL template and stays idempotent", async () => {
    const rule = await app.prisma.postingRule.findUniqueOrThrow({ where: { tenantId_code: { tenantId: iw.tenantId, code: "SUPPLIER_BILL" } } });
    const oldTemplate = {
      lines: [
        { side: "DEBIT", role: "EXPENSE", accountCode: "5390" },
        { side: "DEBIT", role: "INPUT_VAT", accountCode: "1300" },
        { side: "CREDIT", role: "AP", accountCode: "2110" },
      ],
    };
    // simulate a PART 06 deployment: rule is ACTIVE with the old default
    await app.prisma.postingRule.update({ where: { id: rule.id }, data: { template: oldTemplate as object } });
    await seedFinance(app.prisma, iw.tenantId);
    const upgraded = await app.prisma.postingRule.findUniqueOrThrow({ where: { id: rule.id } });
    const lines = ((upgraded.template as { lines: { side: string; role: string; accountCode: string }[] }).lines);
    expect(lines.some((l) => l.side === "DEBIT" && l.role === "INVENTORY" && l.accountCode === "1400")).toBe(true);
    // owner-customized templates are never overwritten
    await app.prisma.postingRule.update({ where: { id: rule.id }, data: { template: { lines: [{ side: "DEBIT", role: "EXPENSE", accountCode: "5330" }, { side: "DEBIT", role: "INPUT_VAT", accountCode: "1300" }, { side: "CREDIT", role: "AP", accountCode: "2110" }] } as object } });
    await seedFinance(app.prisma, iw.tenantId);
    const kept = await app.prisma.postingRule.findUniqueOrThrow({ where: { id: rule.id } });
    expect(((kept.template as { lines: { role: string }[] }).lines).some((l) => l.role === "INVENTORY")).toBe(false);
    // ...and posting a PARTS bill then fails with a clear error
    const b = await createBill([{ lineType: "PARTS", description: "V2", amount: "100", itemId: iw.itemA.id, warehouseId: iw.warehouseId, quantity: "1" }], "PB-3");
    const sub = await app.inject({ method: "POST", url: `/api/finance/supplier-bills/${b.id}/submit`, headers: auth(iw.invToken), payload: {} });
    expect(sub.statusCode).toBe(200);
    await attach(app, iw.tenantId, "SUPPLIER_BILL", b.id);
    const blocked = await app.inject({ method: "POST", url: `/api/finance/supplier-bills/${b.id}/post`, headers: auth(iw.invToken), payload: {} });
    expect(blocked.statusCode).toBe(409);
    expect(j(blocked).error.code).toBe("POSTING_RULE_INVALID");
    // restore the shipped default for the remaining tests
    const fresh = await app.prisma.postingRule.findUniqueOrThrow({ where: { tenantId_code: { tenantId: iw.tenantId, code: "SUPPLIER_BILL" } } });
    await app.prisma.postingRule.update({
      where: { id: fresh.id },
      data: {
        template: {
          lines: [
            { side: "DEBIT", role: "INVENTORY", accountCode: "1400" },
            { side: "DEBIT", role: "EXPENSE", accountCode: "5390" },
            { side: "DEBIT", role: "INPUT_VAT", accountCode: "1300" },
            { side: "CREDIT", role: "AP", accountCode: "2110" },
          ],
        } as object,
      },
    });
  });
});

describe("RBAC and tenant isolation", () => {
  it("finance viewer cannot create or post bills with PARTS lines", async () => {
    const line = { lineType: "PARTS", description: "V3", amount: "100", itemId: iw.itemA.id, warehouseId: iw.warehouseId, quantity: "1" };
    const created = await app.inject({ method: "POST", url: "/api/finance/supplier-bills", headers: auth(iw.tokenViewer), payload: billBody([line], "RBAC-1") });
    expect(created.statusCode).toBe(403);
    // view-only inventory user (no finance permissions) is rejected too
    const invOnly = await app.inject({ method: "GET", url: "/api/finance/supplier-bills", headers: auth(iw.invViewer) });
    expect(invOnly.statusCode).toBe(403);
  });

  it("another tenant cannot see this tenant's bills or movements", async () => {
    const other = await createInventoryWorld(app);
    const list = j(await app.inject({ method: "GET", url: "/api/finance/supplier-bills", headers: auth(other.invToken) }));
    expect(list.items).toHaveLength(0);
    expect((await app.inject({ method: "GET", url: `/api/finance/supplier-bills/${postedBill.id}`, headers: auth(other.invToken) })).statusCode).toBe(404);
    expect(await app.prisma.inventoryMovement.count({ where: { tenantId: other.tenantId, documentId: postedBill.id } })).toBe(0);
    // the other tenant CAN post its own PARTS bill (isolated world)
    const own = await app.inject({
      method: "POST",
      url: "/api/finance/supplier-bills",
      headers: auth(other.invToken),
      payload: { supplierId: other.supplierId, supplierReference: "ISO-1", billDate: "2026-12-12", lines: [{ lineType: "PARTS", description: "Iso part", amount: "50", itemId: other.itemA.id, warehouseId: other.warehouseId, quantity: "5" }] },
    });
    expect(own.statusCode).toBe(201);
  });
});
