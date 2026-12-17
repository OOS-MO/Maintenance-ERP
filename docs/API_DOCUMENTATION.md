# API DOCUMENTATION — OOS Maintenance ERP

_Part 01 (Foundation). Base path: `/api`. All request/response bodies are JSON.
Authentication: `Authorization: Bearer <accessToken>` (JWT)._

## Response conventions

- Success: the resource / page object directly.
- Error: `{ "error": { "code": "MACHINE_CODE", "message": "human text", "details?": [...] } }`
- Pagination responses: `{ items, total, page, limit }`.
- Validation failures: HTTP 400 `VALIDATION_ERROR` with per-field `details`.
- Duplicate records: HTTP 409 `DUPLICATE`. Not found: 404 `NOT_FOUND`.
- Missing permission: 403 `FORBIDDEN`. Auth problems: 401 `UNAUTHORIZED` / 423 `ACCOUNT_LOCKED`.

## Public (no authentication)

| Method | Path | Notes |
|---|---|---|
| GET | `/api/health` | `{ status, service, time }` |
| GET | `/api/public/branding` | Login-screen branding only: company name (EN/AR), logo URL, primary color. No sensitive values. |

## Auth — `/api/auth`

| Method | Path | Permission | Notes |
|---|---|---|---|
| POST | `/login` | — | `{ email, password }` → `{ accessToken, user }` + httpOnly refresh cookie. Rate-limited 10/min/IP; lockout after N failures (Settings → Security). Sets `mustChangePassword` flag on the user. |
| POST | `/refresh` | — | Rotates the refresh cookie (old token revoked), returns a new `accessToken`. |
| POST | `/logout` | — | Revokes the session, clears the cookie. |
| GET | `/me` | authenticated | Profile + role codes + permission codes + `mustChangePassword`. |
| POST | `/change-password` | authenticated | `{ currentPassword, newPassword }`. Enforces the password policy; revokes all *other* sessions. |

## Users — `/api/users` (permissions noted per endpoint)

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/` | `users.read` | `?q=&active=&page=&limit=` → paginated users with roles. |
| GET | `/:id` | `users.read` | Single user (never exposes passwordHash). |
| POST | `/` | `users.create` | `{ fullName, email, phone?, roleCodes[], password?, isActive? }`. If no password given, a one-time `tempPassword` is returned and the user must change it at first login. |
| PATCH | `/:id` | `users.update` | Partial `{ fullName?, phone?, roleCodes?, isActive? }`. Guards: no self-deactivation; last-active-SUPER_ADMIN protection. |
| DELETE | `/:id` | `users.delete` | Soft delete + session revocation. Guards as above (no self-delete). |
| POST | `/:id/reset-password` | `users.update` | Admin reset → new one-time `tempPassword`, all sessions revoked, `mustChangePassword=true`. |

## Roles — `/api/roles`

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/permissions` | `roles.read` | The global permission catalog. |
| GET | `/` | `roles.read` | Roles with permission codes and user counts. |
| POST | `/` | `roles.create` | `{ code (UPPERCASE), name, description?, permissionCodes[] }`. |
| PATCH | `/:id` | `roles.update` | `{ name?, description?, permissionCodes? }`. SUPER_ADMIN is protected. |
| DELETE | `/:id` | `roles.delete` | Only non-system roles with zero assigned users. |

## Settings — `/api/settings`

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/` | `settings.read` | All settings grouped by module. |
| GET | `/:module` | `settings.read` | One module: `company` \| `branding` \| `currency` \| `tax` \| `payments` \| `auth`. |
| PUT | `/:module` | `settings.manage` | Strict zod validation per module; audited with before/after. |

## Document numbering — `/api/numbering`

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/sequences` | `settings.read` | Configured sequences + next number. |
| PUT | `/sequences/:docType` | `settings.manage` | `{ prefix, padding (3-10), resetPolicy }` — create or update. Allocation itself is an internal service used by business documents. |

## Audit — `/api/audit`

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/` | `audit.read` | Filters: `q`, `module`, `action`, `userId`, `entityType`, `from`, `to`, `page`, `limit`. Returns entries with before/after JSON and actor. Rows are immutable. |

## Files — `/api/files`

| Method | Path | Permission | Notes |
|---|---|---|---|
| POST | `/upload` | `files.upload` | multipart, single `file` field. Allowed: png, jpeg, svg, webp, pdf · ≤ 2 MB (configurable). Returns `{ id, url, originalName, sizeBytes }`; files served from `/uploads/<generated-key>` with no user-controlled names. |

## Dashboard — `/api/dashboard`

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/summary` | `dashboard.view` | Live KPIs: users total/active, roles, my active sessions, failed logins 24 h, logins 7 d, 10 most recent audit entries. All real queries, no mock data. |

---

# PART 02 — Master Data API

Common list parameters (all paginated endpoints): `q` (search),
`page`, `limit` (≤ 100), `sortBy` (whitelisted per endpoint),
`sortDir` (`asc|desc`). All endpoints are tenant-scoped by the
authenticated user; cross-tenant ids return 404. All mutations are
audited. Optional text fields accept `null`.

## Customers — `/api/customers`

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/` | `customers.read` | Filters: `q`, `customerType`, `status`. Items include computed `displayName` and `propertyCount`. |
| GET | `/duplicates?phone=&email=` | `customers.read` | **Warning only** — normalized-phone/email matches; phones are never unique. |
| GET | `/:id` | `customers.read` | Includes the customer's properties. |
| POST | `/` | `customers.create` | `{customerType, firstName?, lastName?, companyName?, nameAr?, nameEn?, primaryPhone, secondaryPhone?, whatsapp?, email?, address?, source?, notes?}`. INDIVIDUAL requires first+last; COMPANY requires company or English name. Code auto-allocated (`CUS-#####`). |
| PATCH | `/:id` | `customers.update` | Partial; archived customers are refused (409). |
| POST | `/:id/archive` · `/:id/restore` | `customers.archive` | Archive / restore; no hard delete exists. |

## Properties — `/api/properties`

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/` | `properties.read` | Filters: `q`, `customerId`, `compound`, `zone`, `propertyType`, `status`. |
| GET | `/:id` | `properties.read` | Includes owning customer. |
| POST | `/` | `properties.create` | `{name, customerId, propertyType, compound?, zone?, building?, unitNumber?, address?, latitude?, longitude?, accessInstructions?, notes?}`. Invalid/foreign customer → 400. Code auto-allocated (`PRP-#####`). |
| PATCH | `/:id` | `properties.update` | Partial; archived properties refused (409). |
| POST | `/:id/archive` · `/:id/restore` | `properties.archive` | Archive only — properties are never deleted. |

## Technicians — `/api/technicians`

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/` | `technicians.read` | Filters: `q`, `technicianType`, `status`, `specializationId`. Items include specialization, skills, service areas and counts. |
| GET | `/:id` | `technicians.read` | Full profile. |
| POST | `/` | `technicians.create` | `{fullName, nameAr?, nameEn?, mobile, whatsapp?, email?, technicianType, specializationId?, joiningDate?, emergencyContactName?, emergencyContactPhone?, workSchedule?, notes?, skillIds?, serviceAreaIds?}`. Code auto-allocated (`TEC-#####`). |
| PATCH | `/:id` | `technicians.update` | Profile fields only (status is rejected). |
| PATCH | `/:id/status` | `technicians.archive` | `{status}` — the 5 statuses; separate guard by design. |
| PUT | `/:id/schedule` | `technicians.availability.manage` | `{schedule: [{day:1..7, active, start:"HH:mm", end:"HH:mm"}] | null}`. |
| PUT | `/:id/skills` | `technicians.update` | `{skillIds: []}` — replaces the secondary-skill set. |
| PUT | `/:id/service-areas` | `technicians.update` | `{serviceAreaIds: []}` — replaces the coverage set. |
| GET/POST | `/:id/agreements` | `technicians.read` / `technicians.update` | `{title, reference?, startDate?, endDate?, status?, terms?, notes?}`. |
| PATCH/DELETE | `/agreements/:id` | `technicians.update` | Delete allowed only while DRAFT (409 otherwise). |

## Leaves & availability — `/api/technicians` (same prefix)

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/leaves` | `technicians.read` | Filters: `technicianId`, `status`, `leaveType`, `from`, `to` (window intersection). |
| POST | `/:id/leaves` | `technicians.leave.manage` | `{startDate, endDate, leaveType, reason?, status?: PENDING\|APPROVED}`. Inclusive ranges; overlapping open records → 409 `LEAVE_CONFLICT`. |
| PATCH | `/leaves/:leaveId` | `technicians.leave.manage` | PENDING records only (409 otherwise). |
| POST | `/leaves/:leaveId/approve` · `/reject` · `/cancel` | `technicians.leave.manage` | Transition guards; approval covering today sets ON_LEAVE/UNAVAILABLE, cancel/reject restores ACTIVE. |
| GET | `/:id/availability?from&to` | `technicians.read` | Per-day availability (≤ 92 days): status → leaves → schedule. |
| GET | `/availability?month=YYYY-MM` | `technicians.read` | Month grid for every non-inactive technician (calendar page). |

## Rewards — `/api/rewards`

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/` | `technicians.rewards.read` | Filters: `technicianId`, `recordType`, `approvalStatus`, `currency`. Items include `effectiveDirection` and decimal-free `amount`. |
| GET | `/:id` | `technicians.rewards.read` | One record. |
| POST | `/` | `technicians.rewards.create` | `{technicianId, recordType, amount ≥ 0, currency?, direction?, reason?, relatedWorkOrderRef?, notes?, submit?}`. OTHER_ADJUSTMENT requires `direction`. Currency must be enabled in settings. |
| PATCH | `/:id` | `technicians.rewards.create` | DRAFT only — anything else → 409 `REWARD_IMMUTABLE` (corrections are new records). |
| POST | `/:id/submit` · `/:id/cancel` | `technicians.rewards.create` | DRAFT → PENDING_APPROVAL; DRAFT/PENDING_APPROVAL → CANCELLED. |
| POST | `/:id/approve` · `/:id/reject` | `technicians.rewards.approve` | PENDING_APPROVAL → APPROVED/REJECTED (approval metadata recorded). |

## Suppliers — `/api/suppliers`

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/` | `suppliers.read` | Filters: `q`, `supplierType`, `status`; items include contacts and item count. |
| GET | `/:id` | `suppliers.read` | Detail with contacts. |
| POST | `/` | `suppliers.create` | `{name, nameAr?, nameEn?, contactPerson?, phone?, whatsapp?, email?, address?, taxRegistrationNumber?, supplierType, paymentTerms?, notes?}`. Code auto-allocated (`SUP-#####`). |
| PATCH | `/:id` | `suppliers.update` | Partial; archived suppliers refused (409). |
| POST | `/:id/archive` · `/:id/restore` | `suppliers.archive` | Archive / restore. |
| POST | `/:id/contacts` | `suppliers.update` | `{name, position?, phone?, email?, notes?}`. |
| PATCH/DELETE | `/contacts/:id` | `suppliers.update` | Contact update / removal (audited). |

## Catalogs — `/api/catalogs` (skills & service areas)

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/skills` · `/service-areas` | `technicians.read` **or** `services.read` | Shared catalogs (specializations are skills). |
| POST | `/skills` · `/service-areas` | `technicians.update` | `{code (A-Z0-9_), nameEn, nameAr?, description?}`. |
| PATCH/DELETE | `/skills/:id` · `/service-areas/:id` | `technicians.update` | Delete refused while referenced (409 `SKILL_IN_USE` / `SERVICE_AREA_IN_USE`). |

## Service catalog — `/api/services`

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/categories` | `services.read` | With `serviceCount`. |
| POST | `/categories` | `services.manage` | `{code, nameEn, nameAr?, description?, sortOrder?, status?}`. |
| PATCH/DELETE | `/categories/:id` | `services.manage` | Delete refused while services exist (409 `CATEGORY_IN_USE`). |
| GET | `/` | `services.read` | Filters: `q`, `categoryId`, `status`, `skillId`; items include category and required skills. |
| GET | `/:id` | `services.read` | One service. |
| POST | `/` | `services.manage` | `{code, categoryId, nameEn, nameAr?, description?, estimatedDurationMinutes?, skillIds?, status?}`. |
| PATCH | `/:id` | `services.manage` | Partial (incl. `skillIds` replacement). |
| POST | `/:id/status` | `services.manage` | `{status: ACTIVE\|INACTIVE}` — enable/disable. |

## Inventory master data — `/api/inventory`

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET/POST | `/categories` | `inventory.master.read` / `.manage` | Item categories. |
| PATCH/DELETE | `/categories/:id` | `inventory.master.manage` | Delete refused while items exist (409). |
| GET/POST | `/uoms` | `inventory.master.read` / `.manage` | Units of measurement. |
| PATCH/DELETE | `/uoms/:id` | `inventory.master.manage` | Delete refused while items exist (409). |
| GET/POST | `/warehouses` | `inventory.master.read` / `.manage` | `{code, nameEn, nameAr?, address?, isMain?, isActive?, notes?}`. |
| PATCH | `/warehouses/:id` | `inventory.master.manage` | MAIN warehouse cannot be demoted/deactivated (409). **No delete.** |
| GET | `/` | `inventory.master.read` | Items; filters: `q`, `categoryId`, `itemType`, `status`, `preferredSupplierId`. |
| GET | `/:id` | `inventory.master.read` | One item with category/UOM/supplier. |
| POST | `/` | `inventory.master.manage` | `{code, nameEn, nameAr?, categoryId, uomId, itemType, description?, minStockLevel?, reorderLevel?, preferredSupplierId?, status?}` — all references tenant-validated. |
| PATCH | `/:id` | `inventory.master.manage` | Partial; items are never deleted (set INACTIVE). |

## Attachments — `/api/attachments`

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/:entityType/:entityId` | Owning module read (e.g. `customers.read`) | `entityType` ∈ CUSTOMER \| PROPERTY \| TECHNICIAN. |
| POST | `/:entityType/:entityId` | Owning module update **and** `files.upload` | multipart `file` (same whitelist/size rules). Duplicate file refused (409). |
| PATCH | `/:id` | Owning module update + `files.upload` | `{notes?}`. |
| DELETE | `/:id` | Owning module update + `files.upload` | Detach (the stored file itself remains). |

## Login change (PART 02)

`POST /api/auth/login` accepts an optional `tenantSlug`; when the same
email exists in several tenants the request must disambiguate
(400 `AMBIGUOUS_EMAIL` otherwise). Single-tenant behavior is unchanged.

# PART 03 — OPERATIONS MANAGEMENT

## Service requests — `/api/service-requests`

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/` | `service_requests.view` | q, status, priority, source, customerId, propertyId, categoryId, coordinatorId + list params |
| GET | `/:id` | `service_requests.view` | includes inspections + linked work orders |
| GET | `/:id/activity` | `service_requests.view` | audit history for the request |
| POST | `/` | `service_requests.create` | `{customerId, propertyId, source, categoryId, priority?, …}` — property must belong to the customer; number auto-allocated |
| PATCH | `/:id` | `service_requests.update` | editable fields only (terminal states: 409) |
| POST | `/:id/transition` | `service_requests.review` (+ per-transition permission, e.g. `service_requests.reject`) | `{status, reason?}` — rule-map validated; reason required for REJECTED/CANCELLED; CONVERTED_TO_WORK_ORDER refused here |
| POST | `/:id/assign` | `service_requests.assign` | `{coordinatorId}` |

## Inspections — `/api/inspections`

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/` | `inspections.view` | q, serviceRequestId, inspectorId, result, inspectionType |
| GET | `/:id` | `inspections.view` | with request, inspector, skills |
| POST | `/` | `inspections.create` | INSP number auto-allocated; result auto-drives the request status (review desk states only); NOT_SERVICEABLE never auto-rejects |
| PATCH | `/:id` | `inspections.update` | result edits re-drive the request; skills replaced atomically |
| POST | `/:id/approve` | `inspections.approve` | supervisor sign-off, requires a recorded result |

## Work orders — `/api/work-orders`

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/` | `work_orders.view` | q, status, priority, workOrderType, customerId, propertyId, technicianId, coordinatorId, serviceRequestId, unassigned=true, overdue=true |
| GET | `/:id` | `work_orders.view` | full cockpit payload (assignments, slots, execution, events, completion, verifications, skills) |
| GET | `/:id/activity` | `work_orders.view` | audit history |
| POST | `/` | `work_orders.create` (+ `service_requests.convert` when converting) | conversion from APPROVED_FOR_EXECUTION requests (atomic status flip) or standalone with mandatory `standaloneReason`; `additionalReason` required for additional linked WOs |
| PATCH | `/:id` | `work_orders.update` | editable fields in non-terminal states; skills replaced atomically |
| POST | `/:id/transition` | per-map (update/approve/cancel/close) | `{status, reason?, approvalReference?}` — controlled machine; CLOSED requires completion + VERIFIED |

## Assignments — `/api/work-orders` (same prefix)

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/:id/assignments` | `assignments.view` | full history |
| POST | `/:id/assignments` | `assignments.create` | 6-point eligibility validation; conflicts 409 unless `assignments.override` + reason; reassignment requires `reassignmentReason`; advisory-lock concurrency safety |
| POST | `/:id/assignments/:assignmentId/accept` | `assignments.update` | records acceptance + TECHNICIAN_ACCEPTED event + status move |

## Execution, completion, verification — `/api/work-orders`

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/:id/execution` | `execution.view` | execution record |
| PATCH | `/:id/execution` | `execution.update` | upsert; actual times sync the WO |
| GET | `/:id/events` | `execution.view` | append-only timeline |
| POST | `/:id/events` | `execution.update` | `{eventType, notes?, occurredAt?, onHoldReason?, correctsEventId?, correctionReason?}` — status machine + timestamp side effects; events are immutable |
| POST | `/:id/completion` | `execution.complete` | category checklist must be complete (400 CHECKLIST_INCOMPLETE); sets COMPLETED |
| POST | `/:id/verify` | `verification.approve` | VERIFIED decision |
| POST | `/:id/reject-completion` | `verification.reject` | `{reason}` mandatory; WO back to IN_PROGRESS, completion REJECTED |

## Scheduling — `/api/scheduling`

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/calendar` | `scheduling.view` | `from,to,technicianId` — active slots with WO context |
| GET | `/unassigned` | `scheduling.view` | WOs without a technician |
| GET | `/overdue` | `scheduling.view` | past planned completion, still open |
| POST | `/work-orders/:woId/slots` | `scheduling.create` | availability + overlap validation in the company timezone; conflicts 409 unless `scheduling.override` + reason |
| GET | `/work-orders/:woId/slots` | `scheduling.view` | full slot history |
| POST | `/slots/:slotId/reschedule` | `scheduling.update` | mandatory `reason`; supersedes + appends |

## Completion checklists — `/api/completion-checklists`

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/` | `work_orders.view` | optional `categoryId` filter |
| POST | `/` | `work_orders.checklist.manage` | `{categoryId, label, sortOrder}` |
| PATCH | `/:id` | `work_orders.checklist.manage` | label / category / order |
| POST | `/:id/toggle` | `work_orders.checklist.manage` | activate / deactivate |
| DELETE | `/:id` | `work_orders.checklist.manage` | template only (never history) |

## Operations dashboard — `/api/dashboard`

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/operations` | `operations_dashboard.view` | 14 live KPIs + upcoming schedule, urgent requests, overdue jobs, technician workload, recent activity; `timezone` included |

## Attachments (PART 03 extension)

`/api/attachments/:entityType/:entityId` now accepts
`SERVICE_REQUEST | INSPECTION | WORK_ORDER | EXECUTION | COMPLETION` and an
optional `?category=BEFORE|DURING|AFTER|PHOTO|DOCUMENT|REPORT|GENERAL`.
Read/write permissions follow the owning module (e.g. EXECUTION write needs
`execution.update`); entity existence + tenant ownership validated.

## Pricing — `/api/pricing` (PART 04)

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/prices` | `pricing.view` | paged price history; filter `serviceId`, `status` |
| POST | `/prices` | `pricing.manage` | publish a price cycle (FIXED/RANGE/ON_INSPECTION/NOT_PRICED; closes the current row in the same transaction); overlapping edits 409 |
| POST | `/prices/:id/close` | `pricing.manage` | retire a cycle without successor; double close 409 |
| GET | `/prices/resolve` | `pricing.view` | effective price + snapshot for a service (`404 PRICE_NOT_FOUND`) |
| GET | `/price-list` | `pricing.view` | current effective price per service |
| GET | `/price-list/print` | `quotations.export` | bilingual printable price list (no internal data) |
| GET | `/rules` | `pricing.view` | paged pricing rules |
| POST | `/rules` | `pricing.rules.manage` | create a rule (unique `code`) |
| PATCH | `/rules/:id` | `pricing.rules.manage` | update a rule |
| POST | `/rules/:id/status` | `pricing.rules.manage` | activate / deactivate |
| POST | `/rules/evaluate` | `pricing.view` | stateless rule preview for a context (priority, `at`, timezone, category, customer) |
| GET | `/surcharges/defaults` | `pricing.view` | effective settings defaults (zeroed when disabled) |

All money values are strings (`Decimal(14,2)`); amount formats are validated.

## Inspection fees — `/api/inspection-fees` (PART 04)

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/` | `inspection_fees.view` | paged; filters `status`, `serviceRequestId`, `customerId` |
| GET | `/:id` | `inspection_fees.view` | single fee |
| POST | `/` | `inspection_fees.record_collection` | record a collected fee (`collectedBy` COMPANY or TECHNICIAN, clearing payload for technicians); 409 if an active fee already exists for the request; 409 if nothing configured |
| POST | `/:id/collect` | `inspection_fees.record_collection` | PENDING → COLLECTED |
| POST | `/:id/waive` | `inspection_fees.waive` | mandatory `reason`; PENDING/COLLECTED → WAIVED |
| POST | `/:id/cancel` | `inspection_fees.waive` | mandatory `reason`; → CANCELLED |

Deduction is performed through the quotation API (line `type=INSPECTION_FEE`
with `inspectionFeeId`); it is transactional, advisory-locked and one-time
(`409 FEE_ALREADY_DEDUCTED`).

## Quotations — `/api/quotations` (PART 04)

| Method | Path | Permission | Notes |
|---|---|---|---|
| POST | `/` | `quotations.create` | DRAFT from customer/property/category (+ optional request, service, priority, scheduledFor, lines); client totals ignored; RANGE lines need the technician final price in bounds or `quotations.price.override` + reason |
| GET | `/` | `quotations.view` | paged; filters `status`, `customerId`, `serviceRequestId`, `workOrderId`, month |
| GET | `/:id` | `quotations.view` | full document: header, lines with snapshots, events; lazy expiry applied on read |
| PATCH | `/:id` | `quotations.update` | DRAFT / PENDING_INTERNAL_APPROVAL only (immutable after SENT) |
| POST | `/:id/submit-internal` | `quotations.submit_internal` | DRAFT → PENDING_INTERNAL_APPROVAL (or READY_TO_SEND when under `autoSendMaxAmount`); auto-hands off a linked request on the operational desk |
| POST | `/:id/approve-internal` | `quotations.approve_internal` | → READY_TO_SEND; 403 SOD_VIOLATION when `segregationOfDuties` and the approver is the creator |
| POST | `/:id/send` | `quotations.send` | → SENT (requires approved state, not expired) |
| POST | `/:id/decision` | `quotations.customer_decision.record` | human-recorded APPROVED/REJECTED (channel, contact, reason, evidence file); flips the linked request PENDING_COMMERCIAL_APPROVAL → APPROVED_FOR_EXECUTION / UNDER_REVIEW |
| POST | `/:id/revise` | `quotations.revise` | revision n+1 as DRAFT, rev n → SUPERSEDED, one transaction, advisory lock |
| POST | `/:id/cancel` | `quotations.cancel` | mandatory `reason` |
| POST | `/:id/convert` | `quotations.convert` | CUSTOMER_APPROVED + (linked request APPROVED_FOR_EXECUTION) → creates/links a WO with `approvalReference`, `quotationId`, `approvedBy`; flips the request to CONVERTED_TO_WORK_ORDER; concurrent double conversion leaves exactly one WO |
| GET | `/:id/print` | `quotations.export` | customer-safe print payload (internal costs/notes stripped) |

## Commercial dashboard — `/api/commercial/dashboard` (PART 04)

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/` | `commercial_dashboard.view` | status counts, monthly quoted vs converted, pending decisions, overdue quotations, executed-without-approval WOs, inspection-fee stats |
| GET | `/variance/:workOrderId` | `commercial_dashboard.view` | quoted vs realized cost/margin per completed WO |
| POST | `/unapproved-executed` | `commercial_dashboard.view` | register/list retroactive commercial closure for emergency executions |

---

# PART 05 — ACCOUNTING

All accounting endpoints live under `/api/accounting` (JSON, authenticated;
money travels as **strings** — `Decimal(14,2)` amounts, `Decimal(18,8)`
rates — and is parsed to `Prisma.Decimal` server-side, never float).
Base currency EGP. Every route validates its query/body with Zod.

## Chart of accounts — `/api/accounting/accounts`

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/api/accounting/accounts` | `accounting.coa.view` | Chart of accounts (hierarchy, flags, balances) |
| POST | `/api/accounting/accounts` | `accounting.coa.manage` | Create a leaf account `{ code, type, nameEn, nameAr?, parentId?, … }`; duplicate code → 409 `ACCOUNT_CODE_EXISTS`; type must match the parent (`PARENT_TYPE_MISMATCH`) |
| PATCH | `/api/accounting/accounts/:id` | `accounting.coa.manage` | Rename / deactivate. `code`/`type`/`parent` immutable once the account has journal history (DB trigger) |

## Journal entries — `/api/accounting/journal-entries`

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/` | `accounting.journal.view` | Filters: `status` (DRAFT\|POSTED\|REVERSED), `sourceType`, `currency`, `from`/`to` (entry dates), `minAmount`, `accountId` + pagination/sorting. Items summarize number, date, status, source, totals (strings), reversal link, line count, account codes |
| GET | `/:id` | `accounting.journal.view` | Full entry with lines (account, debit/credit + base amounts as strings), period, reversal chain |
| POST | `/` | `accounting.journal.create` | `{ description, entryDate?, currency (default EGP), exchangeRate?, lines: [{ accountCode, debit\|credit (decimal strings), description?, costCenterId?, …dims }], sourceNote?, post: true\|false }` — `post:false` (default) saves a DRAFT; `post:true` posts immediately. Control accounts rejected (`CONTROL_ACCOUNT_FORBIDDEN`); unbalanced/non-side lines → 400 `ACCOUNTING_RULE_VIOLATION` |
| POST | `/:id/post` | `accounting.journal.post` | DRAFT → POSTED; `{ overrideReason? }` for SOFT_CLOSED periods |
| DELETE | `/:id` | `accounting.journal.create` | DRAFT only (409 `NOT_DRAFT`) |
| POST | `/:id/reverse` | `accounting.journal.reverse` | `{ reason (mandatory), entryDate?, overrideReason?, partial? : [{ lineNo, amount }] }` — full or partial mirrored reversal; second reversal → 409 `ALREADY_REVERSED`; reason required (`REVERSAL_REASON_REQUIRED`) |

## Opening balances — `/api/accounting/opening-balances`

| Method | Path | Permission | Notes |
|---|---|---|---|
| POST | `/` | `accounting.opening_balance.post` | `{ entryDate, currency?, exchangeRate?, lines }` — the Q7 opening-balance journal; the sole exception allowed to post into a LOCKED period |

## Fiscal years & periods — `/api/accounting`

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/fiscal-years` | `accounting.period.view` | Years with their periods and status counters |
| POST | `/fiscal-years` | `accounting.period.manage` | `{ label, startDate, endDate }` — monthly periods generated; overlaps rejected by trigger |
| POST | `/periods/:id/soft-close` | `accounting.period.manage` | OPEN → SOFT_CLOSED |
| POST | `/periods/:id/lock` | `accounting.period.lock` | → LOCKED (mandatory reason) |
| POST | `/periods/:id/unlock` | `accounting.period.override` | Reopen (audited; `reopenCount` incremented) |
| GET | `/periods/:id/closing-preview` | `accounting.period.view` | P&L balances that the closing entry would zero into Retained Earnings |
| POST | `/periods/:id/close` | `accounting.period.lock` | Year-end close: posts the explicitly previewed closing entry and marks the period CLOSED |

## Ledgers & reconciliation — `/api/accounting`

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/ledger?accountId&from&to` | `accounting.ledger.view` | General ledger movement per account (posted entries only) |
| GET | `/aging/customers\|suppliers\|technicians?asOf` | `accounting.ledger.view` | Open-item aging buckets per party |
| GET | `/reconciliation` | `accounting.ledger.view` | Control-account ↔ subledger equality + the technician clearing invariant (collected fees − remittances) |

## Cash & clearing — `/api/accounting`

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/cash-accounts` | `accounting.cash.view` | Cash/bank accounts with opening + GL balances |
| POST | `/cash-accounts` | `accounting.cash.manage` | `{ code, kind: CASH\|BANK, nameEn, nameAr?, accountId, currency }` — CASH must link an `isCash` account (1101), BANK an `isBank` account (1110) (`NOT_CASH_ACCOUNT` / `NOT_BANK_ACCOUNT` / `INVALID_ACCOUNT`) |
| GET | `/clearing` | `accounting.cash.view` | Technician cash clearing balance + per-technician outstanding cash (fee rows − remitted fees) |
| GET | `/remittances` | `accounting.cash.view` | Paged remittances with technician + settled fees; filters `technicianId`, `status` |
| POST | `/remittances` | `accounting.cash.remittance.record` | `{ technicianId, feeIds[], amount, currency?, method: CASH\|BANK_TRANSFER, reference?, notes? }` — fees must be COLLECTED, technician-collected, outstanding and this technician's (`FEE_NOT_OUTSTANDING` / `FEE_ALREADY_REMITTED`); amount above the selected fees' total → 400 `OVER_REMITTANCE` |
| POST | `/remittances/:id/receive` | `accounting.cash.remittance.record` | DRAFT → RECEIVED; posts Dr cash/bank / Cr clearing 1150; `{ receivedAt?, reference? }` |
| POST | `/remittances/:id/cancel` | `accounting.cash.remittance.record` | DRAFT → CANCELLED (nothing posted) |

## Reports — `/api/accounting/reports`

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/trial-balance` | `accounting.reports.view` | `?asOf` (required) — per-account debit/credit totals in base currency; sums to zero; DRAFT excluded |
| GET | `/income-statement` | `accounting.reports.view` | `?from&to` (required) — revenue vs expense for the range |
| GET | `/balance-sheet` | `accounting.reports.view` | `?asOf` (required) — assets = liabilities + equity (current net income folded in) |
| GET | `/cash-flow` | `accounting.reports.view` | `?from&to` (required) — direct method from cash/bank movements only (PART 06 adds classification) |

All four accept `&format=csv` for CSV export.

## Administration — `/api/accounting`

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/events` | `accounting.dashboard.view` | Accounting event queue (status, source, journal link, lastError) — visible failures/pending-policy |
| POST | `/events/:id/retry` | `accounting.journal.post` | Retry a FAILED (or queued PENDING_POLICY) event; idempotent — returns the existing journal when already posted |
| GET | `/posting-rules` | `accounting.settings.manage` | Seeded posting rules + status (incl. PENDING_POLICY placeholders) |
| PATCH | `/posting-rules/:id` | `accounting.settings.manage` | Update rule status/template (audited) |
| GET/POST | `/exchange-rates` | `accounting.settings.manage` | List / upsert `{ currency, date, rate }` (unique per tenant/currency/date) |
| GET | `/cost-centers` | `accounting.coa.view` | Cost centers + service-category links |
| GET | `/dashboard` | `accounting.dashboard.view` | Accounting KPIs + queue summary |
| GET/PUT | `/settings` | `accounting.settings.manage` | The `accounting` settings module (posting-date policy, auto-post flags, rounding, lock policy, …) |

## Extended detail endpoints (PART 05)

`GET /api/inspection-fees/:id` and `GET /api/rewards/:id` now include an
`accounting` array per recorded accounting event:

```json
"accounting": [
  {
    "id": "…",
    "eventType": "INSPECTION_FEE_COLLECTION",
    "status": "POSTED",           // POSTED | PENDING | PENDING_POLICY | FAILED | SKIPPED_BY_RULE
    "journalEntry": { "entryNumber": "JE-000001" } ,  // null until posted
    "lastError": null
  }
]
```

## Accounting error codes (selection)

`PERIOD_LOCKED`, `PERIOD_SOFT_CLOSED_OVERRIDE_REQUIRED` (override + reason
required), `NO_FISCAL_PERIOD` (no open period covers the posting date),
`EXCHANGE_RATE_MISSING`, `ACCOUNTING_RULE_VIOLATION` (balance/line rules),
`OVER_REMITTANCE`, `FEE_NOT_OUTSTANDING`, `FEE_ALREADY_REMITTED`,
`ALREADY_REVERSED`, `REVERSAL_REASON_REQUIRED`, `CONTROL_ACCOUNT_FORBIDDEN`,
`INVALID_ACCOUNT`.
