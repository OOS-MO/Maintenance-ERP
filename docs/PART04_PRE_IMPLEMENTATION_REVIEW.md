# PART 04 – PRE-IMPLEMENTATION REVIEW

**Baseline inspected:** `OOS-Maintenance-ERP v0.3.0` (PART 03 Operations Management), full repository
(backend, frontend, database schema + 3 migrations, seeds, 25 test files, docs).

**Scope of this review (PART 04 §2):** verify that the v0.3.0 data model and status machines can
support the commercial layer, list every integration point that PART 04 will extend, and document the
proposed data model and the design decisions taken before any code is written.

---

## 1. Compatibility assessment

**Verdict: the PART 03 baseline fully supports the commercial layer. No redesign of PART 03 is
required.** The reserved handoff is exactly as described in `PART03_IMPLEMENTATION_REPORT.md` §7.3:

| PART 04 need | PART 03 provision | Compatible? |
|---|---|---|
| `PENDING_COMMERCIAL_APPROVAL` request state | Present in `ServiceRequestStatus` + `REQUEST_TRANSITIONS` (exit paths today: only `UNDER_REVIEW` / `CANCELLED`) | Yes – PART 04 adds the forward exits |
| `WorkOrder.approvalReference` | Free-text column + `approvedBy` / `approvalDate` | Yes – PART 04 populates it from a real quotation |
| Inspection as billable act | `WorkOrderType.INSPECTION` exists; inspections link to requests | Yes – `InspectionFee` references all three |
| Status-machine pattern | Server-side transition maps in `operations/shared.ts` (`REQUEST_TRANSITIONS`, `WORK_ORDER_TRANSITIONS`) | Yes – same pattern reused for quotations |
| Append-only event pattern | `ExecutionEvent` (never mutated, corrections as new events) | Yes – `QuotationEvent` copies it |
| Numbering | Atomic `allocateDocumentNumber` (atomic, **not gap-free**); `QUOTATION`/`QUO` sequence already seeded | Yes – add `INSPECTION_FEE`/`INF` |
| Attachments | Polymorphic `Attachment` + entity-type registry in `services/attachments.ts` | Yes – add entity types via migration |
| Settings | `Setting` (module+key) with Zod schemas in `services/settings.ts` | Yes – new `pricing` module |
| Tenancy / RBAC / audit | `tenantId` everywhere, `app.requirePermission`, `writeAudit` | Yes – new permissions reuse both |
| Customer ↔ property validation | `assertPropertyOfCustomer` | Reused for quotation creation |

**Carry-over technical debt confirmed live** (all eight items reproduced on a clean checkout):

- **T1 – reproduced:** `npm test` fails immediately: `spawn ROOT/node_modules/.bin/tsx ENOENT`
  (tsx only exists in `backend/node_modules/.bin`).
- **T2 – reproduced:** `tsc --noEmit` fails on `database/seeds/seed.ts` (`Cannot find module
  'bcryptjs'` / `@prisma/client` unresolvable from `database/seeds/`).
- **T3 – lockfiles exist** in this repository (`package-lock.json` in root, backend, frontend);
  install flow must switch to `npm ci` and be documented (INSTALLATION.md update).
- **T4 – confirmed:** `app.ts` registers `@fastify/static` for `/uploads/` with **no
  authorization**; quotation supplier invoices must not be publicly reachable.
- **T5 – confirmed:** `pg-bootstrap.mjs` calls `initialise()` without `initdbFlags` → OS locale.
- **T6 – confirmed:** `authenticate` resolves the user but never checks the `sid` session row.
- **T7 – confirmed:** `resetPeriod` uses `getUTCFullYear`/`getUTCMonth` (UTC), while the company
  timezone default is `Africa/Cairo`.
- **T8 – confirmed:** `prisma generate` writes the client into the **root** `node_modules`
  (schema lives in `database/schema/`), while backend TypeScript resolves from
  `backend/node_modules` → nondeterministic. Both `.prisma/client` copies exist after install.

No inconsistencies beyond T1–T8 were found. Existing migrations
(`20261217085217_init`, `20261217094449_part02_master_data`, `20261217105106_part03_operations`)
will not be modified; PART 04 adds new migrations only.

---

## 2. Proposed data model (new migration)

### 2.1 New tables (all tenant-scoped, soft-delete where meaningful)

**ServicePrice** – one row per published price period (history is immutable):

| Column | Type | Notes |
|---|---|---|
| id, tenantId | String | standard |
| serviceId | String (FK Service) | indexed |
| priceType | enum `FIXED \| RANGE \| ON_INSPECTION \| NOT_PRICED` | |
| basePrice | Decimal(14,2)? | required for FIXED |
| minPrice, maxPrice | Decimal(14,2)? | required for RANGE, min ≤ max |
| currency | String(3) default EGP | must be in `currency.enabledCurrencies` |
| warrantyDays | Int? | default from settings when absent |
| includesVat | Boolean default false | |
| notes | String? | |
| status | enum `ACTIVE \| INACTIVE` | |
| effectiveFrom / effectiveTo | DateTime / DateTime? | `[from, to)` period |
| createdBy, updatedBy, createdAt, updatedAt | | |

Overlap prevention per (tenant, service) **among ACTIVE periods**: a transaction-scoped
PostgreSQL advisory lock (`pg_advisory_xact_lock(hashtext(tenant:service))`) plus an overlap
re-check query inside the same transaction (see §4 decision D2). Edits close the current row
(`effectiveTo = now`, audited) and insert a new one – past-dated rows are never updated in place.

**PricingRule** – surcharge rules (no rows seeded; one disabled example in docs only):

`code` (unique per tenant), `nameEn`, `nameAr`, `type`
(`PRIORITY_SURCHARGE | TIME_WINDOW_SURCHARGE | CATEGORY_MULTIPLIER | CUSTOMER_SURCHARGE`),
`condition` Json (Zod-validated: `priorities[]`, `dayOfWeek?`, `timeFrom?`, `timeTo?`,
`holidayOnly?`, `categoryIds?`, `compoundIds?`), `adjustmentType` (`PERCENT | FIXED`),
`value` Decimal(14,2), `appliesTo` (`SERVICE_TOTAL | PARTS | LINE`),
`stacking` (`SUM | MAX`), `capPercent?` Decimal(5,2), `status` (`ACTIVE | INACTIVE`),
`effectiveFrom`, `effectiveTo?`, audit fields.

**InspectionFee**:

`feeNumber` (`INSPECTION_FEE` sequence, prefix `INF`), `serviceRequestId?`, `inspectionId?`,
`workOrderId?` (must be type INSPECTION when present), `customerId`, `propertyId`, `categoryId`,
`serviceId?`, `amount` Decimal(14,2), `currency`, `status`
(`PENDING | COLLECTED | DEDUCTED | WAIVED | CANCELLED`), `collectedBy`
(`COMPANY | TECHNICIAN`), `technicianId?` (required when collected by a technician),
`collectionReference?`, `collectedAt?`, `deductedInQuotationId?`, `waivedReason?`, `waivedBy?`,
`notes`, audit fields. One active fee per inspection: advisory lock + check in transaction.
**No journal entries** – technician collection rows are the clearing payload for the Accounting
PART (documented contract).

**Quotation** (status machine, see §3):

`quotationNumber` (existing `QUOTATION` sequence), `revision` Int ≥ 1, `supersedesId?` (self),
`serviceRequestId?`, `inspectionFeeId?`, `customerId`, `propertyId`, `unit?`, `categoryId`,
`serviceId?`, `workOrderId?`, `addendumOfWorkOrderId?` (supplemental quotations),
`priority` (RequestPriority), `scheduledFor?`, `currency`, `exchangeRate?` Decimal(18,8),
`grandTotalBase` Decimal(14,2), `status`
(`DRAFT | PENDING_INTERNAL_APPROVAL | READY_TO_SEND | SENT | CUSTOMER_APPROVED |
CUSTOMER_REJECTED | EXPIRED | CANCELLED | SUPERSEDED | CONVERTED_TO_WORK_ORDER`),
`validUntil`, `sentAt?`, `decisionChannel?`, `decisionContactName?`, `decisionReason?`,
`decisionEvidenceFileId?`, `decisionRecordedBy?`, `customerDecisionAt?`,
`waiveReason?` (zero-charge waivers), `notesInternal`, `notesCustomer`, `terms`,
`warrantyDays`, `subtotal`, `surchargeTotal`, `partsTotal`, `inspectionFeeTotal`,
`discountTotal`, `taxTotal`, `grandTotal` (all Decimal(14,2), server-computed),
`internalApprovalRequired` Boolean, `internalApprovedBy?`, `internalApprovedAt?`,
audit fields. Unique `(tenantId, quotationNumber, revision)`.

**QuotationLine**: `quotationId`, `lineType`
(`SERVICE | LABOR | PART | INSPECTION_FEE | SURCHARGE | DISCOUNT | OTHER`), `serviceId?`,
`inventoryItemId?`, `inspectionFeeId?` (typed link for deduction), `description`,
`quantity` Decimal(12,3), `unitPrice` Decimal(14,2), `lineTotal` Decimal(14,2),
`priceSnapshot` Json (resolved price + applied rules + technician final price),
`supplierId?`, `supplierInvoiceFileId?`, `internalCost` Decimal(14,2)? (never in customer
payloads), `taxRate` Decimal(5,2)?, `sortOrder`.

**QuotationEvent** (append-only): `quotationId`, `type`, `userId?`, `notes?`, `metadata` Json?,
`createdAt`.

### 2.2 Additive changes to existing tables (nullable, documented backfill)

- `WorkOrder.quotationId` (nullable FK → Quotation) – backfill: none; populated on conversion.
- `WorkOrder.executedWithoutApproval` Boolean default false + `executedWithoutApprovalReason?`
  – emergency-exception flag (backfill: defaults).
- `WorkOrder.supplementalRequired` Boolean default false – set by ADDITIONAL_WORK_REQUIRED,
  cleared transactionally when the supplemental quotation decision is recorded.
- `AttachmentEntityType`: add `QUOTATION`, `QUOTATION_DECISION`, `INSPECTION_FEE`,
  `PRICE_LIST` (enum ADD VALUE – additive).
- `AttachmentCategory`: add `CUSTOMER_APPROVAL`, `SUPPLIER_INVOICE`.
- `DocumentSequence`: seed row `INSPECTION_FEE` / prefix `INF` (data, via seed upsert).

### 2.3 Settings module `pricing` (Zod-validated, persisted, audited)

- `inspectionFees`: `{ defaultAmount, byCategory: Record<categoryId, amount>, byService:
  Record<serviceId, amount>, deductible: true, refundable: false, currency: "EGP" }`
  – amount resolution order: byService → byCategory → defaultAmount.
- `surcharges`: `{ urgentPercent: 30, urgentPriorities: ["URGENT"], sameDayOnly: true,
  eveningPercent: 0, eveningFrom: "18:00", eveningTo: "23:59", fridayPercent: 0,
  holidayPercent: 0, holidays: [], capPercent: null }` – the Gouna plan's +30% lives here as a
  **configurable setting**, never as a code constant and never as a seeded rule row.
- `quotations`: `{ validityDays: 14, autoSendMaxAmount: 0, segregationOfDuties: true,
  maxDiscountPercent: 0, autoSendDiscountLimit: 0, rounding: "HALF_UP", showTaxOnQuotation: true }`
- `billing`: `{ requireApprovalBeforeExecution: true, enforceUrgentSameDay: false,
  unapprovedExecutionWarningDays: 3, blockCompletionOnAdditionalWork: true }`

---

## 3. Quotation status machine (server-side transition map)

```
DRAFT ──────────────► PENDING_INTERNAL_APPROVAL ──► READY_TO_SEND ──► SENT
  │                        │ (reject → DRAFT)            │              ├──► CUSTOMER_APPROVED ──► CONVERTED_TO_WORK_ORDER
  │                        │                             │              ├──► CUSTOMER_REJECTED
  ├──► CANCELLED           └──► CANCELLED                ├──► EXPIRED   ├──► EXPIRED (lazy)
  │                                                       │              └──► CANCELLED
  └──(small/normal quotes: DRAFT ─► READY_TO_SEND direct when internal approval is NOT required)
SENT / CUSTOMER_APPROVED ──► SUPERSEDED (by revision n+1)
```

- Only `DRAFT` / `PENDING_INTERNAL_APPROVAL` are editable; after `SENT` the quotation is
  immutable – changes create revision n+1 (`supersedesId` chain, old → `SUPERSEDED`).
- Expiry (`validUntil`) is evaluated lazily on read and on every transition; expired quotations
  cannot be approved or converted.
- Internal approval is required when `grandTotal > quotations.autoSendMaxAmount` or any
  out-of-range/override price or a discount above `autoSendDiscountLimit` is present.
  Four-eyes rule: approver ≠ creator when `segregationOfDuties` (default true).

**Model note (documented decision D1):** §8 of the PART 04 brief lists both a `status` and an
`approvalStatus` field. They describe one machine (the approval-status list is a subset of the
status machine minus the pre-approval states). Keeping two overlapping enums would violate the
single-source-of-truth transition-map pattern used in PART 03, so **only `status` is
implemented**; `PENDING_INTERNAL_APPROVAL` covers `INTERNAL_PENDING`, `READY_TO_SEND` covers
`INTERNAL_APPROVED/NOT_REQUIRED`. Every §8 semantic is preserved.

---

## 4. Design decisions (documented before implementation)

- **D1 – Single quotation status field** (see §3).
- **D2 – Price-period overlap prevention:** transaction-scoped advisory lock on
  `hashtext(tenant:service)` + overlap re-check inside the transaction. Chosen over a
  `tsrange` exclusion constraint because the latter needs the `btree_gist` extension, which
  requires privileges a managed PostgreSQL may not grant. The lock is the same proven pattern
  as PART 03 `lockTechnician`.
- **D3 – Category default inspection fee lives in settings** (`pricing.inspectionFees`), not in
  a `ServiceCategoryPricing` table: fewer tables, Zod-validated, audited with before/after by
  the existing settings pipeline. Per-service overrides stored in the same object.
- **D4 – Deductible inspection fee mechanics:** the quotation carries an `INSPECTION_FEE` line
  plus, when `inspectionFees.deductible = true`, an automatic `DISCOUNT` line of the same
  amount labelled “Inspection fee deduction (INF-nnnnn)”. Net grand-total effect is zero, the
  deduction is visible on the customer print, and the fee flips to `DEDUCTED`
  (transactional, one-time, advisory-locked) when the customer approves the quotation.
- **D5 – `ServiceRequest.commercialApprovalStatus` is derived** (computed from the linked
  quotation at read time) instead of a denormalized column: the request status itself plus the
  linked quotation are the only sources of truth; no drift possible.
- **D6 – Revision concurrency:** unique `(tenantId, quotationNumber, revision)` +
  advisory lock on `hashtext(tenant:quotationNumber)`; conversion guarded by an advisory lock
  on the quotation id → concurrent double conversion leaves exactly one work order.
- **D7 – Customer decision lives on the Quotation row** (channel, contact name, reason,
  evidence file, recordedBy/At). Revisions are separate rows, so history is preserved without
  a child table.
- **D8 – Money:** all arithmetic with `Prisma.Decimal` (decimal.js), amounts parsed from
  strings, rounding HALF_UP to 2 decimals (settings-configurable label). No floating point.
- **D9 – Tax:** informational only (`pricing.showTaxOnQuotation` + `tax.defaultVatRate`);
  no tax accounts (Accounting PART).
- **D10 – Multi-currency:** transaction currency + manually entered `exchangeRate` +
  `grandTotalBase`; currencies outside `currency.enabledCurrencies` are rejected.
- **D11 – Signed customer view:** NOT implemented in PART 04 (documented as a future
  integration point per §8 “optional”); no fake approval button ships.
- **D12 – Rule evaluation order (pure function, unit-tested):**
  service price (FIXED, or technician-final within RANGE) → priority surcharge →
  time-window surcharge → per-rule cap → global cap → discount → tax display.
  Active `PricingRule` rows are evaluated first; the settings-derived defaults (urgent/evening/
  Friday/holiday) apply only where no explicit rule of the same type matched, so the Gouna plan
  defaults work out of the box but never fight explicit rules.
- **D13 – Carry-over debt T6/T7 will be implemented** (session-revocation check in
  `authenticate`; timezone-aware numbering reset) because both are possible without
  architectural change; trade-offs documented in SECURITY.md.
- **D14 – File serving (T4):** the public `/uploads/` static route is removed. Files are served
  by `GET /api/files/:id/content` (authenticated, `files.read`, tenant-checked, correct
  Content-Type + `Content-Disposition`). Existing `StoredFile.url` values are kept for
  traceability and documented as historical (never used for access control); the frontend
  fetches content via the authenticated endpoint.

---

## 5. PART 03 workflow integration (Module E)

- **Service request:** new transition-map entries
  `READY_FOR_OPERATIONAL_APPROVAL → PENDING_COMMERCIAL_APPROVAL` (exists),
  `PENDING_COMMERCIAL_APPROVAL → APPROVED_FOR_EXECUTION` (guarded: linked quotation
  `CUSTOMER_APPROVED` & not expired, **or** zero-charge waiver with `quotations.waive` +
  reason), `PENDING_COMMERCIAL_APPROVAL → UNDER_REVIEW` (reason required; driven by
  rejection/expiry or manually). Driven transactionally by the quotation endpoints.
- **Work order execution gate:** `WORK_STARTED` blocked while a linked quotation is not
  `CUSTOMER_APPROVED` (setting `billing.requireApprovalBeforeExecution`); `INSPECTION` type
  exempt; `EMERGENCY` exception only with `work_orders.execute_without_approval` + mandatory
  reason + `executedWithoutApproval` flag → “unapproved executed jobs” dashboard list.
- **Supplemental quotations:** `ADDITIONAL_WORK_REQUIRED` on a billable WO sets
  `supplementalRequired`; completion submission is blocked (configurable) until a customer
  decision is recorded on the supplemental quotation.
- **Scheduling:** urgent-priced jobs must be scheduled on the same local day as
  `scheduledFor` when `billing.enforceUrgentSameDay` is on.

---

## 6. Risk register

| Risk | Mitigation |
|---|---|
| Enum ADD VALUE inside migration transactions | hand-written migration SQL, verified against the embedded PostgreSQL 17 used by tests |
| Regressions in PART 01–03 suites | full suite must pass after the debt fixes and again after each module lands |
| Frontend scope (11 page areas) | reuse `ui.tsx` / `master.tsx` / `ops.tsx` primitives; no new CSS framework |
| Arabic payload on Windows test DB | T5 `initdbFlags` fix verified by the existing Arabic tests |

**No blockers.** Implementation may start with the carry-over debt (T1–T8), followed by the
database migration and Modules A–G.
