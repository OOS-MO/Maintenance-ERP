# PART 02 — PRE-IMPLEMENTATION REVIEW

**Project:** OOS Maintenance ERP (Gouna Maintenance Project — Egypt)
**Part:** 02 — Master Data Management
**Base release:** v0.1.0 (PART 01 Foundation)
**Review date:** 2026-12-17
**Status:** Complete — implementation started after this review

---

## 1. Existing architecture (verified against the code)

| Layer | Implementation (PART 01) | Reuse in PART 02 |
|---|---|---|
| Frontend | React 19 + TypeScript + Tailwind v4, Vite on :3000, `react-router`, API client with silent refresh (`frontend/src/api/client.ts`) | Unchanged; new pages follow the `UsersPage` pattern (list + modal forms + confirm dialogs) |
| Backend | Fastify 5 + TypeScript on :4000, modular monolith (`backend/src/modules/*`) | New modules registered in `app.ts` with the same plugin/prefix pattern |
| Database | PostgreSQL (embedded instance in the sandbox, port 54329 dev / 54330 test) + Prisma 6 | Extended via **new migrations only** |
| Auth | JWT access tokens (15 min) + rotating hashed refresh sessions; lockout; forced first-login password change | Reused as-is for all new endpoints |
| RBAC | 13 permission codes, server-side `requirePermission(code)` preHandler, 30 s permission cache | Extended with 26 new granular codes (same mechanism) |
| Audit | Immutable `audit_logs` with before/after JSON snapshots, `writeAudit()` service | Reused for every sensitive mutation in PART 02 |
| Numbering | `DocumentSequence` rows + atomic `UPDATE … RETURNING` allocation | Reused for CUS/PRP/TEC/SUP document sequences |
| Settings | `settings` table (module/key → JSON), zod-validated | Base currency (EGP) read for reward amounts; no new settings required |
| Files | `StoredFile` + local-disk driver, MIME whitelist, ≤ 2 MB | Reused as the storage backend for master-data attachments |

## 2. Existing database models (actual, reconciled)

PART 01 contains **11 Prisma models** (business tables):
`Tenant`, `User`, `Role`, `Permission`, `UserRole`, `RolePermission`,
`Session`, `Setting`, `AuditLog`, `DocumentSequence`, `StoredFile`.

Applied migration: `20261217085217_init` (single migration).

### Inconsistency A — documented table count (RESOLVED)

`docs/PHASE_COMPLETION_REPORTS.md` and `docs/CHANGELOG.md` claimed
"**13 tables**" for PART 01. The actual model count is **11** (the two
extra entries were miscounted join tables already included above;
PostgreSQL's internal `_prisma_migrations` table is not a business
table and must not be counted). Both documents are corrected to
"11 tables (Prisma models)" in this PART. `docs/DATABASE_SCHEMA.md`
is the authoritative source and lists all 11 — it matches the schema.

### Inconsistency B — numbering terminology (RESOLVED)

`docs/BUSINESS_RULES.md` rule 14 claimed allocation is
"**atomic and gap-free**" while rule 16 correctly acknowledged that a
rolled-back document creation **can leave a gap** (the sequence row is
bumped by a separate statement). The "gap-free" claim is removed
(§ Master Instructions: do not claim gap-free numbering unless rollback
and concurrency behavior proves it). Correct, proven properties:
**no duplicated numbers under any concurrency** (single
`UPDATE … RETURNING`) and **strict monotonic increase**; gaps are
possible and accepted.

### Inconsistency C — insecure default administrator password (RESOLVED)

Two hardcoded fallbacks existed:
`backend/src/config/env.ts` (`SEED_ADMIN_PASSWORD` default
`"Admin@12345!"`) and `database/seeds/seed.ts` (`|| "Admin@12345!"`).

Correction implemented in this PART:
- `env.ts` no longer provides a default; the variable is required
  when the seed runs.
- `seed.ts` **fails with a clear error** if `SEED_ADMIN_EMAIL` /
  `SEED_ADMIN_PASSWORD` are not provided, **except** when
  `NODE_ENV=test` (the explicitly isolated test database managed by
  `backend/tests/db-manager.mjs`, which always injects its own
  credential).
- `.env.example` documents the variables and instructs operators to
  generate a strong secret for production.
- No already-seeded account is modified by this change (see D).

### Inconsistency D — preserve the existing administrator and sessions

The seed only creates the initial administrator **if none exists**;
PART 02 makes no change to any `users` row and revokes no sessions.
The controlled-revocation exception (password reset / user deletion)
remains available through the existing audited endpoints. Verified:
the new migration touches no PART 01 table.

## 3. Existing reusable services

| Service | Location | PART 02 usage |
|---|---|---|
| `writeAudit` / `requestMeta` | `backend/src/services/audit.ts` | All create/update/archive/approve mutations |
| `allocateDocumentNumber` | `backend/src/services/numbering.ts` | Customer/property/technician/supplier codes |
| `getAuthSettings` / settings accessors | `backend/src/services/settings.ts` | Currency list for reward records |
| `passwordPolicySchema` | `backend/src/services/passwords.ts` | Unchanged |
| `AppError` + centralized error handler | `backend/src/plugins/errors.ts` | All new routes |
| `authenticate` / `requirePermission` | `backend/src/plugins/auth.ts` | All new routes |
| `Page<T>` envelope | `backend/src/types.ts` | All list endpoints (search/filter/pagination/sorting) |
| Upload pipeline | `modules/files/routes.ts` + `StoredFile` | Attachments (see §4) |

## 4. Required schema changes (new models)

All new tables carry `tenantId` (FK → `Tenant`), `createdAt`/`updatedAt`
and `createdBy`/`updatedBy` attribution, per §12 of the PART document.

**Customers & properties**
- `Customer` — types INDIVIDUAL|COMPANY; bilingual names; three phones +
  WhatsApp; normalized phone columns for duplicate detection (phones are
  **not** globally unique); `externalWhatsappId` / `externalFacebookId`
  prepared for future channel matching; status ACTIVE|ARCHIVED
  (archiving, never hard delete).
- `Property` — FK `customerId`; type VILLA|APARTMENT|COMMERCIAL_UNIT|
  OFFICE|OTHER; compound/zone/building/unit; lat/lng; access
  instructions; status ACTIVE|ARCHIVED. No delete endpoint — archiving
  only, so future operational references can never be orphaned.

**Technicians**
- `Technician` — EMPLOYEE|INDEPENDENT_CONTRACTOR; status
  ACTIVE|INACTIVE|SUSPENDED|ON_LEAVE|UNAVAILABLE; weekly working
  schedule stored as validated JSON (`workSchedule`); emergency contact.
- `Skill` — tenant-scoped catalog shared by technicians (specializations)
  **and** services (required skills).
- `ServiceArea` — tenant-scoped catalog of coverage areas.
- `TechnicianSkill` / `TechnicianServiceArea` — PK-pair join rows.
- `TechnicianAgreement` — reference, period, terms, status
  DRAFT|ACTIVE|EXPIRED|TERMINATED.
- `TechnicianLeave` — types REGULAR_DAY_OFF|ANNUAL_LEAVE|EMERGENCY_LEAVE|
  SICK_LEAVE|UNAVAILABLE; statuses PENDING|APPROVED|REJECTED|CANCELLED;
  overlap detection enforced for PENDING/APPROVED leaves.
- `TechnicianReward` — record types PERFORMANCE_BONUS|EMERGENCY_JOB_BONUS|
  CUSTOMER_RATING_BONUS|QUALITY_BONUS|SPECIAL_INCENTIVE|APPROVED_DEDUCTION|
  OTHER_ADJUSTMENT; approval states DRAFT|PENDING_APPROVAL|APPROVED|
  REJECTED|CANCELLED; `Decimal(14,2)` non-negative amount + currency;
  optional `relatedWorkOrderRef` (string; FK arrives with PART 03).
  No automatic payroll/journal effects in PART 02.

**Suppliers**
- `Supplier` — type SPARE_PARTS|EQUIPMENT|SERVICE_PROVIDER|OTHER; tax
  registration number; bilingual names; status ACTIVE|ARCHIVED.
- `SupplierContact` — FK `supplierId`, named contacts with role/phone/email.

**Service catalog**
- `ServiceCategory` — seeded with AC, Plumbing, Electrical, Appliances,
  General Maintenance; administrators can add more.
- `Service` — FK `categoryId`; bilingual names; estimated duration;
  status ACTIVE|INACTIVE; `ServiceSkill` join to the shared `Skill` catalog.

**Inventory master data**
- `ItemCategory`, `UnitOfMeasure`, `Warehouse` (seeded with one ACTIVE
  `MAIN` warehouse; multi-warehouse-ready), `InventoryItem`
  (type SPARE_PART|CONSUMABLE|EQUIPMENT|TOOL|OTHER; FKs to category, UOM
  and optional preferred `Supplier`).
- No stock quantities, movements or valuation in PART 02.

**Attachments (shared)**
- `Attachment` — polymorphic link `entityType`
  (CUSTOMER|PROPERTY|TECHNICIAN) + `entityId` + FK `fileId` →
  `StoredFile`. Chosen over three near-identical tables to avoid
  duplicated structure; the FK to `StoredFile` keeps referential
  integrity for the file itself, and entity existence + tenant + module
  permission are validated in the service layer (documented trade-off).

### Proposed relationships (summary ERD text; full diagram in ERD.md)

```
Tenant 1─* Customer 1─* Property
Tenant 1─* Technician 1─* { TechnicianAgreement, TechnicianLeave,
                            TechnicianReward, TechnicianSkill, TechnicianServiceArea }
Skill        *─* Technician        (via TechnicianSkill)
Skill        *─* Service            (via ServiceSkill)
ServiceArea  *─* Technician        (via TechnicianServiceArea)
Tenant 1─* Supplier 1─* SupplierContact
Supplier 1─* InventoryItem         (preferred supplier, optional)
Tenant 1─* ServiceCategory 1─* Service
Tenant 1─* ItemCategory 1─* InventoryItem *─1 UnitOfMeasure
Tenant 1─* Warehouse
StoredFile 1─* Attachment ─> (Customer | Property | Technician)
```

## 5. Dependencies

- No new npm packages are required (zod, Prisma and Fastify plugins
  already in place cover validation, storage and pagination).
- Dev DB: `npm run db:start` (embedded PostgreSQL on 54329) then
  `npm run db:migrate`.
- Test DB: unchanged lifecycle (`backend/tests/db-manager.mjs`,
  port 54330, isolated credential injection).
- New permissions must be seeded before the frontend can surface the
  modules; SUPER_ADMIN gets all 26 new codes, ADMIN gets the
  operational subset (no rewards.approve).

## 6. Identified issues (beyond A–D)

1. `DATABASE_SCHEMA.md` / `ERD.md` are PART 01-scoped — extended in
   this PART.
2. The audit module already filters by `entityType`/`entityId`, which
   directly provides the required "customer/property activity history".
3. `users.email` uniqueness is per tenant; master-data codes will use
   the same per-tenant pattern (`@@unique([tenantId, code])`).
4. Sorting: PART 01 lists sort by `createdAt desc` implicitly; PART 02
   list endpoints add an explicit, whitelisted `sortBy`/`sortDir`.
5. Test coverage for tenant isolation requires a second tenant with its
   own user — created directly through Prisma inside the test
   (no seed change), because seeds target the single default tenant.

## 7. Implementation sequence

1. Schema + migration (all models above, one migration).
2. Seed extensions (26 permissions, 4 new document sequences, service
   categories, UOMs, skills/service-area catalogs, MAIN warehouse) +
   correction C.
3. Shared backend services: phone normalization, attachment service,
   sorting/pagination helper.
4. Modules in dependency order: customers → properties → technicians
   (profiles/skills/areas/agreements) → availability & leaves →
   rewards → suppliers → service catalog → inventory master.
5. Automated tests per module + PART 01 regression suite.
6. Frontend pages + navigation (existing layout preserved).
7. Documentation, E2E browser verification, completion report, ZIP.

## 8. Non-goals (per PART 02 instructions)

No stock receipts/issues/transfers/adjustments/valuation, no service
pricing or quotations, no supplier bills/payments, no payroll or
statutory leave calculations, no automatic journal posting, no
WhatsApp/Facebook channel integration (fields prepared only).
