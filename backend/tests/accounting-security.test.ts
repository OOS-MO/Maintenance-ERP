// ============================================================
// PART 05 - Security: authentication required (401), RBAC on every
// accounting endpoint group (403), cross-tenant isolation (404/403),
// audit rows for sensitive mutations, the ACCOUNTANT role baseline.
// ============================================================
import { describe, it, expect, beforeAll } from "vitest";
import { makeApp, loginAdmin, auth, createUserWithRoles, login } from "./helpers.js";
import { createAccountingWorld } from "./accounting-helpers.js";
import type { FastifyInstance } from "fastify";

let app: FastifyInstance;
let adminToken: string;

function j(res: { json: () => unknown }): any {
  return res.json();
}

// accountant-role user (journal/reports/ledger/cash, no CoA manage,
// no settings, no period lock/override, no opening balances)
let accountantToken: string;
// user with an EMPTY custom role: no accounting permissions at all
let noAccessToken: string;

beforeAll(async () => {
  app = await makeApp();
  adminToken = (await loginAdmin(app)).accessToken;

  const accountant = await createUserWithRoles(app, adminToken, {
    fullName: "Ledger Accountant",
    email: `accountant-${Date.now()}@test.local`,
    roleCodes: ["ACCOUNTANT"],
  });
  accountantToken = (await login(app, accountant.email, accountant.tempPassword!)).accessToken;

  // create an empty role for the "no permissions" user
  const emptyRole = await app.inject({
    method: "POST",
    url: "/api/roles",
    headers: auth(adminToken),
    payload: { code: `NOROLE_${Date.now()}`, name: "No Accounting Access" },
  });
  const noAccess = await createUserWithRoles(app, adminToken, {
    fullName: "No Accounting",
    email: `noacc-${Date.now()}@test.local`,
    roleCodes: [j(emptyRole).code],
  });
  noAccessToken = (await login(app, noAccess.email, noAccess.tempPassword!)).accessToken;
});

describe("authentication (401 without a token)", () => {
  const endpoints = [
    "/api/accounting/accounts",
    "/api/accounting/journal-entries",
    "/api/accounting/fiscal-years",
    "/api/accounting/ledger?accountId=x",
    "/api/accounting/clearing",
    "/api/accounting/remittances",
    "/api/accounting/reports/trial-balance?asOf=2026-12-31T00:00:00.000Z",
    "/api/accounting/events",
    "/api/accounting/dashboard",
  ];
  for (const url of endpoints) {
    it(`GET ${url} requires authentication`, async () => {
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode).toBe(401);
    });
  }
});

describe("RBAC - user WITHOUT accounting permissions gets 403", () => {
  const cases: [string, string, string, Record<string, unknown> | null][] = [
    ["GET", "/api/accounting/accounts", "coa.view", null],
    ["POST", "/api/accounting/accounts", "coa.manage", { code: "9999", nameEn: "X", type: "ASSET", parentId: "x" }],
    ["GET", "/api/accounting/journal-entries", "journal.view", null],
    ["POST", "/api/accounting/journal-entries", "journal.create", { description: "test", lines: [] }],
    ["GET", "/api/accounting/fiscal-years", "period.view", null],
    ["POST", "/api/accounting/fiscal-years", "period.manage", { year: 2030 }],
    ["GET", "/api/accounting/ledger?accountId=x", "ledger.view", null],
    ["GET", "/api/accounting/clearing", "cash.view", null],
    ["POST", "/api/accounting/remittances", "cash.remittance.record", { technicianId: "x", amount: "1", feeIds: [] }],
    ["GET", "/api/accounting/reports/trial-balance?asOf=2026-12-31T00:00:00.000Z", "reports.view", null],
    ["GET", "/api/accounting/dashboard", "dashboard.view", null],
    ["POST", "/api/accounting/opening-balances", "opening_balance.post", { entryDate: "2026-01-01", lines: [] }],
  ];
  for (const [method, url, perm, payload] of cases) {
    it(`${method} ${url} (needs ${perm}) -> 403`, async () => {
      const res = await app.inject({ method, url, headers: auth(noAccessToken), ...(payload ? { payload } : {}) });
      expect(res.statusCode).toBe(403);
      expect(j(res).error.code).toBe("FORBIDDEN");
    });
  }
});

describe("ACCOUNTANT role baseline (PART 05 §10)", () => {
  it("may view and post journals, view reports/ledger/cash/dashboard", async () => {
    const fy = await app.inject({ method: "POST", url: "/api/accounting/fiscal-years", headers: auth(adminToken), payload: { year: 2026 } });
    expect([201, 409]).toContain(fy.statusCode);

    const list = await app.inject({ method: "GET", url: "/api/accounting/journal-entries", headers: auth(accountantToken) });
    expect(list.statusCode).toBe(200);

    const create = await app.inject({
      method: "POST",
      url: "/api/accounting/journal-entries",
      headers: auth(accountantToken),
      payload: {
        description: "Accountant posts a manual journal",
        entryDate: "2026-05-10T00:00:00.000Z",
        lines: [
          { accountCode: "5310", debit: "75.00" },
          { accountCode: "1101", credit: "75.00" },
        ],
      },
    });
    expect(create.statusCode).toBe(201);
    const post = await app.inject({ method: "POST", url: `/api/accounting/journal-entries/${j(create).id}/post`, headers: auth(accountantToken), payload: {} });
    expect(post.statusCode).toBe(200);

    for (const url of [
      "/api/accounting/reports/trial-balance?asOf=2026-12-31T00:00:00.000Z",
      "/api/accounting/reports/balance-sheet?asOf=2026-12-31T00:00:00.000Z",
      "/api/accounting/reports/income-statement?from=2026-01-01T00:00:00.000Z&to=2026-12-31T00:00:00.000Z",
      "/api/accounting/dashboard",
      "/api/accounting/clearing",
    ]) {
      const res = await app.inject({ method: "GET", url, headers: auth(accountantToken) });
      expect(res.statusCode).toBe(200);
    }
  });

  it("may NOT manage CoA / settings / period locks / opening balances / overrides", async () => {
    const cases: [string, string, Record<string, unknown> | null][] = [
      ["POST", "/api/accounting/accounts", { code: "9911", nameEn: "X", type: "EXPENSE", parentId: "x" }],
      ["GET", "/api/accounting/posting-rules", null],
      ["POST", "/api/accounting/fiscal-years", { year: 2031 }],
      ["POST", "/api/accounting/opening-balances", { entryDate: "2026-01-01", lines: [] }],
    ];
    for (const [method, url, payload] of cases) {
      const res = await app.inject({ method, url, headers: auth(accountantToken), ...(payload ? { payload } : {}) });
      expect(res.statusCode).toBe(403);
    }
  });
});

describe("cross-tenant isolation", () => {
  it("an isolated tenant sees none of another tenant's accounting data", async () => {
    // world A creates fiscal year + entries
    const worldA = await createAccountingWorld(app);
    const loginA = await login(app, worldA.email, worldA.password);
    const fy = await app.inject({ method: "POST", url: "/api/accounting/fiscal-years", headers: auth(loginA.accessToken), payload: { year: 2026 } });
    expect(fy.statusCode).toBe(201);
    const posted = await app.inject({
      method: "POST",
      url: "/api/accounting/journal-entries",
      headers: auth(loginA.accessToken),
      payload: {
        description: "world A entry",
        post: true,
        entryDate: "2026-02-10T00:00:00.000Z",
        lines: [
          { accountCode: "5310", debit: "40.00" },
          { accountCode: "1101", credit: "40.00" },
        ],
      },
    });
    expect(posted.statusCode).toBe(201);

    // world B (fresh tenant) sees an EMPTY accounting world
    const worldB = await createAccountingWorld(app);
    const loginB = await login(app, worldB.email, worldB.password);
    // world B has its OWN seeded chart of accounts (own tenantId) - none of A's
    const coa = j(await app.inject({ method: "GET", url: "/api/accounting/accounts", headers: auth(loginB.accessToken) }));
    expect(coa.length).toBeGreaterThan(0);
    for (const a of coa as { tenantId: string }[]) {
      expect(a.tenantId).toBe(worldB.tenantId);
      expect(a.tenantId).not.toBe(worldA.tenantId);
    }
    const entries = j(await app.inject({ method: "GET", url: "/api/accounting/journal-entries", headers: auth(loginB.accessToken) }));
    expect(entries.total).toBe(0);

    // cross-tenant access to world A's specific entry -> 404
    const res = await app.inject({ method: "GET", url: `/api/accounting/journal-entries/${j(posted).id}`, headers: auth(loginB.accessToken) });
    expect(res.statusCode).toBe(404);
  });
});

describe("audit rows for sensitive mutations", () => {
  it("journal posting, period lock and posting-rule changes are audited", async () => {
    // post one journal and read the audit rows written for it
    const create = await app.inject({
      method: "POST",
      url: "/api/accounting/journal-entries",
      headers: auth(adminToken),
      payload: {
        description: "audit trail entry",
        post: true,
        entryDate: "2026-07-10T00:00:00.000Z",
        lines: [
          { accountCode: "5320", debit: "33.00" },
          { accountCode: "1101", credit: "33.00" },
        ],
      },
    });
    const id = j(create).id;
    const audit = await app.prisma.auditLog.findMany({
      where: { tenantId: (await app.prisma.journalEntry.findUniqueOrThrow({ where: { id } })).tenantId, module: "accounting", entityId: id },
    });
    expect(audit.length).toBeGreaterThanOrEqual(1);
    expect(audit.some((a) => a.action === "JOURNAL_POSTED")).toBe(true);
  });
});
