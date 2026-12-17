# DATABASE CHANGES — OOS Maintenance ERP

Per-PART migration records. Prisma schema:
`database/schema/schema.prisma`; migrations in `database/migrations/`.

# PART 03 — Operations Management

**Migration: `20261217105106_part03_operations`** (new file; no previously
applied migration was touched). Prisma schema: `database/schema/schema.prisma`.

## New enums

| Enum | Values |
|---|---|
| `RequestSource` | PHONE, WHATSAPP, FACEBOOK, EMAIL, WEBSITE, WALK_IN, OTHER |
| `RequestPriority` | LOW, NORMAL, HIGH, URGENT, EMERGENCY |
| `ServiceRequestStatus` | NEW, UNDER_REVIEW, AWAITING_CUSTOMER_INFORMATION, INSPECTION_REQUIRED, READY_FOR_OPERATIONAL_APPROVAL, PENDING_COMMERCIAL_APPROVAL, APPROVED_FOR_EXECUTION, CONVERTED_TO_WORK_ORDER, REJECTED, CANCELLED |
| `InspectionType` | INITIAL, FOLLOW_UP, VERIFICATION, OTHER |
| `InspectionResult` | NO_INSPECTION_REQUIRED, INSPECTION_COMPLETED, ADDITIONAL_INSPECTION_REQUIRED, CUSTOMER_INFORMATION_REQUIRED, REQUIRES_COMMERCIAL_REVIEW, NOT_SERVICEABLE |
| `WorkOrderType` | INSPECTION, CORRECTIVE_MAINTENANCE, PREVENTIVE_MAINTENANCE, EMERGENCY, FOLLOW_UP |
| `WorkOrderStatus` | DRAFT, PENDING_APPROVAL, APPROVED, READY_FOR_ASSIGNMENT, ASSIGNED, SCHEDULED, ACCEPTED_BY_TECHNICIAN, IN_PROGRESS, ON_HOLD, PENDING_CUSTOMER, PENDING_PARTS, COMPLETED, PENDING_VERIFICATION, VERIFIED, CLOSED, CANCELLED |
| `AssignmentStatus` | PENDING_ACCEPTANCE, ACCEPTED, DECLINED, REASSIGNED, ENDED |
| `ExecutionEventType` | TECHNICIAN_ACCEPTED, TECHNICIAN_ARRIVED, WORK_STARTED, WORK_PAUSED, WORK_RESUMED, WORK_COMPLETED, CUSTOMER_NOT_AVAILABLE, ADDITIONAL_WORK_REQUIRED, CORRECTION |
| `CompletionStatus` | SUBMITTED, REJECTED |
| `VerificationDecision` | VERIFIED, REJECTED |
| `AttachmentCategory` | GENERAL, PHOTO, DOCUMENT, BEFORE, DURING, AFTER, REPORT |

## New tables

| Table | Key columns | Notes |
|---|---|---|
| `ServiceRequest` | `requestNumber` unique per tenant, customer FK, property FK, coordinator FK, category FK, service FK nullable | soft delete `deletedAt`; status/reason fields; indexes on status, priority, customer, property, request dates |
| `Inspection` | `inspectionNumber` unique per tenant, request FK, inspector FK (User), result nullable | multiple rows per request allowed (history) |
| `InspectionSkill` | PK (inspectionId, skillId) | required technician skills |
| `WorkOrder` | `workOrderNumber` unique per tenant, request FK nullable, customer/property/category/service FKs, primary technician FK, coordinator/approver FKs | planned + actual dates indexed; approval + cancellation audit fields |
| `WorkOrderSkill` | PK (workOrderId, skillId) | feeds eligibility validation |
| `WorkOrderAssignment` | WO FK, technician FK, status, overrideReason | history rows, never deleted |
| `WorkOrderSchedule` | WO FK, technician FK, scheduledStart/End, supersededAt, rescheduleReason | append-only rescheduling |
| `WorkExecution` | `workOrderId` UNIQUE | one execution record per WO |
| `ExecutionEvent` | WO FK, eventType, occurredAt, correctsEventId self-FK | append-only |
| `WorkCompletion` | `workOrderId` UNIQUE, checklist JSON, status | one completion per WO (resubmittable) |
| `WorkVerification` | WO FK, decision, reason | full decision history |
| `CompletionChecklistItem` | unique (tenant, category, label) | configurable templates |

## Additive changes to existing tables

- `Attachment`: new column `category AttachmentCategory DEFAULT GENERAL`.
- `AttachmentEntityType`: + SERVICE_REQUEST, INSPECTION, WORK_ORDER,
  EXECUTION, COMPLETION (existing values untouched — PART 02 attachments
  keep defaulting to GENERAL).
- New back-relations (non-breaking, metadata only): `Tenant`, `Customer`,
  `Property`, `Technician`, `Skill`, `ServiceCategory`, `Service`, `User`.

## Referential integrity

All operational FKs reference tenant-scoped master data; customer/property
coherence is additionally validated at the application boundary
(`PROPERTY_CUSTOMER_MISMATCH`). Cascades: join tables and execution/event
rows cascade with their parent WO/inspection; master-data rows are archived,
never hard-deleted, so operational records can never be orphaned.

## Sequences and settings (seed, idempotent upserts)

- `DocumentSequence INSPECTION` (prefix `INSP`, 5 digits) —
  `SERVICE_REQUEST` and `WORK_ORDER` already existed from PART 01 seeding.
- `Setting localization.timezone = "Africa/Cairo"` (validated IANA name,
  editable via Settings API; drives scheduling day boundaries).
- `CompletionChecklistItem` defaults × 10 per seeded service category.
- 34 new permission rows + ADMIN role subset (see implementation report §5).

---

# PART 05 — Accounting Engine

**Migration: `20261218100000_part05_accounting`** (new file; no previously
applied migration was touched; new tables + two additive columns only).
Prisma schema: `database/schema/schema.prisma`.

## New tables (15)

| Table | Key columns | Notes |
|---|---|---|
| `Account` | `code` unique per tenant, `type` ASSET\|LIABILITY\|EQUITY\|REVENUE\|EXPENSE, `parentId` self-FK, status ACTIVE\|INACTIVE, flags `isPostable`, `isCash`, `isBank`, `isControl`, `isManual` | seeded chart-of-accounts template (codes 1000..5450, docs/ACCOUNTING_RULES.md §3); control accounts excluded from manual journals |
| `FiscalYear` | `label` unique per tenant, `startDate`/`endDate` | overlap rejected per tenant (trigger) |
| `FiscalPeriod` | `yearId` FK, `sequence`, `startDate`/`endDate`, status OPEN\|SOFT_CLOSED\|LOCKED\|CLOSED, `reopenCount` | unique (year, sequence); overlap rejected per tenant (trigger); lock/unlock audited |
| `JournalEntry` | `entryNumber` unique per tenant (JE sequence), `periodId` FK, `entryDate`, status DRAFT\|POSTED\|REVERSED, `sourceType`/`sourceId`/`sourceNumber`, `currency`, `exchangeRate`, `idempotencyKey` unique per tenant, `reversalOfId` self-FK (unique — one reversal per original), totals + base totals `Decimal(14,2)` | POSTED entries balance in tx AND base currency (CHECK); POSTED/REVERSED immutable (trigger; sole sanctioned change: status POSTED→REVERSED by the reversal routine) |
| `JournalLine` | `entryId` FK, `lineNo`, `accountId` FK, `debit`/`credit`/`baseDebit`/`baseCredit` Decimal(14,2), optional analysis dims (customerId, technicianId, supplierId, propertyId, serviceCategoryId, quotationId), `costCenterId` FK | unique (entry, lineNo); amounts non-negative, debit XOR credit (CHECK); lines of non-DRAFT entries immutable (trigger); lines may only reference ACTIVE postable same-tenant accounts (trigger) |
| `PostingRule` | `code` unique per tenant, `eventType`, status ACTIVE\|INACTIVE\|PENDING_POLICY, `template` JSON, `effectiveFrom`/`To` | seeded rules incl. Q4 `TECHNICIAN_JOB_SHARE` disabled and PART 06/07 placeholders (docs/POSTING_RULES.md) |
| `ExchangeRate` | unique (tenant, currency, date), rate Decimal(18,8) | manual entry; posting-time resolution |
| `CostCenter` | `code` unique per tenant, type SERVICE_CATEGORY\|COMPOUND, `parentId` self-FK | defaults to the source document's service category (Q9) |
| `CostCenterLink` | unique (tenant, serviceCategoryId), `costCenterId` FK, optional `propertyId` | auto-creates a cost center per existing category at seed |
| `AccountingEvent` | unique (tenant, eventType, sourceId), status PENDING\|POSTED\|PENDING_POLICY\|FAILED\|SKIPPED_BY_RULE, `payload` JSON, `journalEntryId` FK, `lastError` | outbox row written in the same transaction as the business change; FAILED is retryable, never silently dropped |
| `CashBankAccount` | `kind` CASH\|BANK (spec's BankAccount + CashAccount unified — documented decision), name, `accountId` FK, currency | manages cash/bank movement accounts (1101 / 1110) |
| `TechnicianCashRemittance` | `remittanceNumber` (REM sequence), `technicianId` FK, method CASH\|BANK_TRANSFER, amount, status DRAFT|RECEIVED|CANCELLED, `journalEntryId` FK | receive posts Dr cash/bank, Cr clearing 1150 |
| `TechnicianCashRemittanceFee` | PK (remittanceId, feeId) | links remitted fees; only outstanding, non-remitted fees of the same technician accepted |
| `CustomerOpenItem` / `SupplierOpenItem` / `TechnicianOpenItem` | party FK, `originType`, amount, status OPEN\|SETTLED, optional document refs | TechnicianOpenItem rows are created when approved rewards post; customer/supplier tables hold no rows until PART 06 |

## Additive changes to existing tables

- `InspectionFee`: new column `journalEntryId` (unique) — the posted
  collection entry link.
- `TechnicianReward`: new column `journalEntryId` (unique) — the posted
  incentive/deduction entry link.

## DB-level defence in depth (triggers / checks / uniques, all tested)

- CHECK: a POSTED entry balances in transaction AND base currency; totals
  non-negative.
- CHECK: line amounts non-negative; exactly one of debit/credit > 0 (zero and
  double-sided lines rejected).
- TRIGGER `JournalEntry_immutable`: UPDATE/DELETE of POSTED/REVERSED entries
  rejected (status/updatedAt/updatedBy exempt for the sanctioned
  POSTED→REVERSED transition performed by the reversal routine).
- TRIGGER `JournalLine_guard`: lines of non-DRAFT entries immutable.
- TRIGGER `JournalLine_account_check`: lines only reference ACTIVE, postable
  accounts of the same tenant.
- TRIGGER `Account_change_guard`: `code`/`type`/`parent` immutable once an
  account has journal history.
- TRIGGERS `FiscalPeriod_no_overlap` / `FiscalYear_no_overlap`: no
  overlapping periods/years per tenant.
- UNIQUE `(tenantId, idempotencyKey)` — duplicate posting impossible at the
  database level; retried posting returns the existing entry.
- UNIQUE `(tenantId, entryNumber)`, UNIQUE `(tenantId, eventType, sourceId)`
  on events, UNIQUE `reversalOfId`.

## Sequences and settings (seed, idempotent upserts)

- `DocumentSequence JOURNAL` (prefix `JE`, 6 digits) and `REMITTANCE`
  (prefix `REM`, 5 digits).
- New `accounting` settings module (fiscal-year start, monthly periods,
  posting-date policy, HALF_UP rounding, auto-post flags, lock policy,
  default cost-center type) — the confirmed policy answers Q1/Q3/Q6/Q10.
- 18 new `accounting.*` permission rows + the seeded **ACCOUNTANT** system
  role (upsert-only; SUPER_ADMIN reset) — see backend/src/seed.ts and
  docs/SECURITY.md.
