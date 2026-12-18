// ============================================================
// PART 06 - Customer receipts: FIFO allocation, overpayment ->
// advance, technician-collected clearing, manual allocation,
// reversal, RBAC.
// ============================================================
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeApp, auth } from "./helpers.js";
import { createFinanceWorld, makeQuotation, entryLines, accountNet, d2, type FinanceWorld } from "./finance-helpers.js";

let app: FastifyInstance;
let fw: FinanceWorld;
let invA: any; // 1140 total, due 2026-12-05
let invB: any; // 570 total, due 2026-12-10

const allocAmts = (a: { invoiceNumber: string; amount: string }[]) => a.map((x) => ({ invoiceNumber: x.invoiceNumber, amount: d2(x.amount) }));
const j = (r: { json: () => unknown }): any => r.json();

async function issue(net: string, dueDate: string, taxRate?: string | null) {
  const q = await makeQuotation(app, fw, taxRate === null ? { net, taxRate: null } : { net });
  const inv = j(await app.inject({ method: "POST", url: "/api/finance/invoices", headers: auth(fw.token), payload: { quotationId: q.id, dueDate } }));
  const issued = await app.inject({ method: "POST", url: `/api/finance/invoices/${inv.id}/issue`, headers: auth(fw.token), payload: { issueDate: "2026-12-01" } });
  expect(issued.statusCode).toBe(200);
  return inv;
}

beforeAll(async () => {
  app = await makeApp();
  fw = await createFinanceWorld(app);
  // created later-due first to prove FIFO is by DUE DATE, not creation
  invB = await issue("500", "2026-12-10");
  invA = await issue("1000", "2026-12-05");
});
afterAll(async () => { await app.close(); });

describe("receipt posting", () => {
  it("allocates FIFO by due date and posts Dr Cash / Cr AR", async () => {
    const rc = await app.inject({ method: "POST", url: "/api/finance/receipts", headers: auth(fw.token), payload: { customerId: fw.customerId, collectedBy: "COMPANY", method: "CASH", amount: "1500.00", receiptDate: "2026-12-10" } });
    expect(rc.statusCode).toBe(201);
    expect(j(rc).status).toBe("DRAFT");
    const post = await app.inject({ method: "POST", url: `/api/finance/receipts/${j(rc).id}/post`, headers: auth(fw.token), payload: {} });
    expect(post.statusCode).toBe(200);
    const p = j(post);
    expect(p.status).toBe("POSTED");
    expect(allocAmts(p.allocations)).toEqual([
      { invoiceNumber: invA.invoiceNumber, amount: "1140.00" },
      { invoiceNumber: invB.invoiceNumber, amount: "360.00" },
    ]);
    expect(d2(p.advanceAmount)).toBe("0.00");
    const a = await app.prisma.customerInvoice.findUniqueOrThrow({ where: { id: invA.id } });
    const b = await app.prisma.customerInvoice.findUniqueOrThrow({ where: { id: invB.id } });
    expect(a.status).toBe("PAID");
    expect(b.status).toBe("PARTIALLY_PAID");
    expect(d2(b.balance.toFixed(2))).toBe("210.00");
    expect(await entryLines(app, p.journalEntryId)).toEqual([
      ["1101", "1500.00", "0.00"],
      ["1200", "0.00", "1500.00"],
    ]);
    // posting twice is blocked
    const again = await app.inject({ method: "POST", url: `/api/finance/receipts/${p.id}/post`, headers: auth(fw.token), payload: {} });
    expect(again.statusCode).toBe(409);
  });

  it("overpayment becomes a customer advance (Cr 2300)", async () => {
    const rc = j(await app.inject({ method: "POST", url: "/api/finance/receipts", headers: auth(fw.token), payload: { customerId: fw.customerId, collectedBy: "COMPANY", method: "BANK", amount: "300.00", reference: "TRF-1" } }));
    const p = j(await app.inject({ method: "POST", url: `/api/finance/receipts/${rc.id}/post`, headers: auth(fw.token), payload: {} }));
    expect(allocAmts(p.allocations)).toEqual([{ invoiceNumber: invB.invoiceNumber, amount: "210.00" }]);
    expect(d2(p.advanceAmount)).toBe("90.00");
    const lines = await entryLines(app, p.journalEntryId);
    expect(lines).toContainEqual(["1110", "300.00", "0.00"]);
    expect(lines).toContainEqual(["1200", "0.00", "210.00"]);
    expect(lines).toContainEqual(["2300", "0.00", "90.00"]);
    const adv = await app.inject({ method: "GET", url: `/api/finance/customers/${fw.customerId}/advances`, headers: auth(fw.token) });
    expect(adv.statusCode).toBe(200);
    expect(j(adv)).toHaveLength(1);
    expect(d2(j(adv)[0].remaining)).toBe("90.00");
  });

  it("technician-collected cash debits the technician clearing account 1150", async () => {
    const newInv = await issue("400", "2026-12-20");
    const bad = await app.inject({ method: "POST", url: "/api/finance/receipts", headers: auth(fw.token), payload: { customerId: fw.customerId, collectedBy: "TECHNICIAN", technicianId: fw.technicianId, method: "BANK", amount: "100.00" } });
    expect(bad.statusCode).toBe(400);
    expect(j(bad).error.code).toBe("TECHNICIAN_METHOD");
    const missing = await app.inject({ method: "POST", url: "/api/finance/receipts", headers: auth(fw.token), payload: { customerId: fw.customerId, collectedBy: "TECHNICIAN", method: "CASH", amount: "100.00" } });
    expect(missing.statusCode).toBe(400);
    const before1150 = Number(await accountNet(app, fw.tenantId, "1150"));
    const rc = j(await app.inject({ method: "POST", url: "/api/finance/receipts", headers: auth(fw.token), payload: { customerId: fw.customerId, collectedBy: "TECHNICIAN", technicianId: fw.technicianId, method: "CASH", amount: "400.00" } }));
    const p = j(await app.inject({ method: "POST", url: `/api/finance/receipts/${rc.id}/post`, headers: auth(fw.token), payload: {} }));
    expect(allocAmts(p.allocations)).toEqual([{ invoiceNumber: newInv.invoiceNumber, amount: "400.00" }]);
    expect(await entryLines(app, p.journalEntryId)).toEqual([
      ["1150", "400.00", "0.00"],
      ["1200", "0.00", "400.00"],
    ]);
    expect(Number(await accountNet(app, fw.tenantId, "1150")) - before1150).toBe(400);
  });
});

describe("manual allocation and limits", () => {
  let open: any;
  beforeAll(async () => { open = await issue("600", "2026-12-25", null); });

  it("manual allocation is rejected without receipts.allocate.override", async () => {
    const res = await app.inject({ method: "POST", url: "/api/finance/receipts", headers: auth(fw.tokenOfficer), payload: { customerId: fw.customerId, collectedBy: "COMPANY", method: "CASH", amount: "50.00", allocations: [{ invoiceId: open.id, amount: "50.00" }] } });
    expect(res.statusCode).toBe(403);
  });

  it("manual allocation to a specific invoice with the override permission", async () => {
    const rc = j(await app.inject({ method: "POST", url: "/api/finance/receipts", headers: auth(fw.token), payload: { customerId: fw.customerId, collectedBy: "COMPANY", method: "CASH", amount: "100.00", allocations: [{ invoiceId: open.id, amount: "100.00" }] } }));
    expect(rc.manualAllocation).toBe(true);
    const p = j(await app.inject({ method: "POST", url: `/api/finance/receipts/${rc.id}/post`, headers: auth(fw.token), payload: {} }));
    expect(allocAmts(p.allocations)).toEqual([{ invoiceNumber: open.invoiceNumber, amount: "100.00" }]);
    const inv = await app.prisma.customerInvoice.findUniqueOrThrow({ where: { id: open.id } });
    expect(d2(inv.balance.toFixed(2))).toBe("500.00");
  });

  it("blocks allocations above the invoice balance and above the receipt amount", async () => {
    const over = await app.inject({ method: "POST", url: "/api/finance/receipts", headers: auth(fw.token), payload: { customerId: fw.customerId, collectedBy: "COMPANY", method: "CASH", amount: "999.00", allocations: [{ invoiceId: open.id, amount: "999.00" }] } });
    expect(over.statusCode).toBe(409);
    expect(j(over).error.code).toBe("OVER_ALLOCATION");
    const more = await app.inject({ method: "POST", url: "/api/finance/receipts", headers: auth(fw.token), payload: { customerId: fw.customerId, collectedBy: "COMPANY", method: "CASH", amount: "50.00", allocations: [{ invoiceId: open.id, amount: "60.00" }] } });
    expect(more.statusCode).toBe(409);
  });

  it("receipt reversal restores invoice balances and posts a reversal", async () => {
    const rc = j(await app.inject({ method: "POST", url: "/api/finance/receipts", headers: auth(fw.token), payload: { customerId: fw.customerId, collectedBy: "COMPANY", method: "CASH", amount: "200.00", allocations: [{ invoiceId: open.id, amount: "200.00" }] } }));
    const p = j(await app.inject({ method: "POST", url: `/api/finance/receipts/${rc.id}/post`, headers: auth(fw.token), payload: {} }));
    expect(d2((await app.prisma.customerInvoice.findUniqueOrThrow({ where: { id: open.id } })).balance.toFixed(2))).toBe("300.00");
    const rev = await app.inject({ method: "POST", url: `/api/finance/receipts/${p.id}/reverse`, headers: auth(fw.token), payload: { reason: "cheque bounced" } });
    expect(rev.statusCode).toBe(200);
    expect(j(rev).status).toBe("REVERSED");
    const inv = await app.prisma.customerInvoice.findUniqueOrThrow({ where: { id: open.id } });
    expect(d2(inv.balance.toFixed(2))).toBe("500.00");
    expect(inv.status).toBe("PARTIALLY_PAID");
    const oi = await app.prisma.customerOpenItem.findFirstOrThrow({ where: { tenantId: fw.tenantId, originType: "CUSTOMER_INVOICE", originId: open.id } });
    expect(d2(oi.openAmount.toFixed(2))).toBe("500.00");
    expect(oi.status).toBe("OPEN");
  });

  it("RBAC: officer can create/post receipts, viewer cannot", async () => {
    const ok = await app.inject({ method: "POST", url: "/api/finance/receipts", headers: auth(fw.tokenOfficer), payload: { customerId: fw.customerId, collectedBy: "COMPANY", method: "CASH", amount: "10.00" } });
    expect(ok.statusCode).toBe(201);
    const no = await app.inject({ method: "POST", url: "/api/finance/receipts", headers: auth(fw.tokenViewer), payload: { customerId: fw.customerId, collectedBy: "COMPANY", method: "CASH", amount: "10.00" } });
    expect(no.statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url: "/api/finance/receipts", headers: auth(fw.tokenViewer) })).statusCode).toBe(200);
  });
});
