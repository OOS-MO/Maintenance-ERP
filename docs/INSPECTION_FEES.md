# INSPECTION FEES — PART 04 §3

## Model

An **inspection fee** (`InspectionFee`, number sequence `INF`) is a small
charge collected for the pre-work inspection visit. It is deliberately
kept separate from quotations: it may be collected in cash by a
technician, refunded, waived, or — the common Gouna case — **deducted
once from the customer's quotation** when they proceed with the work.

Statuses: `PENDING` → `COLLECTED` → `DEDUCTED`, or `WAIVED` /
`CANCELLED` from `PENDING`/`COLLECTED`. Transitions are one-way and
server-enforced.

## The three protections

1. **One active fee per request.** A partial unique index
   (`serviceRequestId` where status in PENDING/COLLECTED) makes double
   charging impossible even under concurrency; a second, in-request
   active-fee check guards same-request duplicates with `409`.
2. **One-time deduction.** `deductedInQuotationId` is `@unique` and the
   deduction runs inside a transaction guarded by a PostgreSQL advisory
   lock (`inspectionfee:deduct:<feeId>`) — exactly one quotation can
   ever deduct a given fee. The quotation line carries
   `type=INSPECTION_FEE` with a snapshot of the deduction.
3. **Auto-deduction never inflates discounts.** The automatic
   `INSPECTION_FEE_DEDUCTION` line is negative but is *not* counted by
   the discount-cap check (`maxDiscountPercent`) — it is a settlement,
   not a commercial discount (decision D9).

## Amounts & settings

`settings.inspectionFees` (Settings → Pricing) configures the base
amount (`defaultAmount`, e.g. 150 EGP), per-service and per-category
overrides, `deductible` (whether deduction is offered) and `refundable`.
Fee amounts are `Decimal(14,2)`; the API exchanges them as strings.

## Lifecycle

| Event | Endpoint | Permission |
| --- | --- | --- |
| Record a collection | `POST /api/inspection-fees` | `inspection_fees.record_collection` |
| Mark PENDING as collected | `POST /api/inspection-fees/:id/collect` | `inspection_fees.record_collection` |
| Waive (reason stored) | `POST /api/inspection-fees/:id/waive` | `inspection_fees.waive` |
| Cancel (reason stored) | `POST /api/inspection-fees/:id/cancel` | `inspection_fees.waive` |
| View / list | `GET /api/inspection-fees[/:id]` | `inspection_fees.view` |

Deduction itself happens through the quotation API (`POST /api/quotations`
line `type=INSPECTION_FEE` with `inspectionFeeId`, or the form's
fee-deduction picker) — see [QUOTATION_RULES.md](QUOTATION_RULES.md).

## UI

**Commercial → Inspection Fees** lists fees with status chips and offers
collect / waive / cancel actions with mandatory reasons. The quotation
form shows the customer's collectable fees and lets the officer add the
one-time deduction line; the fee flips to `DEDUCTED` in the same
transaction that saves the quotation.
