# PART 03 – Pre-Implementation Review (Compatibility Assessment)

Date: 2026-12-17 · Reviewer: ZCode · Status: **PART 02 verified complete – PART 03 can proceed**

## 1. Repository inspection

| Area | Finding |
| --- | --- |
| Migrations | 2 applied migrations (`init`, `part02_master_data`). Neither is modified by PART 03; a **new** migration `part03_operations` carries all changes (Master Instructions rule + PART 03 §2). |
| Prisma schema | 880 lines, tenant-scoped business tables, migrations in `database/migrations/`, client generated against `backend/prisma.config.ts`. |
| Auth / RBAC | JWT + rotating refresh sessions, server-enforced `requirePermission`, 30s permission cache with invalidation hooks. PART 03 only adds permission codes + routes. |
| Audit | Immutable `AuditLog` with before/after snapshots, `writeAudit()` service. PART 03 reuses it for every significant operation. |
| Numbering | Atomic `UPDATE…RETURNING` allocator (`allocateDocumentNumber`). `SERVICE_REQUEST` (SR) and `WORK_ORDER` (WO) sequences already seeded; PART 03 adds `INSPECTION` (INSP). |
| Files / attachments | Secure upload pipeline (MIME whitelist, size cap, generated keys) + polymorphic `Attachment`. PART 03 extends the entity-type enum and adds a `category` column (additive). |
| Tests | 48 tests across 16 files, managed by `backend/tests/db-manager.mjs` (embedded PG on :54330). PART 03 adds suites; the full suite runs every time. |

## 2. PART 02 dependencies required by PART 03

| PART 03 need | PART 02 provides | Verdict |
| --- | --- | --- |
| Customer on requests / WOs | `Customer` (code, status, phone normalization) | ✔ |
| Property per customer (validated relationship) | `Property.customerId` FK | ✔ |
| Technicians + skills + specialization | `Technician`, `TechnicianSkill`, `Skill` | ✔ |
| Availability & leave for assignment validation | `Technician.workSchedule` (validated JSON), `TechnicianLeave`, `computeDayAvailability()` | ✔ |
| Service categories & types | `ServiceCategory`, `Service` | ✔ |
| Operational attachments | `StoredFile` + `Attachment` polymorphic link | ✔ (extended) |
| Document numbering | `DocumentSequence` allocator | ✔ |
| Timezone configuration | **Missing** | ➕ Added as `localization.timezone` settings module (seeded `Africa/Cairo`, changeable; no hardcoded El Gouna logic). |
| Completion checklist templates | **Missing** | ➕ Added `CompletionChecklistItem` (per service category, seeded defaults, CRUD API). |

## 3. Data-model additions (new migration only)

New enums: `RequestSource`, `RequestPriority`, `ServiceRequestStatus`, `InspectionType`, `InspectionResult`, `WorkOrderType`, `WorkOrderStatus`, `AssignmentStatus`, `ExecutionEventType`, `CompletionStatus`, `VerificationDecision`, `AttachmentCategory`.

New models: `ServiceRequest`, `Inspection` (+ `InspectionSkill`), `WorkOrder` (+ `WorkOrderSkill`), `WorkOrderAssignment`, `WorkOrderSchedule`, `WorkExecution`, `ExecutionEvent` (append-only), `WorkCompletion`, `WorkVerification`, `CompletionChecklistItem`.

Additive changes to existing tables: `AttachmentEntityType` enum gains `SERVICE_REQUEST / INSPECTION / WORK_ORDER / EXECUTION / COMPLETION`; `Attachment` gains `category` (default `GENERAL`). No column on an existing table is removed or retyped.

## 4. Design decisions & documented trade-offs

1. **Work Order number, not composite key, is the external identifier** – `@@unique([tenantId, workOrderNumber])`, same for requests (`requestNumber`) and inspections (`inspectionNumber`).
2. **Status transitions are rule tables, not free PATCH** – `ServiceRequestStatus` and `WorkOrderStatus` transitions live in server-side maps (`ops-shared.ts`); each transition names the required permission and whether a reason is mandatory. The generic endpoint rejects anything not in the map (PART 03 §6 “no arbitrary moves”).
3. **Assignment history as rows** – reassignment ends the previous assignment row (`ENDED` states) and creates a new one; no row is deleted. Concurrent assignment safety uses `pg_advisory_xact_lock` on the technician id inside the validating transaction, so two racing requests cannot both pass the overlap check.
4. **Schedule rescheduling appends** – a reschedule supersedes the old slot (`supersededAt`) and creates a new row with a mandatory reason; the calendar always shows the active slot. Overlap detection considers active slots only.
5. **Execution events are immutable** – no DELETE/UPDATE route exists; corrections are new events (`eventType=CORRECTION`, `correctsEventId`, reason mandatory).
6. **Completion → verification handoff** – completion submission sets `COMPLETED`; a distinct action moves it to `PENDING_VERIFICATION`; verification approve → `VERIFIED`, reject (reason mandatory) → `IN_PROGRESS` with the completion record marked `REJECTED`. `CLOSED` is refused unless a completion + verification exist, except `CANCELLED` (its own authorized path with mandatory reason).
7. **Inspection results drive the request** – creating/updating an inspection with a result auto-transitions an `INSPECTION_REQUIRED`/`UNDER_REVIEW` request (`INSPECTION_COMPLETED`/`NO_INSPECTION_REQUIRED` → `READY_FOR_OPERATIONAL_APPROVAL`, etc.). `NOT_SERVICEABLE` does **not** auto-reject (that would bypass the reject permission); the coordinator decides.
8. **No financial anything** – no prices, quotations, payroll or inventory transactions are introduced; `PENDING_COMMERCIAL_APPROVAL` is a terminal handoff state that only PART 04 will be able to move forward (only `CANCELLED` / return-to-review are possible now).

## 5. Blockers

None. PART 02 is complete, its data model supports every PART 03 relationship, and the required infrastructure (auth, RBAC, audit, numbering, storage, settings, list-query helpers) is reusable as-is.
