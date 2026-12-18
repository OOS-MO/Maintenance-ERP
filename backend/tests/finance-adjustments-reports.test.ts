// ============================================================
// PART 06 - Credit notes, refunds, statements/aging, dashboard,
// finance settings, seed idempotency and cross-tenant isolation.
// ============================================================
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeApp, auth } from "./helpers.js";
import { createFinanceWorld, makeQuotation, entryLines, accountNet, d2, type FinanceWorld } from "./finance-helpers.js";
import { seedFinance } from "../src/finance-seed.js";

let app: FastifyInstance;
let fw: FinanceWorld;
let inv: any;
let adv: any;

const j = (r: { json: () => unknown }): any => r.json();

beforeAll(async () => {
  app = await makeApp();
  fw = await createFinanceWorld(app);
  const q = await makeQuotation(app, fw); // 1000 + 140 VAT = 1140
  inv = j(await app.inject({ method: "POST", url: "/api/finance/invoices", headers: auth(fw.token), payload: { quotationId: q.id, dueDate: "2026-12-20" } }));
  expect((await app.inject({ method: "POST", url: `/api/finance/invoices/${inv.id}/issue`, headers: auth(fw.token), payload: { issueDate: "2026-12-01" } })).statusCode).toBe(200);
  // a second customer with no invoices: a 300 receipt becomes an advance
  const c2 = await app.prisma.customer.create({ data: { tenantId: fw.tenantId, code: "CUS-00002", customerType: "INDIVIDUAL", firstName: "Prepay", lastName: "Customer", primaryPhone: "01000000003" } });
  const rc = j(await app.inject({ method: "POST", url: "/api/finance/receipts", headers: auth(fw.token), payload: { customerId: c2.id, collectedBy: "COMPANY", method: "CASH", amount: "300.00" } }));
  const post = j(await app.inject({ method: "POST", url: `/api/finance/receipts/${rc.id}/post`, headers: auth(fw.token), payload: {} }));
  adv = await app.prisma.customerAdvance.findFirstOrThrow({ where: { tenantId: fw.tenantId, id: post.advanceId } });
});
afterAll(async () => { await app.close(); });

async function cnLifecycle(payload: Record<string, unknown>): Promise<{ create: any; sub: any; self: any; appr: any; id: string | null }> {
  const create = await app.inject({ method: "POST", url: "/api/finance/credit-notes", headers: auth(fw.token), payload });
  if (create.statusCode !== 201) return { create, sub: undefined, self: undefined, appr: undefined, id: null };
  const id = j(create).id as string;
  const sub = await app.inject({ method: "POST", url: `/api/finance/credit-notes/${id}/submit`, headers: auth(fw.token), payload: {} });
  const self = await app.inject({ method: "POST", url: `/api/finance/credit-notes/${id}/approve`, headers: auth(fw.token), payload: {} });
  const appr = await app.inject({ method: "POST", url: `/api/finance/credit-notes/${id}/approve`, headers: auth(fw.token2), payload: {} });
  return { create, sub, self, appr, id };
}

describe("credit notes (the only way to reduce an issued invoice)", () => {
  let cnId: string;
  it("cannot exceed the invoice balance", async () => {
    const over = await app.inject({ method: "POST", url: "/api/finance/credit-notes", headers: auth(fw.token), payload: { invoiceId: inv.id, reason: "too much", amount: "2000.00" } });
    expect(over.statusCode).toBe(409);
    expect(j(over).error.code).toBe("CREDIT_EXCEEDS_BALANCE");
  });

  it("posts with four-eyes approval: Dr Revenue / Dr VAT / Cr AR and reduces balance + open item", async () => {
    const r = await cnLifecycle({ invoiceId: inv.id, reason: "leaking tap fixed again", amount: "200.00", taxAmount: "28.00" });
    expect(r.create.statusCode).toBe(201);
    expect(j(r.create).status).toBe("DRAFT");
    expect(j(r.create).creditNoteNumber).toMatch(/^CRN-/);
    expect(d2(j(r.create).total)).toBe("228.00");
    expect(j(r.sub).status).toBe("PENDING_APPROVAL");
    expect(r.self.statusCode).toBe(409);
    expect(j(r.self).error.code).toBe("FOUR_EYES_VIOLATION");
    expect(r.appr.statusCode).toBe(200);
    cnId = r.id!;
    const post = await app.inject({ method: "POST", url: `/api/finance/credit-notes/${cnId}/post`, headers: auth(fw.token), payload: {} });
    expect(post.statusCode).toBe(200);
    expect(j(post).invoiceStatus).toBe("PARTIALLY_PAID");
    expect(await entryLines(app, j(post).journalEntryId)).toEqual([
      ["4100", "200.00", "0.00"],
      ["2200", "28.00", "0.00"],
      ["1200", "0.00", "228.00"],
    ]);
    const row = await app.prisma.customerInvoice.findUniqueOrThrow({ where: { id: inv.id } });
    expect(d2(row.balance.toFixed(2))).toBe("912.00");
    expect(d2(row.creditedTotal.toFixed(2))).toBe("228.00");
    expect(d2(await accountNet(app, fw.tenantId, "1200"))).toBe("912.00");
    const oi = await app.prisma.customerOpenItem.findFirstOrThrow({ where: { tenantId: fw.tenantId, originType: "CUSTOMER_INVOICE", originId: inv.id } });
    expect(d2(oi.openAmount.toFixed(2))).toBe("912.00");
  });

  it("reversal restores the invoice", async () => {
    const res = await app.inject({ method: "POST", url: `/api/finance/credit-notes/${cnId}/reverse`, headers: auth(fw.token), payload: { reason: "customer disputed" } });
    expect(res.statusCode).toBe(200);
    const row = await app.prisma.customerInvoice.findUniqueOrThrow({ where: { id: inv.id } });
    expect(d2(row.balance.toFixed(2))).toBe("1140.00");
    expect(row.status).toBe("ISSUED");
    // re-post the same credit note value again for the remaining checks
    const r = await cnLifecycle({ invoiceId: inv.id, reason: "leaking tap fixed again", amount: "200.00", taxAmount: "28.00" });
    const post = await app.inject({ method: "POST", url: `/api/finance/credit-notes/${r.id}/post`, headers: auth(fw.token), payload: {} });
    expect(post.statusCode).toBe(200);
  });
});

describe("refunds (advance balance only)", () => {
  it("cannot exceed the advance; posts Dr Advances / Cr cash and tracks the remaining balance", async () => {
    const over = await app.inject({ method: "POST", url: "/api/finance/refunds", headers: auth(fw.token), payload: { advanceId: adv.id, amount: "400.00", method: "CASH" } });
    expect(over.statusCode).toBe(409);
    expect(j(over).error.code).toBe("REFUND_EXCEEDS_ADVANCE");
    const create = await app.inject({ method: "POST", url: "/api/finance/refunds", headers: auth(fw.token), payload: { advanceId: adv.id, amount: "200.00", method: "CASH", reason: "customer cancelled" } });
    expect(create.statusCode).toBe(201);
    const id = j(create).id;
    expect(j(create).refundNumber).toMatch(/^REF-/);
    expect(j(await app.inject({ method: "POST", url: `/api/finance/refunds/${id}/submit`, headers: auth(fw.token), payload: {} })).status).toBe("PENDING_APPROVAL");
    const self = await app.inject({ method: "POST", url: `/api/finance/refunds/${id}/approve`, headers: auth(fw.token), payload: {} });
    expect(self.statusCode).toBe(409);
    expect((await app.inject({ method: "POST", url: `/api/finance/refunds/${id}/approve`, headers: auth(fw.token2), payload: {} })).statusCode).toBe(200);
    const post = await app.inject({ method: "POST", url: `/api/finance/refunds/${id}/post`, headers: auth(fw.token), payload: {} });
    expect(post.statusCode).toBe(200);
    expect(await entryLines(app, j(post).journalEntryId)).toEqual([
      ["2300", "200.00", "0.00"],
      ["1101", "0.00", "200.00"],
    ]);
    const a = await app.prisma.customerAdvance.findUniqueOrThrow({ where: { id: adv.id } });
    expect(d2(a.remaining.toFixed(2))).toBe("100.00");
    expect(a.status).toBe("PARTIALLY_REFUNDED");
  });
});

describe("statements, aging, dashboard", () => {
  it("customer statement shows invoice, credit note; closing = open AR", async () => {
    const st = await app.inject({ method: "GET", url: `/api/finance/statements/customer/${fw.customerId}`, headers: auth(fw.token) });
    expect(st.statusCode).toBe(200);
    const body = j(st);
    expect(body.lines.map((l: { type: string }) => l.type)).toEqual(["INVOICE", "CREDIT_NOTE"]);
    expect(d2(body.closing)).toBe("912.00");
  });

  it("aging buckets open customer items by due date", async () => {
    const res = await app.inject({ method: "GET", url: "/api/finance/aging", headers: auth(fw.token) });
    expect(res.statusCode).toBe(200);
    const a = j(res);
    expect(d2(a.grandTotal)).toBe("912.00");
    expect(a.parties).toHaveLength(1);
    expect(d2(a.parties[0].total)).toBe("912.00");
expect(a.parties[0].code).toBe("CUS-00001");
    expect(d2(a.parties[0].buckets.CURRENT)).toBe("912.00");
    const sup = j(await app.inject({ method: "GET", url: "/api/finance/aging?type=supplier", headers: auth(fw.token) }));
    expect(d2(sup.grandTotal)).toBe("0.00");
  });

  it("dashboard shows reconciled AR control and advances", async () => {
    const res = await app.inject({ method: "GET", url: "/api/finance/dashboard", headers: auth(fw.token) });
    expect(res.statusCode).toBe(200);
    const d = j(res);
    expect(d2(d.ar.open)).toBe("912.00");
expect(d2(d.ar.control)).toBe("912.00");
expect(d.ar).toMatchObject({reconciled: true});
    expect(d.ap.reconciled).toBe(true);
    expect(d2(d.cash)).toBe("100.00"); // 300 cash receipt - 200 cash refund
    expect(d2(d.clearing)).toBe("0.00");
  });

  it("reconciliation endpoint: AR / AP / clearing / advances all reconcile", async () => {
    const r = j(await app.inject({ method: "GET", url: "/api/finance/reconciliation", headers: auth(fw.token) }));
    expect(d2(r.ar.control)).toBe("912.00");
expect(d2(r.ar.openItems)).toBe("912.00");
expect(r.ar).toMatchObject({reconciled: true});
    expect(r.ap.reconciled).toBe(true);
    expect(r.clearing.reconciled).toBe(true);
    expect(d2(r.customerAdvances.control)).toBe("100.00");
expect(d2(r.customerAdvances.outstanding)).toBe("100.00");
expect(r.customerAdvances).toMatchObject({reconciled: true});
  });
});

describe("finance settings and seed idempotency", () => {
  it("GET returns defaults; PUT (finance.settings.manage) updates; viewer is refused", async () => {
    const def = j(await app.inject({ method: "GET", url: "/api/finance/settings", headers: auth(fw.token) }));
    expect(d2(def.payments.approvalThreshold)).toBe("5000.00");
    expect(def.expenses.requireApproval).toBe(true);
    const no = await app.inject({ method: "PUT", url: "/api/finance/settings", headers: auth(fw.tokenViewer), payload: { ...def, payments: { approvalThreshold: "2000.00" } } });
    expect(no.statusCode).toBe(403);
    const put = await app.inject({ method: "PUT", url: "/api/finance/settings", headers: auth(fw.token), payload: { ...def, payments: { approvalThreshold: "2000.00" } } });
    expect(put.statusCode).toBe(200);
    const after = j(await app.inject({ method: "GET", url: "/api/finance/settings", headers: auth(fw.token) }));
    expect(d2(after.payments.approvalThreshold)).toBe("2000.00");
    expect(after.invoices.requireApproval).toBe(false);
    const audit = await app.prisma.auditLog.findFirst({ where: { tenantId: fw.tenantId, action: "FINANCE_SETTINGS_UPDATED" } });
    expect(audit).not.toBeNull();
  });

  it("seedFinance is idempotent and upgrades PART 05 PENDING_POLICY rules to ACTIVE templates", async () => {
    const count = async () => ({
      rules: await app.prisma.postingRule.count({ where: { tenantId: fw.tenantId } }),
      active: await app.prisma.postingRule.count({ where: { tenantId: fw.tenantId, status: "ACTIVE" } }),
      sequences: await app.prisma.documentSequence.count({ where: { tenantId: fw.tenantId } }),
      categories: await app.prisma.expenseCategory.count({ where: { tenantId: fw.tenantId } }),
      settings: await app.prisma.setting.count({ where: { tenantId: fw.tenantId, module: "finance" } }),
      roles: await app.prisma.role.count({ where: { tenantId: fw.tenantId } }),
      grants: await app.prisma.rolePermission.count({ where: { role: { tenantId: fw.tenantId } } }),
    });
    const before = await count();
    await seedFinance(app.prisma, fw.tenantId);
    await seedFinance(app.prisma, fw.tenantId);
    expect(await count()).toEqual(before);
    for (const code of ["CUSTOMER_INVOICE", "CUSTOMER_RECEIPT", "CUSTOMER_RECEIPT_TECHNICIAN", "SUPPLIER_BILL", "SUPPLIER_PAYMENT", "TECHNICIAN_PAYMENT", "EXPENSE_DOCUMENT", "CREDIT_NOTE", "REFUND"]) {
      const rule = await app.prisma.postingRule.findUniqueOrThrow({ where: { tenantId_code: { tenantId: fw.tenantId, code } } });
      expect(rule.status).toBe("ACTIVE");
      expect((rule.template as { lines: unknown[] }).lines.length).toBeGreaterThan(0);
    }
    const roles = await app.prisma.role.findMany({ where: { tenantId: fw.tenantId, code: { in: ["FINANCE_MANAGER", "CASHIER"] } } });
    expect(roles.map((r) => r.code).sort()).toEqual(["CASHIER", "FINANCE_MANAGER"]);
  });
});

describe("cross-tenant isolation", () => {
  it("another tenant cannot read finance documents or reports of this tenant", async () => {
    const other = await createFinanceWorld(app);
    const rc = j(await app.inject({ method: "GET", url: "/api/finance/receipts", headers: auth(fw.token) }));
    expect(rc.items.length).toBeGreaterThan(0);
    const otherList = j(await app.inject({ method: "GET", url: "/api/finance/receipts", headers: auth(other.token) }));
    expect(otherList.items).toHaveLength(0);
    const otherInv = j(await app.inject({ method: "GET", url: "/api/finance/invoices", headers: auth(other.token) }));
    expect(otherInv.items).toHaveLength(0);
    expect((await app.inject({ method: "GET", url: `/api/finance/invoices/${inv.id}`, headers: auth(other.token) })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: `/api/finance/statements/customer/${fw.customerId}`, headers: auth(other.token) })).statusCode).toBe(404);
    const otherAging = j(await app.inject({ method: "GET", url: "/api/finance/aging", headers: auth(other.token) }));
    expect(d2(otherAging.grandTotal)).toBe("0.00");
    const otherDash = j(await app.inject({ method: "GET", url: "/api/finance/dashboard", headers: auth(other.token) }));
    expect(d2(otherDash.ar.open)).toBe("0.00");
    const cn = await app.inject({ method: "POST", url: "/api/finance/credit-notes", headers: auth(other.token), payload: { invoiceId: inv.id, reason: "hack", amount: "10.00" } });
    expect(cn.statusCode).toBe(404);
    const rf = await app.inject({ method: "POST", url: "/api/finance/refunds", headers: auth(other.token), payload: { advanceId: adv.id, amount: "10.00", method: "CASH" } });
    expect(rf.statusCode).toBe(404);
  });
});
