// ============================================================
// PART 05 - Business events: inspection fees (Q3), technician
// rewards (Q6), cash remittances, the clearing invariant, and the
// 20-parallel idempotency proof.
// ============================================================
import { describe, it, expect, beforeAll } from "vitest";
import { makeApp, login, auth } from "./helpers.js";
import { createAccountingWorld, worldMasterData } from "./accounting-helpers.js";
import type { FastifyInstance } from "fastify";
import { Prisma } from "@prisma/client";

let app: FastifyInstance;
let adminToken: string;

// master-data ids resolved in beforeAll
let appTenantId: string;
let customerId: string;
let propertyId: string;
let categoryId: string;
let technicianId: string;

function j(res: { json: () => unknown }): any {
  return res.json();
}

async function createFee(collectedBy?: "COMPANY" | "TECHNICIAN") {
  const res = await app.inject({
    method: "POST",
    url: "/api/inspection-fees",
    headers: auth(adminToken),
    payload: { customerId, propertyId, categoryId, currency: "EGP", notes: "accounting test fee" },
  });
  if (res.statusCode !== 201) throw new Error(`createFee failed: ${res.body}`);
  return j(res);
}

beforeAll(async () => {
  app = await makeApp();
  const world = await createAccountingWorld(app);
  const loginResult = await login(app, world.email, world.password);
  adminToken = loginResult.accessToken;
  appTenantId = world.tenantId;

  const md = await worldMasterData(app, world);
  customerId = md.customer.id;
  propertyId = md.property.id;
  categoryId = md.category.id;
  technicianId = md.technician.id;

  // fiscal year so postings can happen
  const fy = await app.inject({ method: "POST", url: "/api/accounting/fiscal-years", headers: auth(adminToken), payload: { year: 2026 } });
  if (fy.statusCode !== 201 && j(fy).error?.code !== "FISCAL_YEAR_EXISTS") throw new Error(fy.body);
});

describe("inspection fee collected by COMPANY (Q3)", () => {
  it("posts Dr Cash / Cr Inspection Fee Revenue and links the journal", async () => {
    const fee = await createFee();
    const collect = await app.inject({
      method: "POST",
      url: `/api/inspection-fees/${fee.id}/collect`,
      headers: auth(adminToken),
      payload: { collectedBy: "COMPANY", collectionReference: "cash-001" },
    });
    expect(collect.statusCode).toBe(200);

    const detail = await app.inject({ method: "GET", url: `/api/inspection-fees/${fee.id}`, headers: auth(adminToken) });
    const d = j(detail);
    expect(d.accounting).toHaveLength(1);
    expect(d.accounting[0].status).toBe("POSTED");
    const journal = d.accounting[0].journalEntry;
    expect(journal).toBeTruthy();

    // ledger: cash 1101 debited, revenue 4110 credited
    const entry = await app.prisma.journalEntry.findUnique({ where: { id: journal.id }, include: { lines: { include: { account: true } } } });
    const codes = entry!.lines.map((l) => [l.account.code, new Prisma.Decimal(l.debit).toFixed(2), new Prisma.Decimal(l.credit).toFixed(2)] as const);
    expect(codes).toContainEqual(["1101", "250.00", "0.00"]);
    expect(codes).toContainEqual(["4110", "0.00", "250.00"]);
  });
});

describe("inspection fee collected by TECHNICIAN (Q3 + Q4 clearing)", () => {
  it("posts Dr Technician Cash Clearing / Cr revenue", async () => {
    const fee = await createFee();
    const collect = await app.inject({
      method: "POST",
      url: `/api/inspection-fees/${fee.id}/collect`,
      headers: auth(adminToken),
      payload: { collectedBy: "TECHNICIAN", technicianId },
    });
    expect(collect.statusCode).toBe(200);
    const detail = j(await app.inject({ method: "GET", url: `/api/inspection-fees/${fee.id}`, headers: auth(adminToken) }));
    expect(detail.accounting[0].status).toBe("POSTED");
    const entry = await app.prisma.journalEntry.findUnique({ where: { id: detail.accounting[0].journalEntry.id }, include: { lines: { include: { account: true } } } });
    const codes = entry!.lines.map((l) => [l.account.code, new Prisma.Decimal(l.debit).toFixed(2), new Prisma.Decimal(l.credit).toFixed(2)] as const);
    expect(codes).toContainEqual(["1150", "250.00", "0.00"]);
    expect(codes).toContainEqual(["4110", "0.00", "250.00"]);
    // analysis dimension: technician carried on the clearing line
    const clearingLine = entry!.lines.find((l) => l.account.code === "1150");
    expect(clearingLine!.technicianId).toBe(technicianId);
  });

  it("20 PARALLEL postings of the same event produce exactly ONE journal", async () => {
    const fee = await createFee();
    const collect = await app.inject({
      method: "POST",
      url: `/api/inspection-fees/${fee.id}/collect`,
      headers: auth(adminToken),
      payload: { collectedBy: "TECHNICIAN", technicianId },
    });
    expect(collect.statusCode).toBe(200);

    const event = await app.prisma.accountingEvent.findFirstOrThrow({
      where: { sourceId: fee.id, eventType: "INSPECTION_FEE_TECHNICIAN_COLLECTION" },
    });
    // simulate a retried delivery storm: 20 concurrent processEvent calls
    const { processEvent } = await import("../src/modules/accounting/engine.js");
    const results = await Promise.all(Array.from({ length: 20 }, () => processEvent(app, event.tenantId, event.id)));
    expect(results).toHaveLength(20);

    const entries = await app.prisma.journalEntry.findMany({
      where: { tenantId: event.tenantId, sourceType: "INSPECTION_FEE_COLLECTION", sourceId: fee.id },
    });
    expect(entries).toHaveLength(1); // exactly one journal, no duplicates
  });
});

describe("waived fees (Q3)", () => {
  it("waiving a PENDING fee records SKIPPED_BY_RULE and posts nothing", async () => {
    const fee = await createFee();
    const waive = await app.inject({ method: "POST", url: `/api/inspection-fees/${fee.id}/waive`, headers: auth(adminToken), payload: { reason: "goodwill waiver before collection" } });
    expect(waive.statusCode).toBe(200);
    const detail = j(await app.inject({ method: "GET", url: `/api/inspection-fees/${fee.id}`, headers: auth(adminToken) }));
    expect(detail.accounting).toHaveLength(1);
    expect(detail.accounting[0].status).toBe("SKIPPED_BY_RULE");
    expect(detail.accounting[0].journalEntry).toBeNull();
  });

  it("waiving a COLLECTED fee creates a mirrored REVERSAL (waived = no revenue)", async () => {
    const fee = await createFee();
    await app.inject({ method: "POST", url: `/api/inspection-fees/${fee.id}/collect`, headers: auth(adminToken), payload: { collectedBy: "COMPANY" } });
    const waive = await app.inject({ method: "POST", url: `/api/inspection-fees/${fee.id}/waive`, headers: auth(adminToken), payload: { reason: "customer refund after collection" } });
    expect(waive.statusCode).toBe(200);

    const detail = j(await app.inject({ method: "GET", url: `/api/inspection-fees/${fee.id}`, headers: auth(adminToken) }));
    const statuses = detail.accounting.map((a: { status: string }) => a.status);
    expect(statuses).toContain("POSTED");
    expect(statuses).toContain("POSTED"); // collection + reversal both posted
    const reversalEvent = detail.accounting.find((a: { eventType: string }) => a.eventType === "INSPECTION_FEE_WAIVER_REVERSAL");
    expect(reversalEvent).toBeTruthy();

    // revenue 4110 nets to zero for this fee
    const entryIds = detail.accounting.map((a: { journalEntry: { id: string } | null }) => a.journalEntry?.id);
    const lines = await app.prisma.journalLine.findMany({
      where: { entryId: { in: entryIds.filter(Boolean) } },
      include: { account: { select: { code: true } } },
    });
    const revenue = lines.filter((l) => l.account.code === "4110").reduce((acc, l) => acc.plus(l.baseCredit).minus(l.baseDebit), new Prisma.Decimal(0));
    expect(revenue.toString()).toBe("0");
  });
});

describe("technician rewards (Q6 auto-post)", () => {
  it("approved incentive posts Dr Incentives Expense / Cr Technician Payable + open item", async () => {
    const create = await app.inject({
      method: "POST",
      url: "/api/rewards",
      headers: auth(adminToken),
      payload: { technicianId, recordType: "PERFORMANCE_BONUS", amount: 400, currency: "EGP", reason: "great quarter", submit: true },
    });
    expect(create.statusCode).toBe(201);
    const id = j(create).id;
    const approve = await app.inject({ method: "POST", url: `/api/rewards/${id}/approve`, headers: auth(adminToken), payload: {} });
    expect(approve.statusCode).toBe(200);

    const detail = j(await app.inject({ method: "GET", url: `/api/rewards/${id}`, headers: auth(adminToken) }));
    expect(detail.accounting[0].status).toBe("POSTED");
    const entry = await app.prisma.journalEntry.findUnique({ where: { id: detail.accounting[0].journalEntry.id }, include: { lines: { include: { account: true } } } });
    const codes = entry!.lines.map((l) => [l.account.code, new Prisma.Decimal(l.debit).toFixed(2), new Prisma.Decimal(l.credit).toFixed(2)] as const);
    expect(codes).toContainEqual(["5200", "400.00", "0.00"]);
    expect(codes).toContainEqual(["2120", "0.00", "400.00"]);

    // technician open item created (incentive)
    const openItem = await app.prisma.technicianOpenItem.findFirst({ where: { originId: id } });
    expect(openItem).toBeTruthy();
    expect(new Prisma.Decimal(openItem!.openAmount).toFixed(2)).toBe("400.00");
  });

  it("approved deduction posts Dr Technician Payable / Cr Incentives Expense (recovery)", async () => {
    const create = await app.inject({
      method: "POST",
      url: "/api/rewards",
      headers: auth(adminToken),
      payload: { technicianId, recordType: "APPROVED_DEDUCTION", amount: 50, currency: "EGP", reason: "damage recovery", submit: true },
    });
    const id = j(create).id;
    const approve = await app.inject({ method: "POST", url: `/api/rewards/${id}/approve`, headers: auth(adminToken), payload: {} });
    expect(approve.statusCode).toBe(200);
    const detail = j(await app.inject({ method: "GET", url: `/api/rewards/${id}`, headers: auth(adminToken) }));
    expect(detail.accounting[0].status).toBe("POSTED");
    const entry = await app.prisma.journalEntry.findUnique({ where: { id: detail.accounting[0].journalEntry.id }, include: { lines: { include: { account: true } } } });
    const codes = entry!.lines.map((l) => [l.account.code, new Prisma.Decimal(l.debit).toFixed(2), new Prisma.Decimal(l.credit).toFixed(2)] as const);
    expect(codes).toContainEqual(["2120", "50.00", "0.00"]);
    expect(codes).toContainEqual(["5200", "0.00", "50.00"]);
    // deductions do NOT create open items (documented)
    const openItem = await app.prisma.technicianOpenItem.findFirst({ where: { originId: id } });
    expect(openItem).toBeNull();
  });

  it("unapproved records never post", async () => {
    const create = await app.inject({
      method: "POST",
      url: "/api/rewards",
      headers: auth(adminToken),
      payload: { technicianId, recordType: "QUALITY_BONUS", amount: 10, currency: "EGP", submit: true },
    });
    const id = j(create).id; // stays PENDING_APPROVAL
    const events = await app.prisma.accountingEvent.findMany({ where: { sourceType: "TechnicianReward", sourceId: id } });
    expect(events).toHaveLength(0);
  });
});

describe("remittances + clearing invariant", () => {
  it("clearing balance = collected technician fees - received remittances (property check)", async () => {
    // ensure there are exactly two fresh technician-collected fees
    const feeA = await createFee();
    await app.inject({ method: "POST", url: `/api/inspection-fees/${feeA.id}/collect`, headers: auth(adminToken), payload: { collectedBy: "TECHNICIAN", technicianId } });
    const feeB = await createFee();
    await app.inject({ method: "POST", url: `/api/inspection-fees/${feeB.id}/collect`, headers: auth(adminToken), payload: { collectedBy: "TECHNICIAN", technicianId } });

    const clearing = j(await app.inject({ method: "GET", url: "/api/accounting/clearing", headers: auth(adminToken) }));
    expect(clearing.reconciled).toBe(true);
    expect(Number(clearing.collectedTechnicianFees)).toBeGreaterThanOrEqual(500);
    expect(Number(clearing.glBalance)).toBe(Number(clearing.expectedBalance));

    // record a remittance covering BOTH fees
    const rem = j(
      await app.inject({
        method: "POST",
        url: "/api/accounting/remittances",
        headers: auth(adminToken),
        payload: { technicianId, amount: "500.00", currency: "EGP", method: "CASH", feeIds: [feeA.id, feeB.id], reference: "handover-1" },
      })
    );
    expect(rem.remittanceNumber).toMatch(/^REM-/);

    // receive it -> posts Dr Cash / Cr Clearing
    const receive = await app.inject({ method: "POST", url: `/api/accounting/remittances/${rem.id}/receive`, headers: auth(adminToken), payload: {} });
    expect(receive.statusCode).toBe(200);
    const remDetail = j(await app.inject({ method: "GET", url: `/api/accounting/remittances/${rem.id}`, headers: auth(adminToken) }));
    void remDetail;

    // clearing is still reconciled: fees collected - remittances
    const clearing2 = j(await app.inject({ method: "GET", url: "/api/accounting/clearing", headers: auth(adminToken) }));
    expect(clearing2.reconciled).toBe(true);

    // the remittance journal: Dr 1101 / Cr 1150
    const entry = await app.prisma.journalEntry.findFirst({
      where: { sourceType: "TECHNICIAN_CASH_REMITTANCE", sourceId: rem.id },
      include: { lines: { include: { account: true } } },
    });
    expect(entry).toBeTruthy();
    const codes = entry!.lines.map((l) => [l.account.code, new Prisma.Decimal(l.debit).toFixed(2), new Prisma.Decimal(l.credit).toFixed(2)] as const);
    expect(codes).toContainEqual(["1101", "500.00", "0.00"]);
    expect(codes).toContainEqual(["1150", "0.00", "500.00"]);
  });

  it("rejects over-remittance", async () => {
    const fee = await createFee();
    await app.inject({ method: "POST", url: `/api/inspection-fees/${fee.id}/collect`, headers: auth(adminToken), payload: { collectedBy: "TECHNICIAN", technicianId } });
    // outstanding for this fee is 250; request 300 tied to it
    const res = await app.inject({
      method: "POST",
      url: "/api/accounting/remittances",
      headers: auth(adminToken),
      payload: { technicianId, amount: "300.00", currency: "EGP", method: "CASH", feeIds: [fee.id] },
    });
    expect(res.statusCode).toBe(400);
    expect(j(res).error.code).toBe("OVER_REMITTANCE");
  });

  it("rejects remitting ANOTHER technician's fees", async () => {
    // a second technician in the same world
    const tech2 = await app.prisma.technician.create({
      data: { tenantId: appTenantId, code: "TEC-00002", fullName: "Other Tech", mobile: "01000000003", technicianType: "EMPLOYEE" },
    });
    const fee = await createFee();
    await app.inject({ method: "POST", url: `/api/inspection-fees/${fee.id}/collect`, headers: auth(adminToken), payload: { collectedBy: "TECHNICIAN", technicianId } });
    const res = await app.inject({
      method: "POST",
      url: "/api/accounting/remittances",
      headers: auth(adminToken),
      payload: { technicianId: tech2.id, amount: "250.00", currency: "EGP", method: "CASH", feeIds: [fee.id] },
    });
    expect(res.statusCode).toBe(400);
    expect(j(res).error.code).toBe("FEE_NOT_OUTSTANDING");
  });

  it("a fee cannot be tied to two concurrent remittances", async () => {
    const fee = await createFee();
    await app.inject({ method: "POST", url: `/api/inspection-fees/${fee.id}/collect`, headers: auth(adminToken), payload: { collectedBy: "TECHNICIAN", technicianId } });
    const first = await app.inject({
      method: "POST",
      url: "/api/accounting/remittances",
      headers: auth(adminToken),
      payload: { technicianId, amount: "250.00", currency: "EGP", method: "CASH", feeIds: [fee.id] },
    });
    expect(first.statusCode).toBe(201);
    // second remittance re-using the same fee
    const second = await app.inject({
      method: "POST",
      url: "/api/accounting/remittances",
      headers: auth(adminToken),
      payload: { technicianId, amount: "250.00", currency: "EGP", method: "CASH", feeIds: [fee.id] },
    });
    expect(second.statusCode).toBe(409);
    expect(j(second).error.code).toBe("FEE_ALREADY_REMITTED");
    // cancel the draft to leave clean state
    const cancel = await app.inject({ method: "POST", url: `/api/accounting/remittances/${j(first).id}/cancel`, headers: auth(adminToken), payload: {} });
    expect(cancel.statusCode).toBe(200);
  });
});

describe("control-account reconciliation", () => {
  it("technician open items equal the payable control balance (with deductions formula)", async () => {
    const rec = j(await app.inject({ method: "GET", url: "/api/accounting/reconciliation", headers: auth(adminToken) }));
    const tech = rec.controls.find((c: { account: string }) => c.account.startsWith("2120"));
    expect(tech).toBeTruthy();
    expect(tech.reconciled).toBe(true);
    // AR/AP controls reconcile in this world (no documents / no opening rows)
    for (const c of rec.controls) {
      expect(c.reconciled).toBe(true);
    }
  });
});
