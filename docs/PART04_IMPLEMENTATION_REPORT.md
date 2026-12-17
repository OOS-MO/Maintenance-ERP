# PART 04 IMPLEMENTATION REPORT — Services Pricing & Quotations

_Status: complete. Spec source: `PART 04 – SERVICES PRICING & QUOTATIONS.md` (§2 prices,
§3 inspection fees, §6 pricing rules, §7 quotations, §8 lifecycle/decisions,
§9 work-order/request panels, §10 commercial approval workflow, §11 dashboard).
Pre-implementation review: `PART04_PRE_IMPLEMENTATION_REVIEW.md` (decisions D1–D14)._

## 1. Implementation summary

PART 04 turns the operations backbone of PART 03 into a commercially
governed system: every service has an immutable price history, every
charge is rule-derived and reproducible, every quotation is an audited
state-machine document whose totals are computed server-side with exact
decimal arithmetic, and no work order is executed without either a
customer-approved price or a documented, permission-gated exception.

Delivered: 4 commercial modules (pricing, inspection-fees, quotations,
reports) + a pure rules engine + a pure money calculator, 1 new
migration, 19 new permission codes + COMMERCIAL_OFFICER role, 6 new
frontend pages + commercial panels on the request/WO detail pages, a
Pricing settings tab, 73 new tests (6 new suites), full browser E2E of
the commercial chain, and the documentation set.

## 2. New modules (backend)

| File | Responsibility |
|---|---|
| `modules/commercial/money.ts` | Pure totals calculator — `Prisma.Decimal` only, HALF_UP to 2 decimals, string I/O; discount cap with the INSPECTION_FEE_DEDUCTION exemption |
| `modules/commercial/rules-engine.ts` | Pure, deterministic rule evaluation (21 unit tests, no DB/clock); explicit rules override settings defaults; company-timezone boundaries |
| `modules/commercial/shared.ts` | Quotation state machine + transition map, lazy expiry, `resolveServicePrice` snapshot builder, advisory-lock keys (price cycles, revision, conversion, fee deduction), `findBillableQuotation` |
| `modules/commercial/pricing.ts` | Service price periods (publish/close/resolve/price-list + print), rules CRUD + `rules/evaluate` preview, surcharge defaults |
| `modules/commercial/inspection-fees.ts` | Fee lifecycle (collect/waive/cancel), double-fee guards, technician clearing payload |
| `modules/commercial/quotations.ts` | The commercial document: create/update (editable states only), submit/approve (four-eyes), send, human decision, revise (chain), cancel, convert (single-WO guarantee), print (sanitized) |
| `modules/commercial/reports.ts` | Commercial dashboard KPIs + quoted-vs-realized variance |
| `operations/shared.ts` (ext.) | `PENDING_COMMERCIAL_APPROVAL` exits (customer-approved exit + waiver exit + review-desk return) |
| `operations/execution.ts` (ext.) | Execution gate (no execution without approved quotation), EMERGENCY exception with `executedWithoutApproval`, supplemental-work completion block |
| `operations/scheduling.ts` (ext.) | Urgent same-day slot validation when `billing.enforceUrgentSameDay` is on |
| `seed.ts` (new) | 95-permission catalog (22 commercial), COMMERCIAL_OFFICER role, upsert-only policy for ADMIN (never strips granted permissions; only SUPER_ADMIN resets) |

## 3. Database changes

Migration `20261217130000_part04_commercial` (see `database/migrations/`):

- `ServicePrice` — immutable price periods; **partial unique index**
  (one ACTIVE per service).
- `PricingRule` — configurable surcharge/multiplier rows.
- `InspectionFee` — INF-numbered fees; **partial unique index** (one
  PENDING/COLLECTED per request) + unique `deductedInQuotationId`.
- `Quotation` (10 statuses) + `QuotationLine` (7 line types,
  `priceSnapshot` JSON, `internalCost` never printed) + `QuotationEvent`
  (append-only timeline); `(quotationNumber, revision)` unique.
- `WorkOrder` additions: `quotationId` (unique), `executedWithoutApproval`,
  `supplementalRequired`; new attachment enum values (QUOTATION,
  INSPECTION_FEE, PRICING).
- New `INSPECTION_FEE` document sequence (timezone-aware reset, T7).

## 4. New API endpoints

- `/api/pricing/*` — prices, price-list (+print), rules (+evaluate),
  surcharge defaults (12 routes).
- `/api/inspection-fees/*` — record/collect/waive/cancel/list (6 routes).
- `/api/quotations/*` — full lifecycle incl. decision/revise/convert/print
  (12 routes).
- `/api/commercial/dashboard` (+variance, +unapproved-executed).
- Settings `/api/settings` extended with the `pricing` module
  (surcharges, quotation policy, inspection fees, billing gates).

Full table: `API_DOCUMENTATION.md` §PART 04. Money is exchanged as
strings; every mutation writes the audit log.

## 5. RBAC permissions added (22)

`pricing.view/manage/rules.manage`, `inspection_fees.view/
record_collection/waive`, `quotations.create/view/update/submit_internal/
approve_internal/send/customer_decision.record/revise/cancel/convert/
export/waive/price.override/discount.apply/discount.override`,
`commercial_dashboard.view`. Role additions: seeded COMMERCIAL_OFFICER
(prepare quotations; no pricing administration, no conversion).
Four-eyes enforcement (approver ≠ creator) is active when
`quotations.segregationOfDuties` is enabled (default: on).

## 6. Test results

- **31 test files / 243 tests, all passing** (170 PART 01–03 regression +
  73 PART 04). Two consecutive full-suite runs.
- New suites: commercial-rules (21, pure engine), pricing (10),
  inspection-fees (8), quotations (14), part04-integration (6),
  part04-security (10); +4 net additions to existing suites
  (authenticated downloads, revoked sessions, public /uploads removal).
- Concurrency properties verified by test: parallel price edits (exactly
  one cycle), double fee per request (blocked), concurrent double
  conversion (exactly one WO), one-time fee deduction.
- Tampering verified: client-supplied totals ignored; RANGE out-of-bounds
  without override rejected; print payload free of internal cost/notes.
- `backend` tsc strict clean, `frontend` tsc strict clean, `vite build`
  clean (~41 s full suite on the embedded PostgreSQL).
- Browser E2E (real Chromium): full commercial chain — customer →
  property → service + price (250 EGP) → request → quotation (urgent
  +30 % resolved 250 → 325 server-side) → internal approval → sent →
  customer acceptance → WO-00001; and the request-linked chain
  (QUO-00002): PENDING_COMMERCIAL_APPROVAL → APPROVED_FOR_EXECUTION →
  CONVERTED_TO_WORK_ORDER with WO-00003 and both linkage panels.
  Bug found and fixed during E2E: five pages requested
  `GET /api/services?limit=200` against the 100-row page cap
  (empty dropdowns) — corrected to `limit=100`.

## 7. Known limitations (documented assumptions)

- Base currency only (EGP): `currency`/`exchangeRate` are stored and
  validated but multi-currency conversion reporting is deferred.
- The quotation create form does not offer a request picker; linking
  happens through the API (and the request detail panel shows the
  linked quotations). Recorded out-of-order decisions (decision recorded
  while the request was NEW) must be moved forward via the transition
  endpoint which re-verifies the customer approval — by design.
- Inspection-fee refund money movement (`refundable`) records the
  refund flag; accounting postings land with the accounting part.
- The dashboard's margin variance reads `internalCost` where recorded;
  lines without internal cost are excluded from margin math.

## 8. Out-of-scope guarantees

- No accounting postings, invoices or payments (PART 04 stops at the
  approved commercial document and the work-order linkage).
- No customer self-service portal: decisions are recorded by staff.
- No bulk price import or CSV tooling.
