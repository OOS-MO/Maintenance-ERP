# CHANGELOG — OOS Maintenance ERP

## 0.3.0 — PART 03: Operations Management (2026-12-17)

### Added
- **Service Requests (§4)**: inbound issues from 7 sources (PHONE/WHATSAPP/
  FACEBOOK/EMAIL/WEBSITE/WALK_IN/OTHER, manual registration only), SR
  numbering, 10-status review workflow enforced by a server-side transition
  map, rejection/cancellation with mandatory reasons, coordinator
  assignment, property-customer validation, attachments and audit history.
  `PENDING_COMMERCIAL_APPROVAL` is a controlled PART 04 handoff.
- **Inspections (§5)**: INSP numbering, multiple records per request with
  complete history, six results that auto-drive the request status while it
  sits on a review desk, supervisor approval, no costs or commitments.
- **Work Orders (§6)**: WO numbering, conversion from APPROVED requests
  (atomic status flip) or documented standalone creation, duplicate-
  conversion guard with `additionalReason`, 16-status controlled machine
  with per-transition permissions, approval reference recording, closure
  only after completion + VERIFIED, cancellation with reason.
- **Technician Assignment (§7)**: reuses PART 02 technicians, 6-point
  eligibility validation (status/skills/schedule/leave/overlaps/type),
  override only with `assignments.override` + reason, reassignment with
  mandatory reason and full row history, concurrency-safe via a PostgreSQL
  advisory lock.
- **Scheduling & Dispatch (§8)**: day/week calendar, technician calendars,
  unassigned + overdue queues, slots validated against availability in the
  configurable company timezone (`localization.timezone`, default
  Africa/Cairo), overlap prevention with authorized override, append-only
  rescheduling with reasons.
- **Execution Tracking (§9)**: coordinator updates on behalf of the
  technician, execution record per WO, append-only events driving the status
  machine, immutable history (corrections = new CORRECTION events),
  before/during/after photo categories.
- **Completion & Verification (§10)**: configurable per-category checklists
  (seeded defaults, managed API), structured completion report (parts as
  free text only), supervisor verify / reject (mandatory reason returns the
  WO to IN_PROGRESS), CLOSE guarded.
- **Operational Dashboard (§12)**: 14 live KPIs, upcoming schedule, urgent
  requests, overdue jobs, technician workload, recent operational activity —
  real database data only.
- **34 new permissions** across service requests, inspections, work orders,
  assignments, scheduling, execution, verification and the operations
  dashboard; overrides and checklist-template management reserved to
  SUPER_ADMIN.
- `INSPECTION` document sequence, `localization` settings module, operational
  attachment entity types + `category` column.

### Tests
- 7 new suites (67 tests) covering every §18 requirement including
  concurrency conflicts, event immutability and cross-tenant isolation.
  Full suite: **170/170 passing**, 3 consecutive green runs.

### Docs
- PART03_IMPLEMENTATION_REPORT, OPERATIONS_WORKFLOW, SERVICE_REQUEST_RULES,
  WORK_ORDER_RULES, TECHNICIAN_ASSIGNMENT_RULES, SCHEDULING_RULES,
  EXECUTION_AND_VERIFICATION_RULES, DATABASE_CHANGES; API_DOCUMENTATION,
  TEST_REPORT and CHANGELOG updated.

## 0.2.0 — PART 02: Master Data Management (2026-12-17)

### Added
- **Customer management** (§3): INDIVIDUAL/COMPANY types, bilingual names,
  three phones + WhatsApp, automatic CUS numbering, phone normalization,
  duplicate *warnings* (phones are never unique), search/filter/pagination/
  sorting, archiving (no hard delete), attachments, activity history,
  external WhatsApp/Facebook identity fields prepared for future channel
  matching.
- **Property management** (§4): linked to customers (FK), villa/apartment/
  commercial/office/other types, compound/zone/building/unit, coordinates,
  access instructions, automatic PRP numbering, search by property number
  or customer, compound/zone filters, attachments, archiving only
  (operational records can never be orphaned).
- **Technician management** (§5): EMPLOYEE + INDEPENDENT_CONTRACTOR profiles,
  shared skill & service-area catalogs, specialization + secondary skills,
  agreements (draft-editable, non-draft protected), documents/attachments,
  automatic TEC numbering, guarded status transitions
  (ACTIVE/INACTIVE/SUSPENDED/ON_LEAVE/UNAVAILABLE behind
  `technicians.archive`).
- **Availability & leave** (§6): validated weekly working schedules
  (7 ISO weekdays), date-range leave records (5 types), PENDING/APPROVED
  conflict detection, approve/reject/cancel workflow, per-technician
  availability ranges and a cross-technician month calendar endpoint for
  the future Scheduling PART. Approved UNAVAILABLE leaves covering today
  set the technician status (restored on cancel/reject).
- **Incentives & deductions** (§7): 7 record types, non-negative Decimal(14,2)
  amounts, currency validated against settings, type-determined direction
  (explicit direction for OTHER_ADJUSTMENT), DRAFT → PENDING_APPROVAL →
  APPROVED/REJECTED workflow with a dedicated approve permission, approved
  records immutable (correction = new record), optional work-order
  reference prepared for PART 03. No payroll/journal effects.
- **Supplier management** (§8): 4 supplier types, tax registration, payment
  terms, contacts sub-CRUD, automatic SUP numbering, search/filters,
  archiving. No supplier bills/payments.
- **Service catalog** (§9): 5 seeded categories (AC, Plumbing, Electrical,
  Appliances, General Maintenance) + admin-created ones, services with
  bilingual names, estimated duration, required skills (shared skill
  catalog), enable/disable.
- **Inventory master data** (§10): item categories, units of measurement,
  warehouses (seeded MAIN), items with type/category/UOM/min-stock/reorder/
  preferred-supplier links. No stock quantities or movements.
- **26 new RBAC permission codes** enforced server-side; audit coverage for
  every sensitive mutation (creates, updates, archives, approvals, contact
  and attachment changes).
- **Polymorphic attachments** (customer/property/technician) reusing the
  secure upload pipeline; entity history surfaced through the audit viewer
  (now filterable by `entityId`).
- Frontend: 16 responsive master-data pages + grouped navigation
  (Master Data / System), bilingual name display, duplicate-warning flow in
  the customer form, permission-gated actions, loading/empty/error states.
- Automated tests: 55 new PART 02 tests (8 files) — 103/103 total passing,
  deterministic across 3 consecutive full runs, dedicated isolated test DB.

### Changed (security corrections, PART 02 review issues A–D)
- **Seed admin credential** (issue C): no insecure default password remains
  in code; `SEED_ADMIN_PASSWORD` is required (the seed aborts otherwise)
  except in the explicitly isolated test environment. Existing accounts and
  sessions untouched (issue D).
- **Login tenant resolution**: `tenantSlug` (optional) disambiguates emails
  that exist in more than one tenant; single-tenant behavior unchanged.
- **Document numbering terminology** (issue B): docs no longer claim
  "gap-free" allocation — properties are: no duplicates under any
  concurrency, strict monotonic increase; gaps possible on rolled-back
  transactions.
- **Documented table count corrected** (issue A): PART 01 shipped **11**
  Prisma models, not 13 (miscounted join tables); CHANGELOG and phase
  reports corrected.
- Frontend API client: single-flight refresh — concurrent 401 retries
  share one rotation request (prevents a logout race when PART 02 pages
  fire parallel queries at token expiry).

## 0.1.0 — PART 01: Foundation (2026-12-17)

### Added
- Monorepo structure: `frontend/`, `backend/`, `database/{schema,migrations,seeds}`,
  `docs/`, `scripts/`, `deployment/`, `.env.example`, `.gitignore`, `README`.
- PostgreSQL schema (11 business tables — model count corrected in v0.2.0,
  see PART 02 review issue A) with tenant-ready design, FKs, unique
  constraints, indexes, soft deletion, attribution columns; initial migration
  `20261217085217_init`; idempotent seed (tenant, 13 permissions, SUPER_ADMIN +
  ADMIN system roles, initial administrator, default settings, 7 document
  sequences).
- Authentication: JWT access tokens (settings-driven TTL), rotating hashed
  refresh sessions in httpOnly cookies, per-IP login rate limiting,
  per-account lockout, forced first-login password change, session revocation
  on password change/reset, bcrypt hashing, settings-driven password policy.
- RBAC: server-side permission enforcement on every route, permission cache
  with mutation-time invalidation, system-role and last-super-admin guards.
- Users module: paginated search, create (one-time temp password), update,
  soft delete with session revocation, admin password reset, self/last-admin
  guards.
- Roles module: permission catalog listing, CRUD, protected system roles,
  role-in-use protection.
- Settings module: company (bilingual) with logo upload, branding, currency,
  tax, payment methods, security (auth) — all persisted, strictly validated,
  audited; public branding endpoint for the login screen.
- Document numbering: atomic allocation (UPDATE…RETURNING) — unique under
  any concurrency, monotonic; gaps possible on rolled-back transactions
  (terminology corrected in v0.2.0) — configurable prefix/padding/reset
  policy (never/yearly/monthly).
- Audit trail: immutable logs with actor, before/after, IP, user agent for
  auth events, users/roles/settings/numbering mutations and uploads;
  filterable viewer API.
- Secure file uploads: MIME whitelist, size limit, generated storage keys,
  metadata in `stored_files`; public serving under `/uploads`.
- Dashboard: live KPIs (users, roles, sessions, login stats, recent activity).
- Frontend (React 19 + Tailwind v4, ERP-standard light theme): login,
  forced change-password, dashboard, users, roles, settings (4 tabs), audit
  log pages; SPA served same-origin in production.
- Automated test suite: 48 tests across 9 files (auth, lockout, refresh
  rotation, RBAC, users, roles, settings, numbering concurrency, audit,
  uploads) with a self-contained dedicated test database lifecycle.
- Documentation set: README, ARCHITECTURE, DATABASE_SCHEMA, ERD,
  API_DOCUMENTATION, ACCOUNTING_RULES (reserved for PART 04), BUSINESS_RULES,
  SECURITY, INSTALLATION, USER_GUIDE, DEPLOYMENT_GUIDE, CHANGELOG, TEST_REPORT,
  PHASE_COMPLETION_REPORTS.

### Development environment notes
- Sandbox runs a real PostgreSQL in user space (`scripts/dev-db.mjs`) due to
  no root access — documented workaround, production unchanged.
- npm `workspaces` deliberately not used (vitest 3.2 discovery bug, see
  ARCHITECTURE.md §3.2).
