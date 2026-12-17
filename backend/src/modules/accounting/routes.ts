// ============================================================
// PART 05 - Accounting routes index.
//
// All accounting endpoints live under /api/accounting/*:
//   /accounts, /journal-entries, /opening-balances, /fiscal-years,
//   /periods, /ledger, /aging/*, /reconciliation, /cash-accounts,
//   /clearing, /remittances, /reports/*, /events, /posting-rules,
//   /exchange-rates, /cost-centers, /dashboard
// ============================================================
import type { FastifyInstance } from "fastify";
import coaRoutes from "./coa.js";
import journalRoutes from "./journals.js";
import openingBalanceRoutes from "./opening.js";
import periodRoutes from "./periods.js";
import ledgerRoutes from "./ledgers.js";
import cashRoutes from "./cash.js";
import reportRoutes from "./reports.js";
import adminRoutes from "./admin.js";

export default async function accountingRoutes(app: FastifyInstance) {
  // NOTE: registering every module on the SAME prefix (nested route
  // registration) keeps route paths flat: /api/accounting/accounts,
  // /api/accounting/journal-entries, /api/accounting/fiscal-years, ...
  await app.register(coaRoutes, { prefix: "/accounts" });
  await app.register(journalRoutes, { prefix: "/journal-entries" });
  await app.register(openingBalanceRoutes, { prefix: "/opening-balances" }); // Q7
  await app.register(periodRoutes, { prefix: "" });
  await app.register(ledgerRoutes, { prefix: "" });
  await app.register(cashRoutes, { prefix: "" });
  await app.register(reportRoutes, { prefix: "/reports" });
  await app.register(adminRoutes, { prefix: "" });
}
