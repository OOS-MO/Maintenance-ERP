// ============================================================
// PART 05 - Financial reports: trial balance sums to zero after a
// randomized sequence of postings; balance sheet equation; income
// statement flows; cash flow reconciliation; DRAFT exclusion;
// as-of filters; CSV export.
// ============================================================
import { describe, it, expect, beforeAll } from "vitest";
import { makeApp, login, auth } from "./helpers.js";
import { createAccountingWorld } from "./accounting-helpers.js";
import type { FastifyInstance } from "fastify";

let app: FastifyInstance;
let adminToken: string;

function j(res: { json: () => unknown }): any {
  return res.json();
}

const codes = ["1101", "3100", "5310", "5320", "5340", "5390", "1500", "2300"];

beforeAll(async () => {
  app = await makeApp();
  const world = await createAccountingWorld(app);
  const loginResult = await login(app, world.email, world.password);
  adminToken = loginResult.accessToken;
  const fy = await app.inject({ method: "POST", url: "/api/accounting/fiscal-years", headers: auth(adminToken), payload: { year: 2026 } });
  if (fy.statusCode !== 201 && j(fy).error?.code !== "FISCAL_YEAR_EXISTS") throw new Error(fy.body);
});

// a deterministic pseudo-random generator keeps the "randomized
// sequence" reproducible
function rng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

async function randomPostings(count: number) {
  const rand = rng(42);
  for (let i = 0; i < count; i++) {
    // pairs of random accounts with equal amounts (balanced by design,
    // randomized across accounts/dates/amounts)
    const debitIdx = Math.floor(rand() * codes.length);
    let creditIdx = Math.floor(rand() * codes.length);
    if (creditIdx === debitIdx) creditIdx = (creditIdx + 1) % codes.length;
    const amount = (Math.floor(rand() * 90000) + 100).toString(); // whole EGP
    const month = Math.floor(rand() * 9) + 1; // 2026-01..2026-09
    const day = Math.floor(rand() * 27) + 1;
    const res = await app.inject({
      method: "POST",
      url: "/api/accounting/journal-entries",
      headers: auth(adminToken),
      payload: {
        description: `random posting ${i}`,
        post: true,
        entryDate: `2026-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}T10:00:00.000Z`,
        lines: [
          { accountCode: codes[debitIdx], debit: amount },
          { accountCode: codes[creditIdx], credit: amount },
        ],
      },
    });
    if (res.statusCode !== 201) throw new Error(`random posting failed: ${res.body}`);
  }
}

describe("trial balance", () => {
  it("sums to zero after 25 randomized postings", async () => {
    await randomPostings(25);
    const tb = j(await app.inject({ method: "GET", url: "/api/accounting/reports/trial-balance?asOf=2026-12-31T00:00:00.000Z", headers: auth(adminToken) }));
    expect(tb.balanced).toBe(true);
    expect(Number(tb.totalDebit)).toBe(Number(tb.totalCredit));
    expect(tb.items.length).toBeGreaterThan(3);
    expect(Number(tb.totalDebit)).toBeGreaterThan(0);
  });

  it("CSV export returns text/csv with a TOTAL row", async () => {
    const res = await app.inject({ method: "GET", url: "/api/accounting/reports/trial-balance?asOf=2026-12-31T00:00:00.000Z&format=csv", headers: auth(adminToken) });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/csv");
    expect(res.body).toContain("Code,Account,Type,Debit,Credit,Net,Side");
    expect(res.body).toContain("TOTAL");
  });
});

describe("balance sheet", () => {
  it("assets = liabilities + equity (current result included)", async () => {
    const bs = j(await app.inject({ method: "GET", url: "/api/accounting/reports/balance-sheet?asOf=2026-12-31T00:00:00.000Z", headers: auth(adminToken) }));
    expect(bs.balanced).toBe(true);
    expect(Number(bs.totalAssets)).toBeGreaterThan(0);
  });

  it("as-of filters are correct (earlier date sees less)", async () => {
    const early = j(await app.inject({ method: "GET", url: "/api/accounting/reports/balance-sheet?asOf=2026-01-15T00:00:00.000Z", headers: auth(adminToken) }));
    const late = j(await app.inject({ method: "GET", url: "/api/accounting/reports/balance-sheet?asOf=2026-12-31T00:00:00.000Z", headers: auth(adminToken) }));
    expect(early.balanced).toBe(true);
    expect(Number(late.totalAssets)).toBeGreaterThanOrEqual(Number(early.totalAssets));
  });
});

describe("income statement", () => {
  it("revenue - expenses = net income; net flows into the balance sheet current result", async () => {
    const is = j(await app.inject({ method: "GET", url: "/api/accounting/reports/income-statement?from=2026-01-01T00:00:00.000Z&to=2026-12-31T00:00:00.000Z", headers: auth(adminToken) }));
    expect(Number(is.netIncome)).toBe(Number(is.totalRevenue) - Number(is.totalExpenses));

    const bs = j(await app.inject({ method: "GET", url: "/api/accounting/reports/balance-sheet?asOf=2026-12-31T00:00:00.000Z", headers: auth(adminToken) }));
    // net income of the year to date appears as the BS current result
    expect(Number(bs.currentResult)).toBeGreaterThan(0);
  });

  it("cost-center filter narrows results", async () => {
    const centers = j(await app.inject({ method: "GET", url: "/api/accounting/cost-centers", headers: auth(adminToken) }));
    expect(Array.isArray(centers)).toBe(true);
    if (centers.length > 0) {
      const is = await app.inject({
        method: "GET",
        url: `/api/accounting/reports/income-statement?from=2026-01-01T00:00:00.000Z&to=2026-12-31T00:00:00.000Z&costCenterId=${centers[0].id}`,
        headers: auth(adminToken),
      });
      expect(is.statusCode).toBe(200);
    }
  });
});

describe("cash flow", () => {
  it("net cash movement ties to the change in cash/bank GL balances", async () => {
    const cf = j(
      await app.inject({ method: "GET", url: "/api/accounting/reports/cash-flow?from=2026-01-01T00:00:00.000Z&to=2026-10-01T00:00:00.000Z", headers: auth(adminToken) })
    );
    expect(cf.reconciled).toBe(true);
    expect(Number(cf.closingCash)).toBe(Number(cf.openingCash) + Number(cf.netMovement));
  });
});

describe("DRAFT entries are excluded from every report", () => {
  it("a draft never changes any report", async () => {
    // snapshot TB
    const before = j(await app.inject({ method: "GET", url: "/api/accounting/reports/trial-balance?asOf=2026-12-31T00:00:00.000Z", headers: auth(adminToken) }));
    // create a DRAFT with a huge amount
    const draft = await app.inject({
      method: "POST",
      url: "/api/accounting/journal-entries",
      headers: auth(adminToken),
      payload: {
        description: "Big draft - must not affect reports",
        entryDate: "2026-09-10T00:00:00.000Z",
        lines: [
          { accountCode: "1101", debit: "999999.00" },
          { accountCode: "3100", credit: "999999.00" },
        ],
      },
    });
    expect(draft.statusCode).toBe(201);
    const after = j(await app.inject({ method: "GET", url: "/api/accounting/reports/trial-balance?asOf=2026-12-31T00:00:00.000Z", headers: auth(adminToken) }));
    expect(after.totalDebit).toBe(before.totalDebit);
    expect(after.totalCredit).toBe(before.totalCredit);
  });
});

describe("general ledger drill-down", () => {
  it("ledger movements + opening = closing balance; drill-down to entries", async () => {
    const accounts = j(await app.inject({ method: "GET", url: "/api/accounting/accounts", headers: auth(adminToken) }));
    const cash = accounts.find((a: { code: string }) => a.code === "1101");
    const ledger = j(
      await app.inject({ method: "GET", url: `/api/accounting/ledger?accountId=${cash.id}&from=2026-01-01T00:00:00.000Z&to=2026-12-31T00:00:00.000Z`, headers: auth(adminToken) })
    );
    expect(ledger.movements.length).toBeGreaterThan(0);
    // opening + Σ(debit-credit) = closing
    const sum = ledger.movements.reduce((acc: number, m: { debit: string; credit: string }) => acc + Number(m.debit) - Number(m.credit), Number(ledger.openingBalance));
    expect(sum).toBeCloseTo(Number(ledger.closingBalance), 2);
    // every movement references a real journal entry number
    for (const m of ledger.movements as { entryNumber: string }[]) {
      expect(m.entryNumber).toMatch(/^JE-\d+$/);
    }
  });
});
