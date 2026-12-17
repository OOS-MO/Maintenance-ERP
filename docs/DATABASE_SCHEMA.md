# DATABASE SCHEMA — OOS Maintenance ERP

_Part 01 (Foundation) + Part 02 (Master Data). Source of truth:
`database/schema/schema.prisma` → migrations in `database/migrations/`._

> Correction (PART 02 review, issue A): PART 01 shipped **11 business
> tables** (Prisma models), not 13 as previously documented — the earlier
> count double-counted join tables. PostgreSQL's internal `_prisma_migrations`
> is not a business table. PART 02 adds **21 models** (32 total).

## Conventions

- Primary keys: `cuid()` strings.
- Every business table carries `tenantId` (FK → `tenants`) — tenant-ready.
- Timestamps: `createdAt` / `updatedAt` on all mutable tables.
- User attribution: `createdBy` / `updatedBy` where meaningful.
- Soft deletion: `deletedAt` on `users` and `roles`.
- Passwords/secrets are never stored in plaintext (`passwordHash`, `refreshHash`).
- Referential integrity enforced by FKs; cascades only for join rows
  (`UserRole`, `RolePermission`, `Session`).

## Tables

### tenants
| Column | Type | Notes |
|---|---|---|
| id | PK (cuid) | |
| name | text | e.g. "Gouna Maintenance Project" |
| slug | unique | e.g. `gouna` |
| isDefault | bool | default tenant for login resolution |

### users
| Column | Type | Notes |
|---|---|---|
| tenantId | FK tenants | |
| email | text | unique per tenant (`@@unique([tenantId,email])`) |
| passwordHash | text | bcrypt cost 10 |
| fullName, phone | text | |
| isActive | bool | |
| mustChangePassword | bool | forced change after reset/creation |
| failedLoginCount | int | lockout counter |
| lockedUntil | timestamp? | lockout expiry |
| lastLoginAt | timestamp? | |
| createdBy / updatedBy | text? | attribution |
| deletedAt | timestamp? | soft delete |

### roles / permissions
- `roles`: tenant-scoped (`@@unique([tenantId, code])`), `isSystem` protects
  SUPER_ADMIN/ADMIN.
- `permissions`: global catalog (`code` unique) — 13 codes seeded.
- `role_permissions` (roleId, permissionId) PK-pair, cascade delete.
- `user_roles` (userId, roleId) PK-pair, cascade delete.

### sessions
| Column | Type | Notes |
|---|---|---|
| userId | FK users, cascade | |
| refreshHash | text unique | SHA-256 of the refresh token |
| expiresAt / revokedAt | timestamps | revocation + TTL |
| ip / userAgent | text? | device attribution |
| lastUsedAt | timestamp | rotation tracking |

### settings
- `@@unique([tenantId, module, key])`, `value Json`, `updatedBy`.
- Modules seeded: `company`, `branding`, `currency`, `tax`, `payments`, `auth`.
- Every value is validated against a strict zod schema before persistence.

### audit_logs
- Immutable. `module`, `action`, `entityType`, `entityId`, `before`/`after`
  (JSON), `userId` (nullable FK), `ip`, `userAgent`, `createdAt`.
- Indexes: `(tenantId, createdAt)`, `(tenantId, module)`,
  `(entityType, entityId)`, `(userId)`.
- No API allows mutation or deletion of audit rows.

### document_sequences
- `@@unique([tenantId, docType])`, `prefix`, `nextNumber`, `padding`,
  `resetPolicy` (`NEVER|YEARLY|MONTHLY` enum), `lastResetPeriod`.
- Allocation is a single atomic `UPDATE … RETURNING` — see BUSINESS_RULES.md.

### stored_files
- Metadata for uploads: `originalName`, `storageKey` (unique generated ULID),
  `url`, `mimeType`, `sizeBytes`, `uploadedBy`.
- Physical bytes on the local-disk driver under `backend/uploads/` (S3 driver
  arrives with the integration layer, same metadata contract).

## PART 02 — Master data tables

All tables below carry `tenantId` (FK → `tenants`), `createdAt`/`updatedAt`
and `createdBy`/`updatedBy` unless noted. Deletion is by archive/deactivation
except for unreferenced catalog rows.

### customers
- `code` unique per tenant (CUS sequence); `customerType`
  INDIVIDUAL|COMPANY; bilingual names; `primaryPhone` + normalized copies of
  every phone/WhatsApp number (index on `primaryPhoneNormalized` for duplicate
  warnings — **phones are not unique constraints**).
- `externalWhatsappId` unique per tenant when present (future channel
  matching); `externalFacebookId` free until the integration PART.
- Status ACTIVE|ARCHIVED (archiving only, no delete).

### properties
- FK `customerId` → customers (tenant-validated at write time);
  `propertyType` VILLA|APARTMENT|COMMERCIAL_UNIT|OFFICE|OTHER;
  compound/zone/building/unitNumber; `latitude`/`longitude` (float, range
  validated); accessInstructions; code unique per tenant (PRP sequence).
- Status ACTIVE|ARCHIVED. **No delete endpoint** — future operational records
  can never be orphaned. Indexes on compound/zone for filtering.

### skills / service_areas
- Tenant catalogs shared by technicians and the service catalog:
  `code` unique per tenant, `nameEn`, `nameAr`, `description`.
- Deleted only when unreferenced (409 otherwise).

### technicians
- `code` (TEC sequence), `technicianType` EMPLOYEE|INDEPENDENT_CONTRACTOR,
  status ACTIVE|INACTIVE|SUSPENDED|ON_LEAVE|UNAVAILABLE, `mobile` +
  normalized copy, `specializationId` → skills (nullable), `workSchedule`
  validated JSON: `[{day:1..7, active, start:"HH:mm", end:"HH:mm"}]`.

### technician_skills / technician_service_areas / service_skills
- PK-pair join rows (cascade delete from both sides).

### technician_agreements
- FK `technicianId` (cascade); `title`, `reference`, `startDate`, `endDate`,
  `status` DRAFT|ACTIVE|EXPIRED|TERMINATED, `fileId` (linked upload), terms.
  Only DRAFT rows may be deleted.

### technician_leaves
- Inclusive date range (`startDate`/`endDate`, day precision), `leaveType`
  REGULAR_DAY_OFF|ANNUAL_LEAVE|EMERGENCY_LEAVE|SICK_LEAVE|UNAVAILABLE,
  status PENDING|APPROVED|REJECTED|CANCELLED, `approvedBy`/`approvalDate`.
- Overlap between PENDING/APPROVED records of the same technician is
  rejected by the service layer. Indexes for range queries.

### technician_rewards
- `recordType` (7 values), `amount` Decimal(14,2) **non-negative**,
  `currency` (validated against settings), `direction` INCREASE|DECREASE
  (only for OTHER_ADJUSTMENT), `approvalStatus`
  DRAFT|PENDING_APPROVAL|APPROVED|REJECTED|CANCELLED, `approvedBy`,
  `approvalDate`, `relatedWorkOrderRef` (plain string until PART 03 work
  orders exist). Approved rows are immutable at the API level.

### suppliers / supplier_contacts
- Supplier: `code` (SUP sequence), 4 types, tax registration number, payment
  terms, status ACTIVE|ARCHIVED, normalized phone columns.
- Contacts: FK `supplierId` (cascade), name/position/phone/email; full CRUD
  with the parent's permission.

### service_categories / services
- Category: `code`, bilingual names, `sortOrder`, status ACTIVE|INACTIVE
  (delete refused while services exist).
- Service: `code`, FK `categoryId` (tenant-validated), bilingual names,
  `estimatedDurationMinutes`, status ACTIVE|INACTIVE, `service_skills` join
  to the shared skill catalog.

### item_categories / units_of_measurement / warehouses
- Catalogs with `code` unique per tenant; deletes refused while referenced
  (items).
- Warehouse: `isMain` (exactly one MAIN per tenant, cannot be demoted or
  deactivated), `isActive` for later soft-retirement. **No delete** — future
  stock references them.

### inventory_items
- `code` unique per tenant, FKs to `item_categories` and `units_of_measurement`
  (tenant-validated), optional FK `preferredSupplierId` → suppliers,
  `itemType` SPARE_PART|CONSUMABLE|EQUIPMENT|TOOL|OTHER,
  `minStockLevel`/`reorderLevel` Decimal(14,3) ≥ 0, status ACTIVE|INACTIVE.
  **Master data only** — no stock quantity columns exist in PART 02.

### attachments
- Polymorphic link: `entityType` CUSTOMER|PROPERTY|TECHNICIAN + `entityId` +
  FK `fileId` → stored_files (cascade). Entity existence, tenant ownership
  and the owning module's permission are validated in the service layer
  (documented trade-off — one table instead of three near-identical ones).
  Unique `(tenantId, entityType, entityId, fileId)`.

## Enums summary (PART 02)
`CustomerType`, `CustomerStatus`, `PropertyType`, `PropertyStatus`,
`TechnicianType`, `TechnicianStatus`, `AgreementStatus`, `LeaveType`,
`LeaveStatus`, `RewardType`, `ApprovalStatus`, `AdjustmentDirection`,
`SupplierType`, `SupplierStatus`, `ServiceStatus`, `ItemType`, `ItemStatus`,
`AttachmentEntityType`.

## Migrations

| Migration | Contents |
|---|---|
| `20261217085217_init` | All PART 01 tables, enums, constraints and indexes |
| `20261217094449_part02_master_data` | All PART 02 tables (21 models), enums, FKs, unique constraints and indexes |

Apply with `npm run db:migrate` (production: `prisma migrate deploy`).
Breaking changes require a new reviewed migration — never edit an applied one.
