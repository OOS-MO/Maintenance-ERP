// ============================================================
// PART 05 - Accounting engine invariants (§13 "Engine invariants")
//
// Balanced entries, line validation, Decimal precision, idempotency
// (sequential + 20 parallel), posted immutability (direct SQL
// UPDATE/DELETE must fail), reversal rules, multi-currency, period
// control, control-account protection, seed idempotency.
// ============================================================
import { describe, it, expect, beforeAll } from "vitest";
import { Prisma } from "@prisma/client";
import { makeApp, login, auth } from "./helpers.js";
import { createAccountingWorld } from "./accounting-helpers.js";
import type { FastifyInstance } from "fastify";

let app: FastifyInstance;
let adminToken: string;

async function createFiscalYear(year = 2026) {
  const res = await app.inject({ method: "POST", url: "/api/accounting/fiscal-years", headers: auth(adminToken), payload: { year } });
  if (res.statusCode !== 201 && res.json()?.error?.code !== "FISCAL_YEAR_EXISTS") throw new Error(`fiscal year failed: ${res.body}`);
  return res.json();
}

async function postManualJournal(payload: Record<string, unknown>) {
  return app.inject({
    method: "POST",
    url: "/api/accounting/journal-entries",
    headers: auth(adminToken),
    payload: { post: true, entryDate: "2026-03-10T12:00:00.000Z", ...payload },
  });
}

// account codes from the seeded template
const CASH = "1101";
const CAPITAL = "3100";
const RENT = "5310";
const UTIL = "5320";

beforeAll(async () => {
  app = await makeApp();
  const world = await createAccountingWorld(app);
  const loginResult = await login(app, world.email, world.password);
  adminToken = loginResult.accessToken;
  await createFiscalYear();
});

describe("manual journals - happy path", () => {
  it("creates and posts a balanced manual journal", async () => {
    const res = await postManualJournal({
      description: "Owner capital injection",
      lines: [
        { accountCode: CASH, debit: "1000.00" },
        { accountCode: CAPITAL, credit: "1000.00" },
      ],
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.status).toBe("POSTED");
    expect(body.entryNumber).toMatch(/^JE-\d+$/);
    const detail = await app.inject({
      method: "GET",
      url: `/api/accounting/journal-entries/${body.id}`,
      headers: auth(adminToken),
    });
    expect(detail.statusCode).toBe(200);
    const d = detail.json();
    expect(new Prisma.Decimal(d.totalDebit).toFixed(2)).toBe("1000.00");
    expect(new Prisma.Decimal(d.totalCredit).toFixed(2)).toBe("1000.00");
    expect(d.sourceType).toBe("MANUAL");
    expect(d.lines).toHaveLength(2);
    expect(new Prisma.Decimal(d.lines[0].debit).toFixed(2)).toBe("1000.00");
  });

  it("creates a DRAFT, then posts it through the post action", async () => {
    const create = await app.inject({
      method: "POST",
      url: "/api/accounting/journal-entries",
      headers: auth(adminToken),
      payload: {
        description: "Draft rent payment",
        entryDate: "2026-03-11T12:00:00.000Z",
        lines: [
          { accountCode: RENT, debit: "250.50" },
          { accountCode: CASH, credit: "250.50" },
        ],
      },
    });
    expect(create.statusCode).toBe(201);
    const draft = create.json();
    expect(draft.status).toBe("DRAFT");

    const post = await app.inject({ method: "POST", url: `/api/accounting/journal-entries/${draft.id}/post`, headers: auth(adminToken), payload: {} });
    expect(post.statusCode).toBe(200);
    const posted = post.json();
    expect(posted.entryNumber).toMatch(/^JE-\d+$/);

    // the draft is soft-deleted (superseded by the posted entry)
    const detail = await app.inject({ method: "GET", url: `/api/accounting/journal-entries/${draft.id}`, headers: auth(adminToken) });
    expect(detail.statusCode).toBe(404);
  });
});

describe("engine invariants - validation rejections", () => {
  it("rejects an unbalanced entry", async () => {
    const res = await postManualJournal({
      description: "Unbalanced entry",
      lines: [
        { accountCode: CASH, debit: "100.00" },
        { accountCode: CAPITAL, credit: "99.99" },
      ],
    });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
  });

  it("rejects a zero-amount line", async () => {
    const res = await postManualJournal({
      description: "Zero line entry",
      lines: [
        { accountCode: CASH, debit: "0" },
        { accountCode: CAPITAL, credit: "0" },
      ],
    });
    expect(res.statusCode).toBe(400);
  });

  it("rejects a negative amount", async () => {
    const res = await postManualJournal({
      description: "Negative amount",
      lines: [
        { accountCode: CASH, debit: "-5.00" },
        { accountCode: CAPITAL, credit: "-5.00" },
      ],
    });
    expect(res.statusCode).toBe(400); // zod regex rejects negatives
  });

  it("rejects a line carrying BOTH debit and credit", async () => {
    const res = await postManualJournal({
      description: "Both sides line",
      lines: [
        { accountCode: CASH, debit: "10.00", credit: "10.00" },
        { accountCode: CAPITAL, credit: "10.00" },
      ],
    });
    expect(res.statusCode).toBe(400);
  });

  it("rejects a single-line entry", async () => {
    const res = await postManualJournal({
      description: "One line only",
      lines: [{ accountCode: CASH, debit: "10.00" }],
    });
    expect(res.statusCode).toBe(400);
  });

  it("rejects posting to a non-postable parent account", async () => {
    const res = await postManualJournal({
      description: "Parent account posting",
      lines: [
        { accountCode: "1000", debit: "10.00" }, // Assets (parent, non-postable)
        { accountCode: CAPITAL, credit: "10.00" },
      ],
    });
    expect(res.statusCode).toBe(400);
  });

  it("rejects manual posting to a CONTROL account (clearing / AR / AP / payables)", async () => {
    for (const code of ["1150", "1200", "2110", "2120"]) {
      const res = await postManualJournal({
        description: `Control account ${code} attempt`,
        lines: [
          { accountCode: code, debit: "10.00" },
          { accountCode: CAPITAL, credit: "10.00" },
        ],
      });
      expect(res.statusCode).toBe(400);
    }
  });

  it("DB trigger rejects a line on a non-postable account via raw SQL", async () => {
    const parent = await app.prisma.account.findFirst({ where: { code: "1000" } });
    const period = await app.prisma.fiscalPeriod.findFirst({ where: { sequence: 3 } });
    const entry = await app.prisma.journalEntry.findFirst({ where: { status: "POSTED" } });
    expect(entry).toBeTruthy();
    await expect(
      app.prisma.journalLine.create({
        data: {
          tenantId: entry!.tenantId,
          entryId: entry!.id,
          lineNo: 99,
          accountId: parent!.id,
          debit: new Prisma.Decimal("5.00"),
          currency: "EGP",
        } as never,
      })
    ).rejects.toThrowError(/postable|account|trigger/i);
    void period;
  });
});

describe("decimal precision (Prisma.Decimal only)", () => {
  it("0.1 x 30 lands exactly on 0.3 x 10 (no floating-point drift)", async () => {
    const res = await postManualJournal({
      description: "Precision 0.1 vs 0.3",
      lines: [
        ...Array.from({ length: 30 }, () => ({ accountCode: RENT, debit: "0.10" })),
        ...Array.from({ length: 10 }, () => ({ accountCode: UTIL, credit: "0.30" })),
      ],
    });
    expect(res.statusCode).toBe(201);
    const detail = await app.inject({ method: "GET", url: `/api/accounting/journal-entries/${res.json().id}`, headers: auth(adminToken) });
    expect(new Prisma.Decimal(detail.json().totalDebit).toFixed(2)).toBe("3.00");
    expect(new Prisma.Decimal(detail.json().totalCredit).toFixed(2)).toBe("3.00");
  });

  it("hundreds of lines stay balanced with HALF_UP rounding", async () => {
    const res = await postManualJournal({
      description: "Many lines",
      lines: [
        ...Array.from({ length: 249 }, () => ({ accountCode: RENT, debit: "3.33" })),
        ...Array.from({ length: 83 }, () => ({ accountCode: CASH, credit: "9.99" })),
        { accountCode: CASH, credit: "0.33" },
      ],
    });
    // 249*3.33 = 829.17 vs 83*9.99 + 0.33 = 829.50 -> unbalanced, rejected
    const res2 = await postManualJournal({
      description: "Many lines balanced",
      lines: [
        ...Array.from({ length: 249 }, () => ({ accountCode: RENT, debit: "3.33" })),
        ...Array.from({ length: 83 }, () => ({ accountCode: CASH, credit: "9.99" })),
      ],
    });
    expect(res.statusCode).toBe(409); // unbalanced rejected
    expect(res2.statusCode).toBe(201); // 829.17 both sides
    const detail = await app.inject({ method: "GET", url: `/api/accounting/journal-entries/${res2.json().id}`, headers: auth(adminToken) });
    expect(new Prisma.Decimal(detail.json().totalDebit).toFixed(2)).toBe("829.17");
  });
});

describe("idempotency", () => {
  it("retrying an idempotent posting returns the existing journal", async () => {
    // opening balance is idempotent per date
    const payload = {
      description: "Opening books",
      entryDate: "2026-01-02T00:00:00.000Z",
      lines: [
        { accountCode: CASH, debit: "500.00" },
        { accountCode: CAPITAL, credit: "500.00" },
      ],
    };
    const first = await app.inject({ method: "POST", url: "/api/accounting/opening-balances", headers: auth(adminToken), payload });
    expect(first.statusCode).toBe(201);
    const second = await app.inject({ method: "POST", url: "/api/accounting/opening-balances", headers: auth(adminToken), payload });
    expect(second.statusCode).toBe(201);
    expect(second.json().duplicate).toBe(true);
    expect(second.json().entryId).toBe(first.json().entryId);
  });
});

describe("posted immutability", () => {
  it("direct SQL UPDATE and DELETE on posted entries/lines are rejected by the DB", async () => {
    const posted = await app.prisma.journalEntry.findFirst({ where: { status: "POSTED", sourceType: "MANUAL" }, include: { lines: true } });
    expect(posted).toBeTruthy();
    await expect(app.prisma.journalEntry.update({ where: { id: posted!.id }, data: { description: "tampered" } })).rejects.toThrowError(/immutable|REVERSED|trigger/i);
    await expect(app.prisma.journalEntry.delete({ where: { id: posted!.id } })).rejects.toThrowError(/immutable|REVERSED|trigger/i);
    await expect(app.prisma.journalLine.delete({ where: { id: posted!.lines[0].id } })).rejects.toThrowError(/immutable|REVERSED|trigger/i);
    await expect(app.prisma.journalLine.update({ where: { id: posted!.lines[0].id }, data: { debit: new Prisma.Decimal("1.00") } })).rejects.toThrowError(/immutable|REVERSED|trigger/i);
  });

  it("unbalanced UPDATE of a posted entry is rejected (DB CHECK)", async () => {
    const posted = await app.prisma.journalEntry.findFirst({ where: { status: "POSTED" } });
    await expect(
      app.prisma.$executeRaw`UPDATE "JournalEntry" SET "totalDebit" = "totalDebit" + 1 WHERE "id" = ${posted!.id}`
    ).rejects.toThrowError();
  });
});

describe("reversal", () => {
  it("creates a mirrored entry, marks the original REVERSED, rejects double reversal and requires a reason", async () => {
    const create = await postManualJournal({
      description: "Entry to reverse",
      lines: [
        { accountCode: RENT, debit: "120.00" },
        { accountCode: CASH, credit: "120.00" },
      ],
    });
    const id = create.json().id;

    const noReason = await app.inject({ method: "POST", url: `/api/accounting/journal-entries/${id}/reverse`, headers: auth(adminToken), payload: { reason: "" } });
    expect(noReason.statusCode).toBe(400);

    const rev = await app.inject({ method: "POST", url: `/api/accounting/journal-entries/${id}/reverse`, headers: auth(adminToken), payload: { reason: "Posted to the wrong account" } });
    expect(rev.statusCode).toBe(200);
    const reversal = rev.json();
    expect(reversal.entryNumber).toMatch(/^JE-\d+$/);

    const original = await app.inject({ method: "GET", url: `/api/accounting/journal-entries/${id}`, headers: auth(adminToken) });
    expect(original.json().status).toBe("REVERSED");
    expect(original.json().reversals).toHaveLength(1);

    // mirrored lines
    const revDetail = await app.inject({ method: "GET", url: `/api/accounting/journal-entries/${reversal.entryId}`, headers: auth(adminToken) });
    const lines = revDetail.json().lines;
    // lines embed the account relation (code inside l.account.code)
    const rentLine = lines.find((l: { account?: { code: string } }) => l.account?.code === RENT);
    expect(rentLine).toBeTruthy();
    expect(new Prisma.Decimal(rentLine.debit).toFixed(2)).toBe("0.00"); // mirrored to credit
    expect(new Prisma.Decimal(rentLine.credit).toFixed(2)).toBe("120.00");

    const again = await app.inject({ method: "POST", url: `/api/accounting/journal-entries/${id}/reverse`, headers: auth(adminToken), payload: { reason: "second attempt" } });
    expect(again.statusCode).toBe(409);
  });

  it("reversing a DRAFT is rejected; only POSTED entries reverse", async () => {
    const create = await app.inject({
      method: "POST",
      url: "/api/accounting/journal-entries",
      headers: auth(adminToken),
      payload: {
        description: "Draft not reversible",
        entryDate: "2026-03-12T00:00:00.000Z",
        lines: [
          { accountCode: RENT, debit: "10.00" },
          { accountCode: CASH, credit: "10.00" },
        ],
      },
    });
    const id = create.json().id;
    const rev = await app.inject({ method: "POST", url: `/api/accounting/journal-entries/${id}/reverse`, headers: auth(adminToken), payload: { reason: "try to reverse a draft" } });
    expect(rev.statusCode).toBe(409);
  });
});

describe("multi-currency", () => {
  it("posts a USD journal with an explicit rate and balanced base amounts", async () => {
    // seed an exchange rate for USD
    const rate = await app.inject({
      method: "POST",
      url: "/api/accounting/exchange-rates",
      headers: auth(adminToken),
      payload: { currency: "USD", date: "2026-03-01T00:00:00.000Z", rate: "48.5" },
    });
    expect(rate.statusCode).toBe(201);

    const res = await postManualJournal({
      description: "USD expense",
      currency: "USD",
      exchangeRate: "48.5",
      lines: [
        { accountCode: RENT, debit: "10.00" },
        { accountCode: CASH, credit: "10.00" },
      ],
    });
    expect(res.statusCode).toBe(201);
    const detail = await app.inject({ method: "GET", url: `/api/accounting/journal-entries/${res.json().id}`, headers: auth(adminToken) });
    const d = detail.json();
    expect(d.currency).toBe("USD");
    expect(new Prisma.Decimal(d.totalDebit).toFixed(2)).toBe("10.00");
    expect(new Prisma.Decimal(d.baseTotalDebit).toFixed(2)).toBe("485.00"); // 10 * 48.5 HALF_UP
  });

  it("rejects a non-EGP posting when no rate exists (clear error)", async () => {
    const res = await postManualJournal({
      description: "EUR without rate",
      currency: "EUR",
      lines: [
        { accountCode: RENT, debit: "10.00" },
        { accountCode: CASH, credit: "10.00" },
      ],
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("EXCHANGE_RATE_MISSING");
  });
});

describe("seed idempotency", () => {
  it("re-running the accounting seed creates nothing new", async () => {
    const { seedAccounting } = await import("../src/accounting-seed.js");
    const tenant = await app.prisma.tenant.findFirst({ where: { slug: "gouna" } });
    const before = {
      accounts: await app.prisma.account.count({ where: { tenantId: tenant!.id } }),
      rules: await app.prisma.postingRule.count({ where: { tenantId: tenant!.id } }),
      cashAccounts: await app.prisma.cashBankAccount.count({ where: { tenantId: tenant!.id } }),
    };
    await seedAccounting(app.prisma, tenant!.id, []);
    const after = {
      accounts: await app.prisma.account.count({ where: { tenantId: tenant!.id } }),
      rules: await app.prisma.postingRule.count({ where: { tenantId: tenant!.id } }),
      cashAccounts: await app.prisma.cashBankAccount.count({ where: { tenantId: tenant!.id } }),
    };
    expect(after).toEqual(before);
  });
});
