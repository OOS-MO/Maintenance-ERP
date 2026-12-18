// ============================================================
// PART 06 - Supplier bills, outgoing payments, expenses.
// Duplicate supplier references, attachment rule, four-eyes +
// approval threshold, FIFO settlement of AP items, posting lines,
// void/reverse and reconciliation.
// ============================================================
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeApp, auth } from "./helpers.js";
import { createFinanceWorld, entryLines, accountNet, attach, makeFile, d2, type FinanceWorld } from "./finance-helpers.js";

let app: FastifyInstance;
let fw: FinanceWorld;
let bill: any;

const j = (r: { json: () => unknown }): any => r.json();
const BILL = {
  supplierId: "",
  supplierReference: "ACME-001",
  billDate: "2026-12-01",
  currency: "EGP",
  lines: [{ lineType: "EXPENSE", expenseAccountCode: "5390", description: "Copper pipes", amount: "1000.00", taxRate: "14" }],
};

beforeAll(async () => {
  app = await makeApp();
  fw = await createFinanceWorld(app);
  BILL.supplierId = fw.supplierId;
});
afterAll(async () => { await app.close(); });

describe("supplier bills", () => {
  it("creates a DRAFT with computed VAT and the payment-terms due date; blocks duplicate supplier reference", async () => {
    const res = await app.inject({ method: "POST", url: "/api/finance/supplier-bills", headers: auth(fw.token), payload: BILL });
    expect(res.statusCode).toBe(201);
    bill = j(res);
    expect(bill.status).toBe("DRAFT");
    expect(bill.billNumber).toMatch(/^SB-/);
    expect(d2(bill.subtotal)).toBe("1000.00");
    expect(d2(bill.taxTotal)).toBe("140.00");
    expect(d2(bill.total)).toBe("1140.00");
    expect(bill.dueDate.slice(0, 10)).toBe("2026-12-31"); // NET_30
    const dup = await app.inject({ method: "POST", url: "/api/finance/supplier-bills", headers: auth(fw.token), payload: BILL });
    expect(dup.statusCode).toBe(409);
    expect(j(dup).error.code).toBe("DUPLICATE_SUPPLIER_REFERENCE");
    const badAcct = await app.inject({ method: "POST", url: "/api/finance/supplier-bills", headers: auth(fw.token), payload: { ...BILL, supplierReference: "ACME-002", lines: [{ lineType: "EXPENSE", expenseAccountCode: "1101", description: "x", amount: "10" }] } });
    expect(badAcct.statusCode).toBe(400);
    expect(j(badAcct).error.code).toBe("INVALID_ACCOUNT");
  });

  it("requires an attachment before posting (default setting) and then posts Dr expense / Dr input VAT / Cr AP", async () => {
    const sub = await app.inject({ method: "POST", url: `/api/finance/supplier-bills/${bill.id}/submit`, headers: auth(fw.token), payload: {} });
    expect(sub.statusCode).toBe(200);
    expect(j(sub).status).toBe("APPROVED"); // approval not required by default
    const blocked = await app.inject({ method: "POST", url: `/api/finance/supplier-bills/${bill.id}/post`, headers: auth(fw.token), payload: {} });
    expect(blocked.statusCode).toBe(409);
    expect(j(blocked).error.code).toBe("ATTACHMENT_REQUIRED");
    await attach(app, fw.tenantId, "SUPPLIER_BILL", bill.id);
    const res = await app.inject({ method: "POST", url: `/api/finance/supplier-bills/${bill.id}/post`, headers: auth(fw.token), payload: {} });
    expect(res.statusCode).toBe(200);
    const p = j(res);
    expect(p.status).toBe("POSTED");
    expect(d2(p.balance)).toBe("1140.00");
    const row = await app.prisma.supplierBill.findUniqueOrThrow({ where: { id: bill.id } });
    expect(await entryLines(app, row.journalEntryId)).toEqual([
      ["5390", "1000.00", "0.00"],
      ["1300", "140.00", "0.00"],
      ["2110", "0.00", "1140.00"],
    ]);
    expect(d2(Math.abs(Number(await accountNet(app, fw.tenantId, "2110"))))).toBe("1140.00");
  });

  it("viewer cannot create bills", async () => {
    const res = await app.inject({ method: "POST", url: "/api/finance/supplier-bills", headers: auth(fw.tokenViewer), payload: { ...BILL, supplierReference: "X-1" } });
    expect(res.statusCode).toBe(403);
  });
});

describe("payments", () => {
  let small: any;
  it("a payment below the threshold is APPROVED and settles AP items FIFO", async () => {
    const res = await app.inject({ method: "POST", url: "/api/finance/payments", headers: auth(fw.token), payload: { payeeType: "SUPPLIER", supplierId: fw.supplierId, amount: "1000.00", method: "CASH", paymentDate: "2026-12-10" } });
    expect(res.statusCode).toBe(201);
    small = j(res);
    expect(small.status).toBe("APPROVED");
    const post = await app.inject({ method: "POST", url: `/api/finance/payments/${small.id}/post`, headers: auth(fw.token), payload: {} });
    expect(post.statusCode).toBe(200);
    const p = j(post);
    expect(p.status).toBe("POSTED");
    expect(p.allocations).toHaveLength(1);
    expect(p.allocations[0].targetType).toBe("SUPPLIER_BILL");
    expect(p.allocations[0].targetId).toBe(bill.id);
    expect(d2(p.allocations[0].amount)).toBe("1000.00");
    expect(await entryLines(app, p.journalEntryId)).toEqual([
      ["2110", "1000.00", "0.00"],
      ["1101", "0.00", "1000.00"],
    ]);
    const b = await app.prisma.supplierBill.findUniqueOrThrow({ where: { id: bill.id } });
    expect(d2(b.balance.toFixed(2))).toBe("140.00");
    expect(d2(b.amountPaid.toFixed(2))).toBe("1000.00");
    const oi = await app.prisma.supplierOpenItem.findFirstOrThrow({ where: { tenantId: fw.tenantId, originType: "SUPPLIER_BILL", originId: bill.id } });
    expect(d2(oi.openAmount.toFixed(2))).toBe("140.00");
  });

  it("a payment at/above the threshold needs another user's approval (four-eyes)", async () => {
    const res = await app.inject({ method: "POST", url: "/api/finance/payments", headers: auth(fw.token), payload: { payeeType: "SUPPLIER", supplierId: fw.supplierId, amount: "5000.00", method: "BANK" } });
    expect(res.statusCode).toBe(201);
    const p = j(res);
    expect(p.status).toBe("PENDING_APPROVAL");
    expect(p.approvalRequired).toBe(true);
    const pending = await app.inject({ method: "GET", url: "/api/finance/payments/pending", headers: auth(fw.token2) });
    expect(j(pending).items.map((x: { id: string }) => x.id)).toContain(p.id);
    const postEarly = await app.inject({ method: "POST", url: `/api/finance/payments/${p.id}/post`, headers: auth(fw.token), payload: {} });
    expect(postEarly.statusCode).toBe(409);
    const self = await app.inject({ method: "POST", url: `/api/finance/payments/${p.id}/approve`, headers: auth(fw.token), payload: {} });
    expect(self.statusCode).toBe(409);
    expect(j(self).error.code).toBe("FOUR_EYES_VIOLATION");
    const ok = await app.inject({ method: "POST", url: `/api/finance/payments/${p.id}/approve`, headers: auth(fw.token2), payload: {} });
    expect(ok.statusCode).toBe(200);
    expect(j(ok).status).toBe("APPROVED");
    // 5000 > open AP (140) -> overpayment is refused
    const over = await app.inject({ method: "POST", url: `/api/finance/payments/${p.id}/post`, headers: auth(fw.token), payload: {} });
    expect(over.statusCode).toBe(409);
    expect(j(over).error.code).toBe("PAYMENT_EXCEEDS_OPEN_ITEMS");
    const rev = await app.inject({ method: "POST", url: `/api/finance/payments/${p.id}/reverse`, headers: auth(fw.token), payload: { reason: "amount wrong" } });
    expect(rev.statusCode).toBe(200);
    expect(j(rev).status).toBe("REVERSED");
  });

  it("threshold bypass needs payments.override_limit + a reason", async () => {
    const noPerm = await app.inject({ method: "POST", url: "/api/finance/payments", headers: auth(fw.tokenOfficer), payload: { payeeType: "OTHER", payeeName: "X", amount: "1.00", method: "CASH" } });
    expect(noPerm.statusCode).toBe(403); // officer has no payments.create at all
    const bypass = await app.inject({ method: "POST", url: "/api/finance/payments", headers: auth(fw.token), payload: { payeeType: "SUPPLIER", supplierId: fw.supplierId, amount: "6000.00", method: "BANK", overrideApprovalThreshold: true, overrideReason: "owner approved by phone" } });
    expect(bypass.statusCode).toBe(201);
    expect(j(bypass).status).toBe("APPROVED");
    expect(j(bypass).approvalReason).toContain("owner approved by phone");
  });

  it("OTHER payee payments post to the expense account with no open item", async () => {
    const res = await app.inject({ method: "POST", url: "/api/finance/payments", headers: auth(fw.token), payload: { payeeType: "OTHER", payeeName: "Landlord", amount: "100.00", method: "CASH", expenseAccountCode: "5310" } });
    expect(res.statusCode).toBe(201);
    const post = j(await app.inject({ method: "POST", url: `/api/finance/payments/${j(res).id}/post`, headers: auth(fw.token), payload: {} }));
    expect(await entryLines(app, post.journalEntryId)).toEqual([
      ["5310", "100.00", "0.00"],
      ["1101", "0.00", "100.00"],
    ]);
  });

  it("supplier statement shows the bill and the posted payment", async () => {
    const st = await app.inject({ method: "GET", url: `/api/finance/statements/supplier/${fw.supplierId}`, headers: auth(fw.token) });
    expect(st.statusCode).toBe(200);
    const body = j(st);
    expect(body.lines.map((l: { type: string }) => l.type)).toEqual(["BILL", "PAYMENT"]);
    // statement convention: balance = debit - credit (payable outstanding shown negative)
    expect(d2(body.closing)).toBe("-140.00");
  });
});

describe("expenses", () => {
  let categoryId: string;
  let fileId: string;
  it("lists seeded expense categories", async () => {
    const res = await app.inject({ method: "GET", url: "/api/finance/expense-categories", headers: auth(fw.token) });
    expect(res.statusCode).toBe(200);
    const cats = j(res);
    expect(cats.map((c: { code: string }) => c.code)).toContain("OFFICE_SUPPLIES");
    categoryId = cats.find((c: { code: string }) => c.code === "OFFICE_SUPPLIES").id;
    fileId = (await makeFile(app, fw.tenantId)).id;
  });

  it("expense above the threshold needs four-eyes approval and an attachment; posts Dr expense / Cr cash", async () => {
    const res = await app.inject({ method: "POST", url: "/api/finance/expenses", headers: auth(fw.token), payload: { categoryId, payeeType: "OTHER", payeeName: "Stationery shop", amount: "1200.00", taxAmount: "0", expenseDate: "2026-12-05", method: "CASH", attachmentFileId: fileId } });
    expect(res.statusCode).toBe(201);
    const e = j(res);
    expect(e.status).toBe("DRAFT");
    expect(e.approvalRequired).toBe(true);
    expect(e.expenseNumber).toMatch(/^EXP-/);
    const sub = await app.inject({ method: "POST", url: `/api/finance/expenses/${e.id}/submit`, headers: auth(fw.token), payload: {} });
    expect(j(sub).status).toBe("PENDING_APPROVAL");
    const self = await app.inject({ method: "POST", url: `/api/finance/expenses/${e.id}/approve`, headers: auth(fw.token), payload: {} });
    expect(j(self).error.code).toBe("FOUR_EYES_VIOLATION");
    expect((await app.inject({ method: "POST", url: `/api/finance/expenses/${e.id}/approve`, headers: auth(fw.token2), payload: {} })).statusCode).toBe(200);
    const post = await app.inject({ method: "POST", url: `/api/finance/expenses/${e.id}/post`, headers: auth(fw.token), payload: {} });
    expect(post.statusCode).toBe(200);
    expect(await entryLines(app, j(post).journalEntryId)).toEqual([
      ["5390", "1200.00", "0.00"],
      ["1101", "0.00", "1200.00"],
    ]);
  });

  it("small expense is auto-approved on submit but still needs the receipt file", async () => {
    const res = await app.inject({ method: "POST", url: "/api/finance/expenses", headers: auth(fw.token), payload: { categoryId, payeeType: "OTHER", payeeName: "Taxi", amount: "50.00", expenseDate: "2026-12-06", method: "CASH" } });
    expect(res.statusCode).toBe(201);
    const e = j(res);
    expect(e.approvalRequired).toBe(false);
    expect(j(await app.inject({ method: "POST", url: `/api/finance/expenses/${e.id}/submit`, headers: auth(fw.token), payload: {} })).status).toBe("APPROVED");
    const blocked = await app.inject({ method: "POST", url: `/api/finance/expenses/${e.id}/post`, headers: auth(fw.token), payload: {} });
    expect(j(blocked).error.code).toBe("ATTACHMENT_REQUIRED");
    await attach(app, fw.tenantId, "EXPENSE", e.id, "GENERAL");
    const post = await app.inject({ method: "POST", url: `/api/finance/expenses/${e.id}/post`, headers: auth(fw.token), payload: {} });
    expect(post.statusCode).toBe(200);
  });
});

describe("reconciliation", () => {
  it("control accounts equal the open items after all postings", async () => {
    const res = await app.inject({ method: "GET", url: "/api/finance/reconciliation", headers: auth(fw.token) });
    expect(res.statusCode).toBe(200);
    const r = j(res);
    expect(d2(r.ar.control)).toBe("0.00");
expect(d2(r.ar.openItems)).toBe("0.00");
expect(r.ar).toMatchObject({reconciled: true});
    expect(d2(r.ap.control)).toBe("140.00");
expect(d2(r.ap.openItems)).toBe("140.00");
expect(r.ap).toMatchObject({reconciled: true});
    expect(r.clearing.reconciled).toBe(true);
    expect(r.customerAdvances.reconciled).toBe(true);
  });

  it("a supplier bill with payments cannot be voided", async () => {
    const res = await app.inject({ method: "POST", url: `/api/finance/supplier-bills/${bill.id}/void`, headers: auth(fw.token), payload: { reason: "test" } });
    expect(res.statusCode).toBe(409);
    expect(j(res).error.code).toBe("BILL_HAS_PAYMENTS");
  });
});
