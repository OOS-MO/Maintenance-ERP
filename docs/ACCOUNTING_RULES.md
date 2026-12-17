# ACCOUNTING RULES — OOS Maintenance ERP (PART 05, v0.5.0)

**Status: authored and approved before any PART 05 accounting code was written** (PART 05 §2). The owner's policy answers of 2026-12-18 are in `docs/ACCOUNTING_POLICY_QUESTIONS.md` and are binding for this document.

These rules govern the double-entry Accounting Engine: Chart of Accounts, journals, fiscal periods, ledgers, the technician cash clearing account, and financial reports. PART 06 (finance documents) plugs into this engine and must not change any rule without a documented policy revision.

---

## 1. Core invariants (non-negotiable, from PART 00 §5)

1. **Balance:** every POSTED journal entry satisfies `Σ debits = Σ credits` in the transaction currency AND in base currency (EGP). Enforced in the posting service and by a database CHECK constraint on `JournalEntry` (POSTED rows only).
2. **Source link:** every system posting carries `sourceType` + `sourceId` + `sourceNumber`. Entries without a business source are only `MANUAL` or `OPENING_BALANCE` entries created through authorized, audited routes.
3. **Idempotency:** each posting action owns an idempotency key (`eventType:sourceType:sourceId`). A unique partial-unique index on `(tenantId, idempotencyKey)` makes duplicate posting impossible at the database level; a retried posting returns the existing journal entry.
4. **Immutability:** POSTED entries and their lines are never updated or deleted — database triggers reject `UPDATE`/`DELETE` (the single sanctioned change is the status transition `POSTED → REVERSED` performed by the reversal routine itself). Corrections are **reversal entries** (full or partial) and **adjustment entries**; both require a reason, a permission, and a posting date in an open period.
5. **Transactional posting:** journal entry + lines + source link + accounting-event status + `postedAt` + audit row are written in ONE Prisma transaction. No partial state can exist.
6. **Period locking:** posting into a `LOCKED` period is rejected (sole exception: the Opening Balance journal, Q7); `SOFT_CLOSED` requires the `accounting.period.override` permission plus a mandatory reason (stored on the entry and audited); `OPEN` is normal.
7. **Money:** `Prisma.Decimal` only, amounts `Decimal(14,2)`, rates `Decimal(18,8)`. Amounts travel as strings on the wire. No floating-point arithmetic anywhere in the accounting path.
8. **Dates:** stored UTC; posting dates and report ranges resolve in `localization.timezone` (default Africa/Cairo).

## 2. Recognition policy (answered policy questions)

| Event | Recognition | Treatment |
|---|---|---|
| Inspection fee `COLLECTED` by COMPANY | Cash basis at collection (Q3) | Dr Cash / Cr Inspection Fee Revenue (4110) |
| Inspection fee `COLLECTED` by TECHNICIAN | Cash basis at collection (Q3) | Dr Technician Cash Clearing (1150) / Cr Inspection Fee Revenue (4110). The fee is company revenue; the technician merely holds company cash |
| Inspection fee `WAIVED` before collection | No revenue (Q3) | No posting; accounting event recorded `SKIPPED_BY_RULE` |
| Inspection fee `WAIVED` after collection | Waived = no revenue (Q3) → undo the posted entry | Mirrored **reversal entry** (`INSPECTION_FEE_WAIVER_REVERSAL`) of the original collection posting; the clearing/cash side and the revenue side are both reversed |
| Inspection fee `DEDUCTED` into an approved quotation | Fee revenue already recognized at collection (Q3) | No reversal; accounting event recorded `SKIPPED_BY_RULE`; the repair price is simply lower |
| Inspection fee `CANCELLED` after collection | Collection undone | Mirrored reversal entry (`INSPECTION_FEE_CANCEL_REVERSAL`), same logic as waiver reversal |
| Approved technician incentive (Q6, `autoPost.technicianRewards = true`) | At approval | Dr Technician Incentives Expense (5200) / Cr Technician Payable (2120) |
| Approved technician deduction | At approval | Dr Technician Payable (2120) / Cr Technician Incentives Expense (5200) (recovery) |
| Technician cash remittance `RECEIVED` | On receipt | Dr Cash (method CASH → 1101) or Bank (method BANK_TRANSFER → 1110) / Cr Technician Cash Clearing (1150) |
| Quotation approved / work order completed | **Nothing (Q2): accrual begins at invoice (PART 06)** | No accounting event |
| Technician job share of collected money | **PENDING_POLICY (Q4, owner's decision)** | Rule `TECHNICIAN_JOB_SHARE` seeded disabled; events queued, nothing posted; enabling later = documented reversal + repost procedure |
| Service revenue, invoices, receipts, payments, supplier bills, expenses, inventory COGS | PART 06 / PART 07 | Registered source types and `PENDING_POLICY` placeholder rules only; **no code path** |

**VAT (Q5):** tax-exclusive display, Output VAT 2200 payable, Input VAT 1300 receivable, rate from Settings > Tax (default 14%). PART 05 inspection-fee postings carry **no VAT lines** because the `InspectionFee` document has no tax fields — posting a VAT amount would invent one. VAT lines begin with PART 06 documents. Documented limitation.

## 3. Chart of accounts (seeded template — no balances, no invented figures)

| Code | Name | Type | Flags |
|---|---|---|---|
| 1000 | Assets | ASSET | parent, non-postable |
| 1100 | Cash & Banks | ASSET | parent, non-postable |
| 1101 | Cash on Hand | ASSET | postable, `isCash`, manual |
| 1110 | Bank Account | ASSET | postable, `isBank`, manual |
| 1150 | Technician Cash Clearing | ASSET | postable-by-system-only, `isControl` |
| 1200 | Accounts Receivable — Customers | ASSET | `isControl` (no direct manual posting) |
| 1300 | Input VAT Receivable | ASSET | postable |
| 1400 | Inventory | ASSET | postable (placeholder, movements PART 07) |
| 1500 | Fixed Assets | ASSET | postable |
| 2000 | Liabilities | LIABILITY | parent, non-postable |
| 2100 | Accounts Payable | LIABILITY | parent, non-postable |
| 2110 | Accounts Payable — Suppliers | LIABILITY | `isControl` |
| 2120 | Technician Payable | LIABILITY | `isControl` |
| 2200 | Output VAT Payable | LIABILITY | postable |
| 2300 | Customer Advances | LIABILITY | postable |
| 3000 | Equity | EQUITY | parent, non-postable |
| 3100 | Owner Capital | EQUITY | postable, manual |
| 3200 | Retained Earnings | EQUITY | postable, manual (closing procedure target) |
| 4000 | Revenue | REVENUE | parent, non-postable |
| 4100 | Service Revenue | REVENUE | postable |
| 4110 | Inspection Fee Revenue | REVENUE | postable |
| 4120 | Parts Revenue | REVENUE | postable |
| 4900 | FX Gains | REVENUE | postable (settlement differences, PART 06) |
| 5000 | Expenses | EXPENSE | parent, non-postable |
| 5100 | COGS — Parts | EXPENSE | postable (PART 07) |
| 5200 | Technician Incentives Expense | EXPENSE | postable |
| 5300 | Operating Expenses | EXPENSE | parent, non-postable |
| 5310 / 5320 / 5330 / 5340 / 5390 | Rent / Utilities / Salaries & Wages / Fuel & Transport / Other Operating | EXPENSE | postable leaves |
| 5450 | FX Losses | EXPENSE | postable (settlement differences, PART 06) |

**Change rules:** new leaf accounts may be created with `accounting.coa.manage`; accounts referenced by journal lines are deactivated, never deleted; `code`, `type`, and `parent` are immutable once history exists (DB-enforced); control accounts are excluded from manual journal entry.

## 4. Dimensions and cost centers (Q9)

Cost centers default to the **service category** of the source document (`CostCenter` type `SERVICE_CATEGORY`, linked to `ServiceCategory` via `CostCenterLink`; the seeded link auto-creates a cost center per existing category). A compound/zone secondary dimension is representable (`CostCenter` type `COMPOUND`) but disabled until configured. Journal lines may also carry analysis dimensions directly: customer, technician, supplier, property, service category, quotation.

## 5. Multi-currency and rounding (Q10)

Base currency: **EGP** (Settings > Currency). A journal entry carries one transaction `currency` + `exchangeRate` (`Decimal(18,8)`); each line stores transaction amounts AND base amounts (`Decimal(14,2)`, HALF_UP rounded per line). For non-EGP entries the rate must be supplied or resolvable from the `ExchangeRate` table for the posting date (manual entry in this PART). FX gain/loss recognition happens at settlement (PART 06); accounts 4900/5450 exist now so no schema change is needed later.

## 6. Posting-date policy and period control

Posting date policy (Settings > Accounting, `postingDatePolicy`): `SOURCE_DATE` (default — the business document date, e.g. fee `collectedAt`), `PERIOD_END`, or `MANUAL`. Every posting date resolves the containing `FiscalPeriod` (calendar-year monthly periods, Q1). Period status rules per §1.6; lock/unlock are audited, transactional, and reopen increments `reopenCount`. The year-end closing procedure closes revenue/expense into Retained Earnings via a previewed, explicitly posted closing entry.

## 7. The Technician Cash Clearing account (first-class control account)

The clearing account 1150 balance must always equal **(collected technician-held fees) − (received remittances)**: every technician-collected fee debits it, every received remittance credits it. Per-technician outstanding cash is derived from the same fee rows minus linked remittance fees. A reconciliation endpoint asserts the invariant continuously; over-remittance and remitting another technician's fees are rejected inside an advisory-locked transaction. The clearing balance is company cash held by technicians — it is an asset control account, NOT a technician payable (payables arise from approved rewards, Q6, and future settlement documents).

## 8. Subledgers and control-account reconciliation

`TechnicianOpenItem` rows are created when approved rewards post (origin `TECHNICIAN_REWARD`), and the sum of open items must equal the Technician Payable control-account balance (asserted by an endpoint and tests). Customer and supplier open-item tables exist with aging endpoints but hold no rows in PART 05 (no AR/AP documents exist until PART 06); their control accounts are correspondingly zero, and the reconciliation asserts this.

## 9. Corrections

No posted entry is ever edited (DB-enforced). A correction is: (a) a full or partial **reversal** (`reversalOfId`, mirrored lines, mandatory reason, one reversal per original); or (b) an **adjustment** — a new manual journal referencing the original in its description. PART 02's rule that approved rewards are immutable means reward corrections are always new reward records; the engine then posts them as new events.

## 10. Reported policy status

Answered questions Q1–Q3, Q5–Q7, Q9, Q10 are implemented as stated; Q8 ships the proposed default (SUPER_ADMIN-only override) flagged for owner ratification in review; **Q4 is PENDING_POLICY and nothing is posted for it**. See `docs/ACCOUNTING_POLICY_QUESTIONS.md` and `docs/POSTING_RULES.md`.
