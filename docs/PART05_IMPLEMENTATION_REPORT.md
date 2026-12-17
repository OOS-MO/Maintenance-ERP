# PART 05 — IMPLEMENTATION REPORT (v0.5.0)

**Date:** 2026-12-18 · **Baseline:** v0.4.0 (`28ae160`, 31 files / 243 tests) · **Result:** complete per the acceptance criteria below; regression re-verified after every subsystem.

## 1. What was delivered

### Database — migration `20261218100000_part05_accounting` (new only; existing migrations untouched)

New tables (15): `Account`, `FiscalYear`, `FiscalPeriod`, `JournalEntry`, `JournalLine`, `PostingRule`, `ExchangeRate`, `CostCenter`, `CostCenterLink`, `AccountingEvent`, `CashBankAccount` (the spec's BankAccount + CashAccount unified with a `kind` discriminator — documented decision), `TechnicianCashRemittance` + `TechnicianCashRemittanceFee`, `CustomerOpenItem`, `SupplierOpenItem`, `TechnicianOpenItem`. Additive columns: `InspectionFee.journalEntryId`, `TechnicianReward.journalEntryId` (unique).

DB-level defence in depth (all tested):
- CHECK: a POSTED entry balances in transaction AND base currency; totals non-negative;
- CHECK: line amounts non-negative; exactly one of debit/credit > 0 (zero lines rejected);
- TRIGGER `JournalEntry_immutable`: UPDATE/DELETE of POSTED/REVERSED entries rejected; the only sanctioned change is status POSTED→REVERSED (status/updatedAt/updatedBy exempt) performed by the reversal routine;
- TRIGGER `JournalLine_guard`: lines of non-DRAFT entries immutable;
- TRIGGER `JournalLine_account_check`: lines may only reference ACTIVE, postable accounts of the same tenant;
- TRIGGER `Account_change_guard`: code/type/parent immutable once an account has journal history;
- TRIGGERS `FiscalPeriod_no_overlap` / `FiscalYear_no_overlap`: no overlapping periods/years per tenant;
- UNIQUE `(tenantId, idempotencyKey)` (duplicate posting impossible at DB level), UNIQUE `(tenantId, entryNumber)`, UNIQUE `(tenantId, eventType, sourceId)` on events, UNIQUE `reversalOfId` (one reversal per original).

### Backend (`src/modules/accounting/`)

- **engine.ts** — the posting core: balance validation (tx + base), idempotency (retry returns the existing entry), period control (LOCKED rejected; SOFT_CLOSED needs override + reason; opening-balance exception Q7), Decimal-only money with HALF_UP 2dp base rounding (Q10), transactional posting with audit written inside the transaction, reversal engine (full/partial, mirrored lines, reason mandatory).
- **handlers.ts** — event handlers per business event (fee collection company/technician, waiver/cancel reversals, reward incentive/deduction + open items, remittance posting).
- **coa.ts, journals.ts (manual + drafts), opening.ts, periods.ts (years, lock/unlock, closing), ledgers.ts (GL, aging, reconciliation), cash.ts (cash/bank accounts, clearing invariant, remittances), reports.ts (TB/IS/BS/CF + CSV), admin.ts (event queue + retry, posting rules, FX rates, accounting settings, dashboard).**
- **Business hooks:** fee collect/waive/cancel, reward approve, quotation deduction — every accounting event row is written **in the same transaction** as the business change (outbox pattern), then processed after commit; failures land in the FAILED queue (retryable), never silently dropped.
- **Settings:** new `accounting` settings module (Q1/Q3/Q6/Q10 answers) + module-scoped read/write endpoints for accountants.

### RBAC (seeded, upsert-only; server-enforced)

18 new permissions (`accounting.coa.view/manage`, `journal.view/create/post/reverse`, `period.view/manage/lock/override`, `reports.view`, `ledger.view`, `cash.view/manage/remittance.record`, `settings.manage`, `dashboard.view`, `opening_balance.post`). New **ACCOUNTANT** system role (journal create/post/reverse, reports, ledger, cash; no CoA/settings/period-lock). ADMIN gets view/post/reports/ledger/cash; the sensitive permissions stay with SUPER_ADMIN (+ACCOUNTANT as documented in §10).

### Frontend (13 new files + 5 modified)

12 pages + queue: Accounting Dashboard, Chart of Accounts, Journal Entries list, Journal Entry Detail, Create Manual Journal (live balancing), Fiscal Periods & Closing, General Ledger, Aging (AR/AP/tech), Cash & Clearing (incl. remittance recording), Reports (TB/IS/BS/CF + CSV export), Accounting Settings, Events Queue; Accounting nav group; "Accounting" panels in the inspection-fee and incentive detail views. `tsc -p tsconfig.app.json` strict + `vite build` clean.

## 2. Policy answers shipped (docs/ACCOUNTING_POLICY_QUESTIONS.md, 2026-12-18)

Q1 calendar-year monthly periods; Q2 accrual at invoice (PART 06, nothing today); Q3 fee revenue at collection (waive-after-collect = mirrored reversal; deducted = no reversal); **Q4 PENDING_POLICY — rule seeded disabled, nothing posted, events queued**; Q5 14% tax-exclusive, 2200/1300 accounts (no VAT lines on fee postings — fee documents carry no tax fields; documented limitation); Q6 auto-post approved rewards; Q7 opening-balance journal (SUPER_ADMIN, locked-period exception); Q8 SUPER_ADMIN-only override (default, flagged for ratification); Q9 cost center = service category; Q10 HALF_UP 2dp.

## 3. Test results (actual, re-run after final change)

- New accounting suites: `accounting-engine` (20), `accounting-events` (18), `accounting-periods` (10), `accounting-reports` (9), `accounting-security` (16) — 73 tests.
- **Full regression: 36 test files / 316 tests PASSING** (was 31/243 at v0.4.0), including PART 01–04 suites untouched and green.
- **Live-server E2E chain (executed, real results):** fee collected by technician → JE posted (Dr 1150 / Cr 4110) → clearing balance 250 (reconciled) → remittance received → clearing balance **0** (reconciled) → manual opening journal posted → trial balance balanced (total debit 10,500), balance sheet balanced (assets 10,250), income statement consistent (revenue 250, net 250). Browser pass with headless Chromium over all ten accounting pages + journal detail + reports: **zero console errors, zero page errors** (screenshots: docs/screenshots/e2e-accounting-*.png).
- Highlights proven by tests: unbalanced/zero/negative/double-sided lines rejected (service + DB); decimal precision; **20 parallel processEvent calls on one event → exactly one journal**; posted-entry immutability via direct SQL UPDATE/DELETE; period lock/soft-close/override + reopen counter; year-end closing zeroes P&L into Retained Earnings; multi-currency with base-currency balance; clearing invariant = fees − remittances (property check); over-remittance and cross-technician remittance rejected; unapproved rewards never post; control accounts = subledger; TB sums to zero after randomized postings; BS balances; CF ties to cash GL; DRAFT excluded from reports; seed re-run creates nothing new; 401/403/cross-tenant/audit coverage.

## 4. Carry-over debt T1–T8

All eight items were already resolved in v0.2–v0.4 — verified in `docs/PART05_PRE_IMPLEMENTATION_REVIEW.md` §2 (T1–T8 each traced to its v0.4 fix). No code changes were needed; nothing remained open.

## 5. Known limitations (documented, not hidden)

- Cash flow is the **direct method from cash/bank movements only**; classification and the indirect presentation arrive with PART 06.
- No VAT lines on inspection-fee postings (the fee document has no tax fields — posting an amount would invent one).
- Technician settlement of payables (netting incentives against deductions) is PART 06; deductions are visible as "unapplied" in the reconciliation formula.
- Opening AR/AP balances post to control accounts without party detail (Q7) until PART 06 documents exist.
- Q4 (technician job share) remains PENDING_POLICY by the owner's explicit decision: enabled later via the documented reversal + repost procedure.

## 6. How to run

Linux/macOS/Windows: `npm ci` (root + backend + frontend), `node scripts/dev-db.mjs start` (dev DB), `npm run db:migrate`, `npm run db:seed` (idempotent), `npm run dev:backend` + `npm run dev:frontend`; tests: `npm test` (spawns the embedded PostgreSQL automatically). Full details: `docs/INSTALLATION.md`.
