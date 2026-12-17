# POSTING RULES — OOS Maintenance ERP (PART 05)

Every accounting posting is produced by a **PostingRule** row (`code`, `eventType`, `status`, `template` JSON, `effectiveFrom/To`). Templates reference GL **account codes** (resolved to ids at posting time); a missing or inactive account fails the posting with a clear error — never a silent skip. Chosen over a separate AccountMapping table (PART 05 §6.6, "choose one, document"): one mechanism, one audit trail.

Template schema (Zod-validated):

```json
{
  "lines": [
    { "side": "DEBIT" | "CREDIT", "accountCode": "1101", "role": "FIXED" | "CASH_BY_METHOD" }
  ]
}
```

`CASH_BY_METHOD` resolves at posting time from the source document's payment method: CASH → `cashAccountCode`, BANK_TRANSFER → `bankAccountCode` (both inside the template).

## Seeded rules (status)

| Rule code | eventType | Template | Status |
|---|---|---|---|
| `INSPECTION_FEE_COMPANY_COLLECTION` | INSPECTION_FEE_COLLECTION (collectedBy=COMPANY) | Dr 1101 (Cash on Hand — fee documents do not distinguish cash/bank yet, documented) / Cr 4110 | ACTIVE |
| `INSPECTION_FEE_TECHNICIAN_COLLECTION` | INSPECTION_FEE_COLLECTION (collectedBy=TECHNICIAN) | Dr 1150 (Technician Cash Clearing) / Cr 4110 | ACTIVE |
| `INSPECTION_FEE_WAIVED` | INSPECTION_FEE_WAIVED (pre-collection) | — no posting | ACTIVE with `noPosting: true` (event recorded SKIPPED_BY_RULE) |
| `INSPECTION_FEE_WAIVER_REVERSAL` | INSPECTION_FEE_WAIVER_REVERSAL (post-collection waive) | Engine-generated mirrored reversal of the original entry | ACTIVE |
| `INSPECTION_FEE_CANCEL_REVERSAL` | INSPECTION_FEE_CANCEL_REVERSAL (post-collection cancel) | Engine-generated mirrored reversal | ACTIVE |
| `INSPECTION_FEE_DEDUCTED` | INSPECTION_FEE_DEDUCTED | — no posting (fee revenue stands, Q3) | ACTIVE with `noPosting: true` |
| `TECHNICIAN_REWARD_INCENTIVE` | TECHNICIAN_REWARD (incentive direction, Q6 autoPost=true) | Dr 5200 / Cr 2120 | ACTIVE |
| `TECHNICIAN_REWARD_DEDUCTION` | TECHNICIAN_REWARD (deduction direction) | Dr 2120 / Cr 5200 | ACTIVE |
| `TECHNICIAN_CASH_REMITTANCE` | TECHNICIAN_CASH_REMITTANCE | Dr CASH_BY_METHOD (1101 / 1110) / Cr 1150 | ACTIVE |
| `TECHNICIAN_JOB_SHARE` | TECHNICIAN_JOB_SHARE | Proposed future: Dr clearing-split / Cr revenue or payable per agreement | **PENDING_POLICY (Q4)** — no code path, no events posted; enabling = documented reversal + repost procedure |
| `CUSTOMER_INVOICE`, `CUSTOMER_RECEIPT`, `CUSTOMER_PAYMENT`, `SUPPLIER_BILL`, `SUPPLIER_PAYMENT`, `EXPENSE` | respective | PART 06 placeholders | PENDING_POLICY (registered, no handler) |
| `INVENTORY_RECEIPT`, `INVENTORY_ISSUE`, `INVENTORY_COGS` | respective | PART 07 placeholders | PENDING_POLICY (registered, no handler) |

## The accounting event queue (AccountingEvent)

Business mutations and their `AccountingEvent` row are written in **the same transaction**; the event is processed immediately after commit:

- `PENDING` → processed at once; `POSTED` (+ journal link) on success.
- Rule `PENDING_POLICY` → event status `PENDING_POLICY`, visibly queued (dashboard + queue API), retryable later.
- `noPosting` rules → `SKIPPED_BY_RULE` (waived pre-collection, deducted).
- Posting failure → `FAILED` + `lastError`, retryable (`POST /api/accounting/events/:id/retry`), never silently dropped.

Idempotency: one event per `(tenant, eventType, source)`; one journal per `(tenant, idempotencyKey)`; retries return the existing journal.

## Enabling a PENDING_POLICY rule later (documented procedure)

1. Author the policy answer (docs/ACCOUNTING_POLICY_QUESTIONS.md) and the template.
2. Set the rule ACTIVE (audited).
3. For events already queued (`PENDING_POLICY`): retry each — they post at their original source dates.
4. For periods already closed without the treatment: process through **reversal + repost** — post mirrored reversal entries for affected original journals, then post the corrected entries; posted entries are never edited.
