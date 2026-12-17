# DATABASE CHANGES — PART 03 (Operations Management)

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
