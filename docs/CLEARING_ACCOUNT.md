# THE TECHNICIAN CASH CLEARING ACCOUNT — OOS Maintenance ERP (PART 05)

## Why it exists (PART 00 §4, non-negotiable)

The company is the **PRINCIPAL** service provider and technicians work on its behalf. Collection method (2): *the customer pays the technician*, who then holds **company cash** until it is handed back. The clearing account (GL **1150**, `Technician Cash Clearing`, asset control account) is the first-class ledger representation of that cash — not an afterthought, not a payable, not a commission model.

## The invariant

> **Clearing GL balance = (inspection fees with `collectedBy = TECHNICIAN`, status `COLLECTED`) − (remittances with status `RECEIVED`)**

always, exactly. Both sides move only through balanced double-entry postings:

| Event | Posting | Clearing effect |
|---|---|---|
| Fee collected by technician (Q3) | Dr **1150** / Cr 4110 Inspection Fee Revenue | +amount (debit) |
| Fee **waived after** collection | mirrored reversal of the original entry | −amount |
| Fee **cancelled after** collection | mirrored reversal of the original entry | −amount |
| Remittance received | Dr 1101 (CASH method) or 1110 (BANK_TRANSFER method) / Cr **1150** | −amount |

`GET /api/accounting/clearing` (permission `accounting.cash.view`) asserts the invariant continuously and returns the GL balance, collected fees, remittances, the expected balance, a `reconciled` flag, and a **per-technician breakdown** (collected vs outstanding, excluding fees already tied to a remittance). The property is tested in `tests/accounting-events.test.ts`.

## Remittances (`TechnicianCashRemittance`)

A remittance is the engine's own sub-document for handing cash back (no other PART covers it):

1. **Record** (`POST /api/accounting/remittances`, permission `accounting.cash.remittance.record`, REM-xxxxx number): technician, amount, method (CASH / BANK_TRANSFER), reference, and **selected fee references**. Validated transactionally under a per-tenant advisory lock: every selected fee must be this **same technician's**, `TECHNICIAN`-collected, `COLLECTED`, and not already tied to another DRAFT/RECEIVED remittance; the amount may never exceed the selected fees' total (over-remittance rejected).
2. **Receive** (`POST .../receive`): re-validates the outstanding under the lock, marks RECEIVED, and posts **Dr Cash/Bank / Cr 1150** through the standard posting engine (idempotency key per remittance; posting to the clearing is allowed only for system events).
3. **Cancel** (DRAFT only).

Concurrent remittances can never double-count: fee links are unique per remittance and fees already claimed are rejected at record time.

## Relationship to Q4 (PENDING_POLICY)

The company-vs-technician **share of collected job money stays unposted** (owner decision 2026-12-18). The `TECHNICIAN_JOB_SHARE` posting rule is seeded `PENDING_POLICY` with no handler; when the owner answers, the documented *reversal + repost* procedure in `docs/POSTING_RULES.md` applies. The clearing account itself is unaffected: it tracks company cash in the technicians' hands, not what the company may owe them.

The clearing account is a **control account**: manual journal entries are rejected on it (server-side and by the account's `allowManualPosting = false`); only the engine posts to it.
