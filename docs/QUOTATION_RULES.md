# QUOTATION RULES — PART 04 §7–§9

## Model

A **quotation** (`Quotation`, number sequence `QUO`) prices work for one
customer/property with an immutable, auditable lifecycle. Key columns:
`revision` (1..n), `supersedesId` (self-relation chain), optional links
`serviceRequestId`, `inspectionFeeId`, `workOrderId`,
`addendumOfWorkOrderId`, `priority`, `scheduledFor`, `currency`,
`validUntil`, decision fields (`decisionChannel`, `decisionContactName`,
`decisionReason`, `decisionEvidenceFileId`, `decisionRecordedBy`,
`customerDecisionAt`) and the server-computed totals
(`subtotal`, `surchargeTotal`, `partsTotal`, `inspectionFeeTotal`,
`discountTotal`, `taxTotal`, `grandTotal` — Decimal(14,2)).

Lines (`QuotationLine`) carry `lineType` (`SERVICE`, `LABOR`, `PART`,
`INSPECTION_FEE`, `SURCHARGE`, `DISCOUNT`, `OTHER`), quantity, unit
price, tax rate, `internalCost` (never printed), and a `priceSnapshot`
JSON recording exactly how the price was produced (list price, matched
rules, technician final price for RANGE, out-of-range justification).

## Status machine (10 states)

```
DRAFT ──► PENDING_INTERNAL_APPROVAL ──► READY_TO_SEND ──► SENT
              (reject ↘)                      │
                          ┌───────────────────┤ (decision)
                          ▼                   ▼
                 CUSTOMER_APPROVED      CUSTOMER_REJECTED
                          │                   │
                          ▼                   ├──► SUPERSEDED (revise)
                CONVERTED_TO_WORK_ORDER ◄──────┘
EXPIRED (lazy) · CANCELLED · SUPERSEDED  — all reachable per map
```

Not in the map = rejected (`409`). Every move needs its permission and is
written to the append-only `QuotationEvent` log + audit trail. All
transitions also lazily evaluate expiry: past `validUntil` in a live
state blocks sends/decisions/conversions with `409 QUOTATION_EXPIRED`.

- **Immutable after SENT** — the body/lines can only be edited in
  `DRAFT`/`PENDING_INTERNAL_APPROVAL`; afterwards any change goes
  through revision.
- **Human decisions only** — `CUSTOMER_APPROVED`/`REJECTED` are recorded
  by a person (`quotations.customer_decision.record`) with channel,
  contact, reason and optional evidence file. Nothing flips them
  automatically.

## Revisions

`POST /api/quotations/:id/revise` creates revision *n+1* as a DRAFT copy,
and marks revision *n* `SUPERSEDED` — inside one transaction guarded by
an advisory lock (`quotation:<tenant>:<number>`) so concurrent revisions
produce exactly one chain. `QUOTATION_EDITABLE_STATUSES` copies are
full-fidelity: lines, snapshots and links are duplicated; the revision
counter and `(quotationId, revision)` uniqueness keep the chain
consistent. Converted/rejected/expired quotations can also be revised —
the new revision starts the flow again.

## Totals — server-computed, never trusted

The client's totals are **ignored**. `money.ts` recomputes everything from
the lines with `Prisma.Decimal` (HALF_UP, 2 decimals):

1. per-line final unit price = list/snapshot price ± matched surcharge
   rules (see [PRICING_RULES.md](PRICING_RULES.md))
2. subtotal of positive SERVICE/LABOR/PART/OTHER lines
3. SURCHARGE lines added, DISCOUNT lines subtracted
   (auto `INSPECTION_FEE_DEDUCTION` lines are exempt from the discount
   cap), cap `maxDiscountPercent` enforced
4. per-line `taxRate` (default `tax.defaultVatRate`) → `taxTotal`
5. `grandTotal` — stored once, returned as strings everywhere.

`internalCost` is stored for margin reporting but is stripped from every
print payload (`GET /api/quotations/:id/print`, `quotations.export`).

## Conversion to a work order

`POST /api/quotations/:id/convert` (`quotations.convert`):

- requires `CUSTOMER_APPROVED` and, when the quotation is linked to a
  request, that the request is `APPROVED_FOR_EXECUTION` (`409`
  `REQUEST_NOT_APPROVED` otherwise);
- creates a Work Order (or links an existing one for the documented
  emergency exception) with `approvalReference = QUO-xxxx rev n`,
  `quotationId`, `approvedBy`, `approvalDate`;
- flips the linked ServiceRequest to `CONVERTED_TO_WORK_ORDER`;
- flips the quotation to `CONVERTED_TO_WORK_ORDER`;
- guarded by an advisory lock + terminal-state re-check, so concurrent
  double conversion leaves exactly one work order (`409
  ALREADY_CONVERTED` for the loser).

## Endpoints

| Method | Path | Permission |
| --- | --- | --- |
| POST | `/api/quotations` | `quotations.create` |
| GET | `/api/quotations` | `quotations.view` |
| GET/PATCH | `/api/quotations/:id` | `quotations.view` / `quotations.update` |
| POST | `/:id/submit-internal` | `quotations.submit_internal` |
| POST | `/:id/approve-internal` | `quotations.approve_internal` |
| POST | `/:id/send` | `quotations.send` |
| POST | `/:id/decision` | `quotations.customer_decision.record` |
| POST | `/:id/revise` | `quotations.revise` |
| POST | `/:id/cancel` | `quotations.cancel` |
| POST | `/:id/convert` | `quotations.convert` |
| GET | `/:id/print` | `quotations.export` |

## UI

**Commercial → Quotations** (list, monthly grouping) → detail page with
status timeline, decision recording (channel/evidence), revision and
convert dialogs, and a bilingual print view. The create/edit form offers
the rules preview, RANGE price handling with out-of-range justification,
and the one-time inspection-fee deduction picker.
