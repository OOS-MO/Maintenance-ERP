// ============================================================
// PART 06 - Customer invoices (from approved quotation, issue,
// AR posting, print sanitization, void, override, RBAC).
// ============================================================
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeApp, auth } from "./helpers.js";
import { createFinanceWorld, makeQuotation, entryLines, accountNet, d2, type FinanceWorld } from "./finance-helpers.js";

let app: FastifyInstance;
let fw: FinanceWorld;

beforeAll(async () => {
  app = await makeApp();
  fw = await createFinanceWorld(app);
});
afterAll(async () => { await app.close(); });

const j = (r: { json: () => unknown }): any => r.json();

async function createInvoice(quotationId: string, token = fw.token, extra: Record<string, unknown> = {}) {
  return app.inject({ method: "POST", url: "/api/finance/invoices", headers: auth(token), payload: { quotationId, ...extra } });
}

describe("invoice creation from an approved quotation (F1)", () => {
  it("creates a DRAFT invoice with totals from the quotation snapshot", async () => {
    const q = await makeQuotation(app, fw);
    const res = await createInvoice(q.id);
    expect(res.statusCode).toBe(201);
    const inv = j(res);
    expect(inv.status).toBe("DRAFT");
    expect(inv.invoiceNumber).toMatch(/^INV-/);
    expect(d2(inv.grandTotal)).toBe("1140.00");
    expect(d2(inv.taxTotal)).toBe("140.00");
    expect(d2(inv.balance)).toBe("0.00");
    expect(inv.lines).toHaveLength(1);
    expect(d2(inv.lines[0].lineTotal)).toBe("1000.00");
    expect(d2(inv.lines[0].taxAmount)).toBe("140.00");
  });

  it("refuses a second invoice for the same quotation revision (unique)", async () => {
    const q = await makeQuotation(app, fw);
    expect((await createInvoice(q.id)).statusCode).toBe(201);
    const dup = await createInvoice(q.id);
    expect(dup.statusCode).toBe(409);
    expect(j(dup).error.code).toBe("INVOICE_EXISTS");
  });

  it("refuses quotations that are not customer-approved", async () => {
    const q = await makeQuotation(app, fw, { status: "SENT" });
    const res = await createInvoice(q.id);
    expect(res.statusCode).toBe(409);
  });

  it("unknown quotation -> 404", async () => {
    const res = await createInvoice("does-not-exist");
    expect(res.statusCode).toBe(404);
  });
});

describe("issue posts Accounts Receivable via the PART 05 engine", () => {
  it("posts Dr AR / Cr Revenue / Cr Output VAT and opens the AR item", async () => {
    const q = await makeQuotation(app, fw);
    const inv = j(await createInvoice(q.id, fw.token, { dueDate: "2026-12-31" }));
    const res = await app.inject({ method: "POST", url: `/api/finance/invoices/${inv.id}/issue`, headers: auth(fw.token), payload: {} });
    expect(res.statusCode).toBe(200);
    const issued = j(res);
    expect(issued.status).toBe("ISSUED");
    expect(d2(issued.balance)).toBe("1140.00");
    expect(issued.dueDate.slice(0, 10)).toBe("2026-12-31");
    expect(issued.journalEntryNumber).toMatch(/^JE-/);
    const entry = await app.prisma.customerInvoice.findUniqueOrThrow({ where: { id: inv.id } });
    expect(await entryLines(app, entry.journalEntryId)).toEqual([
      ["1200", "1140.00", "0.00"],
      ["4100", "0.00", "1000.00"],
      ["2200", "0.00", "140.00"],
    ]);
    const oi = await app.prisma.customerOpenItem.findFirstOrThrow({ where: { tenantId: fw.tenantId, originType: "CUSTOMER_INVOICE", originId: inv.id } });
    expect(d2(oi.openAmount.toFixed(2))).toBe("1140.00");
    expect(oi.status).toBe("OPEN");
    expect(d2(await accountNet(app, fw.tenantId, "1200"))).toBe("1140.00");

    // double issue is blocked by state
    const again = await app.inject({ method: "POST", url: `/api/finance/invoices/${inv.id}/issue`, headers: auth(fw.token), payload: {} });
    expect(again.statusCode).toBe(409);
  });

  it("defaults the due date from finance settings (14 days)", async () => {
    const q = await makeQuotation(app, fw, { net: "100", taxRate: null });
    const inv = j(await createInvoice(q.id));
    const issued = j(await app.inject({ method: "POST", url: `/api/finance/invoices/${inv.id}/issue`, headers: auth(fw.token), payload: { issueDate: "2026-12-01" } }));
    expect(issued.dueDate.slice(0, 10)).toBe("2026-12-15");
    expect(await entryLines(app, (await app.prisma.customerInvoice.findUniqueOrThrow({ where: { id: inv.id } })).journalEntryId)).toEqual([
      ["1200", "100.00", "0.00"],
      ["4100", "0.00", "100.00"],
    ]);
  });

  it("invoice approval setting: when required, another user must approve first", async () => {
    await app.prisma.setting.update({ where: { tenantId_module_key: { tenantId: fw.tenantId, module: "finance", key: "invoices" } }, data: { value: { requireApproval: true, defaultDueDays: 14 } } });
    try {
      const q = await makeQuotation(app, fw, { net: "50", taxRate: null });
      const inv = j(await createInvoice(q.id));
      expect(inv.approvalRequired).toBe(true);
      const early = await app.inject({ method: "POST", url: `/api/finance/invoices/${inv.id}/issue`, headers: auth(fw.token), payload: {} });
      expect(early.statusCode).toBe(409);
      expect(j(early).error.code).toBe("APPROVAL_REQUIRED");
      const self = await app.inject({ method: "POST", url: `/api/finance/invoices/${inv.id}/approve`, headers: auth(fw.token), payload: {} });
      expect(self.statusCode).toBe(409);
      expect(j(self).error.code).toBe("FOUR_EYES_VIOLATION");
      const ok = await app.inject({ method: "POST", url: `/api/finance/invoices/${inv.id}/approve`, headers: auth(fw.token2), payload: {} });
      expect(ok.statusCode).toBe(200);
      const issued = await app.inject({ method: "POST", url: `/api/finance/invoices/${inv.id}/issue`, headers: auth(fw.token), payload: {} });
      expect(issued.statusCode).toBe(200);
    } finally {
      await app.prisma.setting.update({ where: { tenantId_module_key: { tenantId: fw.tenantId, module: "finance", key: "invoices" } }, data: { value: { requireApproval: false, defaultDueDays: 14 } } });
    }
  });
});

describe("print view (customer-facing, sanitized)", () => {
  it("refuses drafts and never exposes internal notes", async () => {
    const q = await makeQuotation(app, fw, { net: "80", taxRate: null });
    const inv = j(await createInvoice(q.id, fw.token, { internalNotes: "supplier cost 30 - do not show" }));
    const draft = await app.inject({ method: "GET", url: `/api/finance/invoices/${inv.id}/print`, headers: auth(fw.token) });
    expect(draft.statusCode).toBe(409);
    await app.inject({ method: "POST", url: `/api/finance/invoices/${inv.id}/issue`, headers: auth(fw.token), payload: {} });
    const res = await app.inject({ method: "GET", url: `/api/finance/invoices/${inv.id}/print`, headers: auth(fw.token) });
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain("supplier cost 30");
    const body = j(res);
    expect(body.invoice.internalNotes).toBeUndefined();
    expect(body.customer.name).toBeTruthy();
    expect(body.lines[0].description).toBe("Fix leaking tap");
    expect(d2(body.lines[0].lineTotal)).toBe("80.00");
  });
});

describe("amount override and void", () => {
  it("override needs the invoices.override_amount permission and a reason; it is audited", async () => {
    const q = await makeQuotation(app, fw);
    const inv = j(await createInvoice(q.id));
    const forbidden = await app.inject({ method: "PATCH", url: `/api/finance/invoices/${inv.id}`, headers: auth(fw.tokenOfficer), payload: { totalOverride: "1000.00", overrideReason: "goodwill" } });
    expect(forbidden.statusCode).toBe(403);
    const noReason = await app.inject({ method: "PATCH", url: `/api/finance/invoices/${inv.id}`, headers: auth(fw.token), payload: { totalOverride: "1000.00" } });
    expect(noReason.statusCode).toBe(400);
    const ok = await app.inject({ method: "PATCH", url: `/api/finance/invoices/${inv.id}`, headers: auth(fw.token), payload: { totalOverride: "1000.00", overrideReason: "goodwill discount" } });
    expect(ok.statusCode).toBe(200);
    expect(d2(j(ok).grandTotal)).toBe("1000.00");
    expect(j(ok).internalNotes).toContain("Amount overridden from 1140 to 1000");
    const audit = await app.prisma.auditLog.findFirst({ where: { tenantId: fw.tenantId, entityId: inv.id, action: "INVOICE_AMOUNT_OVERRIDDEN" } });
    expect(audit).not.toBeNull();
  });

  it("voids an issued invoice with no activity via a reversal entry", async () => {
    const q = await makeQuotation(app, fw, { net: "300", taxRate: null });
    const inv = j(await createInvoice(q.id));
    await app.inject({ method: "POST", url: `/api/finance/invoices/${inv.id}/issue`, headers: auth(fw.token), payload: {} });
    const before = await accountNet(app, fw.tenantId, "1200");
    const noReason = await app.inject({ method: "POST", url: `/api/finance/invoices/${inv.id}/void`, headers: auth(fw.token), payload: {} });
    expect(noReason.statusCode).toBe(400);
    const res = await app.inject({ method: "POST", url: `/api/finance/invoices/${inv.id}/void`, headers: auth(fw.token), payload: { reason: "wrong customer" } });
    expect(res.statusCode).toBe(200);
    expect(j(res).status).toBe("VOID");
    const row = await app.prisma.customerInvoice.findUniqueOrThrow({ where: { id: inv.id } });
    const rev = await app.prisma.journalEntry.findFirstOrThrow({ where: { reversalOfId: row.journalEntryId! } });
    expect(rev.status).toBe("POSTED");
    expect(rev.reversalReason).toContain("wrong customer");
    const after = await accountNet(app, fw.tenantId, "1200");
    expect(Number(before) - Number(after)).toBe(300);
    const oi = await app.prisma.customerOpenItem.findFirstOrThrow({ where: { tenantId: fw.tenantId, originType: "CUSTOMER_INVOICE", originId: inv.id } });
    expect(oi.status).toBe("CANCELLED");
  });

  it("blocks voiding an invoice that already has receipts", async () => {
    const q = await makeQuotation(app, fw, { net: "200", taxRate: null });
    const inv = j(await createInvoice(q.id));
    await app.inject({ method: "POST", url: `/api/finance/invoices/${inv.id}/issue`, headers: auth(fw.token), payload: {} });
    const rc = await app.inject({ method: "POST", url: "/api/finance/receipts", headers: auth(fw.token), payload: { customerId: fw.customerId, collectedBy: "COMPANY", method: "CASH", amount: "50.00", allocations: [{ invoiceId: inv.id, amount: "50.00" }] } });
    expect(rc.statusCode).toBe(201);
    await app.inject({ method: "POST", url: `/api/finance/receipts/${j(rc).id}/post`, headers: auth(fw.token), payload: {} });
    const res = await app.inject({ method: "POST", url: `/api/finance/invoices/${inv.id}/void`, headers: auth(fw.token), payload: { reason: "try" } });
    expect(res.statusCode).toBe(409);
    expect(j(res).error.code).toBe("INVOICE_HAS_ACTIVITY");
  });
});

describe("RBAC and tenant isolation", () => {
  it("viewer can list but cannot create or issue", async () => {
    expect((await app.inject({ method: "GET", url: "/api/finance/invoices", headers: auth(fw.tokenViewer) })).statusCode).toBe(200);
    const q = await makeQuotation(app, fw, { net: "10", taxRate: null });
    const res = await createInvoice(q.id, fw.tokenViewer);
    expect(res.statusCode).toBe(403);
  });

  it("another tenant never sees the invoice", async () => {
    const q = await makeQuotation(app, fw, { net: "10", taxRate: null });
    const inv = j(await createInvoice(q.id));
    const other = await createFinanceWorld(app);
    try {
      const res = await app.inject({ method: "GET", url: `/api/finance/invoices/${inv.id}`, headers: auth(other.token) });
      expect(res.statusCode).toBe(404);
      const issue = await app.inject({ method: "POST", url: `/api/finance/invoices/${inv.id}/issue`, headers: auth(other.token), payload: {} });
      expect(issue.statusCode).toBe(404);
    } finally {
      // other world stays in DB (own tenant) - no cleanup needed
    }
  });
});
