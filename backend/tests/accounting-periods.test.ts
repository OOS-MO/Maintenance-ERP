// ============================================================
// PART 05 - Fiscal periods: creation (12 monthly periods, atomic),
// overlap prevention, lock/soft-close/unlock with permission +
// reason + reopenCount, the year-end closing entry (revenue/expense
// zeroed into Retained Earnings), and posting date control.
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

async function manualJournal(lines: Record<string, string>[], extra: Record<string, unknown> = {}) {
  return app.inject({
    method: "POST",
    url: "/api/accounting/journal-entries",
    headers: auth(adminToken),
    payload: {
      description: "period test entry",
      post: true,
      entryDate: "2026-06-10T12:00:00.000Z",
      lines,
      ...extra,
    },
  });
}

beforeAll(async () => {
  app = await makeApp();
  const world = await createAccountingWorld(app);
  const loginResult = await login(app, world.email, world.password);
  adminToken = loginResult.accessToken;
  const fy = await app.inject({ method: "POST", url: "/api/accounting/fiscal-years", headers: auth(adminToken), payload: { year: 2026 } });
  if (fy.statusCode !== 201 && j(fy).error?.code !== "FISCAL_YEAR_EXISTS") throw new Error(fy.body);
});

describe("fiscal year creation", () => {
  it("creates 12 monthly periods atomically, Jan-01 to Dec-31 (Q1)", async () => {
    const years = j(await app.inject({ method: "GET", url: "/api/accounting/fiscal-years", headers: auth(adminToken) }));
    const y2026 = years.find((y: { label: string }) => y.label === "2026");
    expect(y2026).toBeTruthy();
    expect(y2026.periods).toHaveLength(12);
    expect(y2026.periods[0].startDate).toContain("2026-01-01");
    expect(y2026.periods[11].endDate).toContain("2027-01-01");
    // half-open ranges: no gaps between consecutive periods
    for (let i = 1; i < 12; i++) {
      expect(new Date(y2026.periods[i].startDate).getTime()).toBe(new Date(y2026.periods[i - 1].endDate).getTime());
    }
  });

  it("rejects duplicate year and overlapping years (DB trigger)", async () => {
    const dup = await app.inject({ method: "POST", url: "/api/accounting/fiscal-years", headers: auth(adminToken), payload: { year: 2026 } });
    expect(dup.statusCode).toBe(409);
    // direct overlap attempt through Prisma (trigger defence-in-depth)
    const existing = await app.prisma.fiscalYear.findFirstOrThrow({ where: { label: "2026" } });
    await expect(
      app.prisma.fiscalPeriod.create({
        data: { tenantId: existing.tenantId, yearId: existing.id, sequence: 99, startDate: new Date("2026-02-10"), endDate: new Date("2026-02-20") },
      })
    ).rejects.toThrowError(/overlap/i);
  });
});

describe("period status control", () => {
  it("LOCKED period rejects posting; OPEN accepts", async () => {
    const years = j(await app.inject({ method: "GET", url: "/api/accounting/fiscal-years", headers: auth(adminToken) }));
    const y2026 = years.find((y: { label: string }) => y.label === "2026");
    const jan = y2026.periods.find((p: { sequence: number }) => p.sequence === 1);
    // current date is Dec 2026 -> December (12) is OPEN; January is past but OPEN by default
    const lock = await app.inject({ method: "POST", url: `/api/accounting/periods/${jan.id}/lock`, headers: auth(adminToken), payload: { reason: "books finalized for January" } });
    expect(lock.statusCode).toBe(200);

    const rejected = await manualJournal([
      { accountCode: "5310", debit: "10.00" },
      { accountCode: "1101", credit: "10.00" },
    ], { entryDate: "2026-01-15T12:00:00.000Z" });
    expect(rejected.statusCode).toBe(409);
    expect(j(rejected).error.code).toBe("PERIOD_LOCKED");

    const ok = await manualJournal([
      { accountCode: "5310", debit: "10.00" },
      { accountCode: "1101", credit: "10.00" },
    ], { entryDate: "2026-06-10T12:00:00.000Z" });
    expect(ok.statusCode).toBe(201);

    // unlock with permission + reason; reopenCount increments
    const unlock = await app.inject({ method: "POST", url: `/api/accounting/periods/${jan.id}/unlock`, headers: auth(adminToken), payload: { reason: "late adjustment approved by owner" } });
    expect(unlock.statusCode).toBe(200);
    expect(j(unlock).reopenCount).toBeGreaterThanOrEqual(1);
    // posting into the reopened period works again
    const repost = await manualJournal([
      { accountCode: "5310", debit: "5.00" },
      { accountCode: "1101", credit: "5.00" },
    ], { entryDate: "2026-01-20T12:00:00.000Z" });
    expect(repost.statusCode).toBe(201);
  });

  it("SOFT_CLOSED requires override permission + reason (audit-traced)", async () => {
    const years = j(await app.inject({ method: "GET", url: "/api/accounting/fiscal-years", headers: auth(adminToken) }));
    const y2026 = years.find((y: { label: string }) => y.label === "2026");
    const feb = y2026.periods.find((p: { sequence: number }) => p.sequence === 2);
    await app.inject({ method: "POST", url: `/api/accounting/periods/${feb.id}/soft-close`, headers: auth(adminToken), payload: {} });

    const refused = await manualJournal([
      { accountCode: "5310", debit: "10.00" },
      { accountCode: "1101", credit: "10.00" },
    ], { entryDate: "2026-02-10T12:00:00.000Z" });
    expect(refused.statusCode).toBe(409);
    expect(j(refused).error.code).toBe("PERIOD_SOFT_CLOSED_OVERRIDE_REQUIRED");

    const allowed = await manualJournal(
      [
        { accountCode: "5310", debit: "10.00" },
        { accountCode: "1101", credit: "10.00" },
      ],
      { entryDate: "2026-02-10T12:00:00.000Z", overrideReason: "late supplier invoice, owner-approved" }
    );
    expect(allowed.statusCode).toBe(201);
    const entry = await app.prisma.journalEntry.findFirstOrThrow({ where: { id: j(allowed).id } });
    expect(entry.overrideReason).toContain("owner-approved");
  });

  it("opening balances may post into a LOCKED period (Q7 exception)", async () => {
    const years = j(await app.inject({ method: "GET", url: "/api/accounting/fiscal-years", headers: auth(adminToken) }));
    const y2026 = years.find((y: { label: string }) => y.label === "2026");
    const jan = y2026.periods.find((p: { sequence: number }) => p.sequence === 1);
    await app.inject({ method: "POST", url: `/api/accounting/periods/${jan.id}/lock`, headers: auth(adminToken), payload: { reason: "lock again" } });
    const opening = await app.inject({
      method: "POST",
      url: "/api/accounting/opening-balances",
      headers: auth(adminToken),
      payload: {
        description: "Opening balances",
        entryDate: "2026-01-05T00:00:00.000Z",
        lines: [
          { accountCode: "1101", debit: "1000.00" },
          { accountCode: "1200", debit: "300.00" },
          { accountCode: "2110", credit: "200.00" },
          { accountCode: "3100", credit: "1100.00" },
        ],
      },
    });
    expect(opening.statusCode).toBe(201);
    // unlock jan again for other tests
    await app.inject({ method: "POST", url: `/api/accounting/periods/${jan.id}/unlock`, headers: auth(adminToken), payload: { reason: "test cleanup reopen" } });
  });
});

describe("year-end closing entry", () => {
  it("preview shows balances; close zeroes revenue/expense into Retained Earnings and closes the year", async () => {
    // ensure a fresh year with known content: use 2027
    const fy = await app.inject({ method: "POST", url: "/api/accounting/fiscal-years", headers: auth(adminToken), payload: { year: 2027 } });
    expect([201, 409]).toContain(fy.statusCode);

    // revenue 600 in 2027, expense 250 in 2027
    await manualJournal([{ accountCode: "1101", debit: "600.00" }, { accountCode: "4110", credit: "600.00" }], { entryDate: "2027-03-10T12:00:00.000Z" });
    await manualJournal([{ accountCode: "5310", debit: "250.00" }, { accountCode: "1101", credit: "250.00" }], { entryDate: "2027-04-10T12:00:00.000Z" });

    const years = j(await app.inject({ method: "GET", url: "/api/accounting/fiscal-years", headers: auth(adminToken) }));
    const y2027 = years.find((y: { label: string }) => y.label === "2027");
    const dec = y2027.periods.find((p: { sequence: number }) => p.sequence === 12);

    const preview = j(await app.inject({ method: "GET", url: `/api/accounting/periods/${dec.id}/closing-preview`, headers: auth(adminToken) }));
    expect(preview.lines.length).toBeGreaterThanOrEqual(2);
    expect(Number(preview.netResultToRetainedEarnings)).toBe(350);

    await app.inject({ method: "POST", url: `/api/accounting/periods/${dec.id}/soft-close`, headers: auth(adminToken), payload: {} });
    const close = await app.inject({ method: "POST", url: `/api/accounting/periods/${dec.id}/close`, headers: auth(adminToken), payload: { reason: "2027 books closed" } });
    expect(close.statusCode).toBe(200);

    // revenue and expense accounts are now zero for 2027; retained earnings carries 350
    const is = j(
      await app.inject({
        method: "GET",
        url: "/api/accounting/reports/income-statement?from=2027-01-01T00:00:00.000Z&to=2028-01-01T00:00:00.000Z",
        headers: auth(adminToken),
      })
    );
    // closing entry dated in Dec 2027 zeroes the P&L for the full year window
    expect(Number(is.totalRevenue)).toBe(0);
    expect(Number(is.totalExpenses)).toBe(0);

    const tb = j(
      await app.inject({
        method: "GET",
        url: "/api/accounting/reports/trial-balance?asOf=2028-06-01T00:00:00.000Z",
        headers: auth(adminToken),
      })
    );
    expect(tb.balanced).toBe(true);
    const retained = tb.items.find((i: { code: string }) => i.code === "3200");
    expect(retained).toBeTruthy();
  });
});
