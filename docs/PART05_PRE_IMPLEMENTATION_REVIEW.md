# PART 05 — PRE-IMPLEMENTATION REVIEW (v0.4.0 → v0.5.0)

**Reviewed:** 2026-12-18 · **Baseline:** v0.4.0 PART 04 (`28ae160`), 31 test files / 243 tests green (re-verified in this session before any change).

## 1. Existing architecture (inspected, to be preserved)

- **Stack:** React 19 + TS + Tailwind v4 (Vite) frontend; Fastify 5 + TS (ESM) backend; PostgreSQL + Prisma 6; embedded-Postgres test DB via `tests/db-manager.mjs` (runs migrations + seed, then vitest `inject`).
- **Security core to reuse as-is:** `plugins/auth.ts` (JWT + session-row revocation + server-side RBAC `requirePermission`), `services/audit.ts` (`writeAudit`, immutable audit rows), `services/numbering.ts` (atomic `allocateDocumentNumber`, timezone-aware resets — T7 fixed in v0.4), `services/settings.ts` (Zod-validated module settings), `services/list-query.ts` (pagination/sorting), tenant scoping pattern (`tenantId` on every table and query).
- **Money discipline:** `modules/commercial/money.ts` — `Prisma.Decimal` only, string-on-wire, rounding at totals (v0.4). The accounting engine adopts the same discipline (line-level HALF_UP for base amounts per Q10).
- **Event sources present today:** `InspectionFee` (statuses PENDING/COLLECTED/DEDUCTED/WAIVED/CANCELLED; `collectedBy` COMPANY|TECHNICIAN), `TechnicianReward` (approvalStatus; incentives/deductions), remittances (new sub-document). Quotation/WO produce **no** events (Q2).

## 2. Carry-over technical debt (PART 05 §4) — verification result

| ID | v0.4.0 status | Action in PART 05 |
|---|---|---|
| T1 db-manager cross-platform | **Fixed in v0.4** (backend/.bin resolution, .cmd shims, taskkill/POSIX group kill — verified in source) | none |
| T2 seed resolution | **Fixed in v0.4** (seed impl in `backend/src/seed.ts`, `database/seeds/seed.ts` re-export; db-manager runs it end-to-end) | none |
| T3 lockfiles | **Committed** (backend + frontend lockfiles present) | document `npm ci` in INSTALLATION.md update |
| T4 public /uploads | **Removed in v0.4** (authenticated `GET /api/files/:id/content`, hard-404 guard) | none |
| T5 test DB encoding | **Fixed in v0.4** (`initdb --encoding=UTF8 --locale=C` in pg-bootstrap) | none |
| T6 session revocation | **Fixed in v0.4** (`sid` session check in `authenticate`, documented in SECURITY.md) | none |
| T7 numbering timezone | **Fixed in v0.4** | none |
| T8 Prisma output determinism | **Fixed in v0.4** (generator output pinned to `backend/node_modules/.prisma/client`) | none |

All eight debt items were already resolved in v0.2–v0.4; PART 05 §8 of the acceptance criteria is satisfied by verification + documentation, no code changes required.

## 3. Accounting event inventory (posts today / registered only)

| Source | Posts? | Treatment (owner-confirmed 2026-12-18) |
|---|---|---|
| InspectionFee COLLECTED by COMPANY | **YES** | Dr Cash 1101 / Cr Inspection Fee Revenue 4110 (Q3) |
| InspectionFee COLLECTED by TECHNICIAN | **YES** | Dr Clearing 1150 / Cr 4110 (Q3; Q4 split stays unposted) |
| InspectionFee WAIVED pre-collection | no | SKIPPED_BY_RULE |
| InspectionFee WAIVED post-collection | **YES — reversal** | mirrored reversal so waived = no revenue |
| InspectionFee DEDUCTED | no | SKIPPED_BY_RULE (no reversal, Q3) |
| InspectionFee CANCELLED post-collection | **YES — reversal** | mirrored reversal |
| TechnicianReward APPROVED (incentive / deduction) | **YES** (Q6 autoPost) | Dr 5200 / Cr 2120 (and mirror) |
| TechnicianCashRemittance RECEIVED | **YES** | Dr 1101/1110 by method / Cr 1150 |
| Opening balances | **YES** (Q7) | Opening Balance journal, SUPER_ADMIN, locked-period exception |
| Technician job share | **NO — PENDING_POLICY (Q4)** | queued only |
| Invoice/receipt/payment/bill/expense/inventory | NO | PART 06/07 placeholders |

## 4. Proposed data model (new migration `20261218100000_part05_accounting`, additive only)

New tables: `Account`, `FiscalYear`, `FiscalPeriod`, `JournalEntry`, `JournalLine`, `PostingRule`, `ExchangeRate`, `CostCenter`, `CostCenterLink`, `AccountingEvent`, `CashBankAccount` (kind CASH|BANK — the spec's BankAccount/CashAccount unified with a discriminator; documented decision), `TechnicianCashRemittance` (+ fee link table), `CustomerOpenItem`, `SupplierOpenItem`, `TechnicianOpenItem`. Additive columns: `InspectionFee.journalEntryId`, `TechnicianReward.journalEntryId`.

Database-level defence in depth (in the migration): CHECK balanced POSTED entries (tx + base currency), CHECK line non-negativity + debit/credit exclusivity (zero lines rejected), trigger immutability of POSTED/REVERSED entries and their lines (only sanctioned `POSTED → REVERSED` status transition), trigger postable-active account on line insert, trigger period non-overlap, unique `(tenantId, idempotencyKey)` (NULLs distinct → effectively partial), unique `(tenantId, entryNumber)`, unique `(reversalOfId)`, code/type/parent immutability of used accounts.

## 5. Implementation sequence

1. Policy docs (done: ACCOUNTING_POLICY_QUESTIONS.md, ACCOUNTING_RULES.md, POSTING_RULES.md — **before code**).
2. Schema + migration + `prisma generate` + deploy to test DB.
3. Settings module `accounting` (Zod) + seed additions (permissions, ACCOUNTANT role upsert-only, CoA template, posting rules, JOURNAL/REMITTANCE sequences, cost centers, cash/bank accounts) — idempotent upserts only.
4. Posting engine (`modules/accounting/engine.ts`) + CoA / journals / periods / ledgers / aging / cash-clearing-remittances / reports / events / dashboard routes; register in `app.ts`.
5. Event hooks in `inspection-fees.ts` (collect/waive/cancel), `rewards.ts` (approve), quotation deduction (record-only), all transactional with their AccountingEvent row.
6. Backend tests (invariants, idempotency incl. 20 parallel, immutability via raw SQL, periods, clearing property tests, rewards, reports, security, seed idempotency) + full regression.
7. Frontend pages (12) + nav + fee/reward accounting panels; `tsc` strict + `vite build`.
8. Docs (FISCAL_PERIODS_AND_CLOSING, LEDGERS_AND_AGING, CLEARING_ACCOUNT, FINANCIAL_REPORTS, implementation report, DB/API/ERD/SECURITY/… updates) + ZIP + phase report.

## 6. Identified issues / risks

- **Fee collection has no cash-vs-bank method** (PART 04 documents don't record it): company-collected fees post to Cash on Hand (1101) via the configurable rule template; PART 06 refines. Documented, not invented.
- **No VAT lines on fee postings** (see ACCOUNTING_RULES.md §2) — the fee document has no tax fields.
- **Cash flow statement scope:** direct method derived from cash/bank GL movements only; classification and indirect presentation arrive with PART 06 documents. Documented as a limitation.
- **Reward corrections:** PART 02 makes approved rewards immutable — corrections are new records; the engine posts them as new events (no reversal path needed).
- **Migration risk:** all SQL hand-written to mirror `schema.prisma`; validated by a fresh `migrate deploy` on the throwaway embedded test DB before any test run (db-manager recreates it every run).
