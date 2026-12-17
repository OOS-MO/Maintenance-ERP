# TEST REPORT — OOS Maintenance ERP

_Part 01 (Foundation) + Part 02 (Master Data) + Part 03 (Operations) + Part 04 (Services Pricing & Quotations) — final run: 2026-12-17._

## Summary

| Metric | Result |
|---|---|
| Test files | **31 / 31 passed** (18 PART 01+02, 7 PART 03, 6 PART 04) |
| Tests | **243 / 243 passed** (48 PART 01 + 55 PART 02 + 67 PART 03 + 73 PART 04) |
| Consecutive full-suite passing runs | 2 (re-run after every schema/frontend change) |
| Type checks | `backend` tsc strict: clean · `frontend` tsc strict: clean · `vite build`: clean |
| Test database | Dedicated embedded PostgreSQL on port 54330 (isolated from the dev instance on 54329); migrated + seeded per run, stopped after |
| Duration | ~41 s per full run |
| Browser E2E | Real Chromium session against the Vite SPA — PART 03: full operations lifecycle; **PART 04: full commercial chain** (customer → property → service + price → request → quotation with urgent +30 % rule resolved 250→325 EGP → internal approval → sent → customer acceptance → conversion to work order; second pass through PENDING_COMMERCIAL_APPROVAL → APPROVED_FOR_EXECUTION → CONVERTED_TO_WORK_ORDER with a request-linked quotation) — zero console errors

## Coverage by area

### auth.test.ts (8 tests)
- login success (token + user + roles), wrong password, unknown email (generic error, no enumeration)
- unauthenticated access to protected routes → 401
- `/me` returns profile with permission codes
- **lockout**: 5 failed logins → HTTP 423 ACCOUNT_LOCKED (uses a dedicated ADMIN-role account so it cannot legitimize last-super-admin demotion elsewhere)
- **refresh rotation**: new cookie issued; the OLD cookie is immediately revoked (replay fails), new one works
- **logout** revokes the session; refresh afterwards → 401
- **change-password**: weak password rejected (400 VALIDATION_ERROR), wrong current password rejected, valid change accepted, `mustChangePassword` cleared, re-login with the new password works

### rbac.test.ts (4 tests)
- ADMIN (no `settings.manage`) → PUT settings = 403 FORBIDDEN; GET settings = 200
- user without `users.read` → 403
- SUPER_ADMIN can manage settings = 200

### users.test.ts (8 tests)
- create user → one-time temp password returned, forced change flagged
- duplicate email → 409 DUPLICATE
- missing roles → 400 VALIDATION_ERROR
- paginated listing
- update writes an audit row with correct before/after snapshots
- self-deactivation → 403
- last-super-admin: demote/deactivate/self-delete all blocked (403), deleting a second super admin allowed
- soft-deleted user cannot log in; admin reset revokes the old refresh session and returns a new temp password

### roles.test.ts (7 tests)
- permission catalog listed; create role with permissions (reflected sorted)
- invalid code format → 400; duplicate code → 409
- **live permission change**: role updated while its user is logged in → new permission effective on the next request (cache invalidation verified)
- SUPER_ADMIN protected (403 on PATCH and DELETE)
- role in use → 409 ROLE_IN_USE

### settings.test.ts (6 tests)
- grouped settings (all 6 modules) returned
- company update persists (incl. Arabic name), bad hex color → 400, unknown module → 404
- currency settings expose EGP base + enabled list
- changed password policy takes effect immediately (12-char min rejects an 8-char password)
- public branding endpoint: readable unauthenticated, contains no sensitive keys

### numbering.test.ts (5 tests)
- sequence configuration via API + audit entry
- **50 concurrent allocations → 50 unique, correctly formatted numbers** (atomicity)
- sequential continuity from the current counter
- **YEARLY reset**: allocations in the previous period continue the old counter; the first allocation in the new period restarts at `INV-00001`
- invalid doc type code → 400

### audit.test.ts (4 tests)
- user creation attributed to the acting admin with IP + after-snapshot
- LOGIN_FAILED (with reason) and LOGIN_SUCCESS rows recorded
- list endpoint filters (`module=users&action=USER_CREATED`) + pagination
- viewer protected by `audit.read` permission

### files.test.ts (2 tests)
- PNG upload → stored, metadata row with actor, served back with correct content type
- disallowed MIME type → 400 UNSUPPORTED_TYPE

### health.test.ts (1 test)
- health endpoint 200

## End-to-end verification (live system, browser-driven)

### PART 01 (foundation regression)

1. Login page renders company branding; login with the seeded admin.
2. Forced redirect to the change-password screen; policy-compliant change accepted.
3. Dashboard renders live KPIs.
4. Users / Roles / Settings / Audit pages render with real data.
5. Settings → Company update persisted to PostgreSQL and reflected by the
   public branding endpoint; SETTINGS_UPDATED audit row written.

### PART 02 (master data, real mutations in a live browser)

1. **Customers**: created (CUS-00001) through the modal with the duplicate
   warning flow in place; list, detail (properties / attachments / activity
   history) verified; customer search by name works.
2. **Properties**: created (PRP-00001) from the customer detail page and linked
   to the owning customer; appears in the properties list with filters.
3. **Technicians**: created (TEC-00001) with two seeded skills; detail page
   shows profile, skills, service areas, schedule editor, agreements,
   documents and audit history; weekly schedule saved.
4. **Availability calendar**: month grid renders per-day cells (25 available /
   11 blocked for the Mon–Fri technician) with legend; month navigation works.
5. **Leave management**: created a leave (10–14 Jan 2027, 5 days) with
   “approve immediately” — row shows APPROVED; conflict rejection verified
   earlier by the automated suite.
6. **Incentives**: created a 750 EGP performance bonus (PENDING_APPROVAL) and
   approved it through the row action; direction shown as Increase.
7. **Suppliers**: created SUP-00001 with contact person; the form-level invalid
   phone was rejected with 400 by the server (validation verified end-to-end).
8. **Service catalog**: created the POOL category through the UI; created
   service AC_DEEP_CLEAN with a required skill and 90-minute duration.
9. **Inventory**: created the FILTERS item category and item FILT_1 linked to
   category + UOM (PCS) + preferred supplier (SUP-00001); MAIN warehouse and
   all 7 seeded UOMs render on their pages.
10. **Session robustness**: rapid navigation across all 12 master-data pages
    plus reloads stayed authenticated after fixing a refresh-rotation race
    (single-flight refresh, see SECURITY.md); two pages visually QA'd via
    a vision model (layout intact, no garbled glyphs).

All 16 PART 02 pages render with loading/empty/error states and every action
button performs a real API call (no mocks).

## PART 02 automated coverage (8 new files, 55 tests)

### customers.test.ts (8)
create (individual + company, auto CUS numbering), validation (missing names,
invalid phone), phone normalization (+20/local forms match in search and
duplicate warnings; duplicate phones allowed), update + archive/restore with
edit-block while archived, pagination/sorting/filtering, **permission
enforcement** (no-permission role → 403), **tenant isolation** (second
tenant: empty list, 404 on cross-tenant id, own create works), attachments
upload/list/remove + audit activity history.

### properties.test.ts (6)
create + auto numbering, **invalid customer reference → 400**, multiple
properties per customer, search by property number + compound/zone filters,
**archive referenced property safely** (edit blocked while archived,
restore, audit lifecycle), unauthenticated access → 401.

### technicians.test.ts (8)
employee + contractor creation, invalid specialization → 400, skill &
service-area catalog management (assign/replace, in-use delete → 409),
profile update, **weekly schedule validation** (end before start, duplicate
day), status change privilege split (profile PATCH rejects `status`; dedicated
route behind `technicians.archive`), agreements (create/update, delete only
while DRAFT), search/filters.

### leaves.test.ts (7)
create pending leave, **invalid date range → 400**, **conflict detection**
(overlaps → 409, gap allowed), approve/reject transition guards, **approved
UNAVAILABLE leave covering today → technician UNAVAILABLE, cancel → ACTIVE**,
**availability calculation** (weekends per schedule, leave-day reason),
range/month parameter validation, list filters + unauthenticated 401.

### rewards.test.ts (8)
incentive + deduction creation (EGP default), OTHER_ADJUSTMENT requires
direction (400), **negative amount → 400**, disabled currency → 400, full
DRAFT → PENDING → APPROVED workflow with edit-block on PENDING, **unauthorized
approval → 403** (ADMIN lacks rewards.approve), reject/cancel transition guards,
**audit history** for every transition, filtered listing.

### suppliers.test.ts (5)
CRUD + auto SUP numbering + validation, archive/restore with edit-block,
contacts create/update/delete, search by name/tax-number + type filter.

### services.test.ts (5)
five seeded categories + admin-created ones (duplicate code → 409), service
with required skills (invalid category/skill → 400), **enable/disable** flow
(INACTIVE filtered out of the active list), **category in use → 409**, search
+ skill filter.

### inventory.test.ts (7)
seeded MAIN warehouse + standard UOMs, item category/UOM creation with
duplicate protection, **item creation with category + UOM + preferred
supplier links** (duplicate code 409, invalid references 400, negative stock
level 400), item update + **category/UOM in-use delete → 409**, additional
warehouses + **MAIN warehouse protection** (409 on demote/deactivate),
search/filters.

## Known engineering notes

- The vitest globalSetup race (documented in `tests/db-manager.mjs`) was
  eliminated by managing the test database **outside** vitest: deterministic
  across repeated runs (verified).
- `file.truncated` note: multipart size limit enforced by Fastify; oversize
  test intentionally omitted (plugin rejects at stream level with 413).
- Tenant-isolation tests create a second tenant directly through Prisma
  (mirroring tenant provisioning: settings + sequence), then log in with
  `tenantSlug` — the login extension is itself covered by those tests.
- Frontend logic is covered indirectly through the API suite + browser E2E;
  component-level test harness is planned with PART 03 forms.

## PART 03 coverage by area

### service-requests.test.ts (11 tests)
- create with automatic SR numbering + all required fields
- customer/property relationship validated (400 PROPERTY_CUSTOMER_MISMATCH)
- unknown customer/category references rejected
- list: search + pagination
- update of editable fields (status untouched)
- arbitrary status moves rejected (409 INVALID_TRANSITION), CONVERTED
  refused via the generic endpoint
- full review workflow (NEW → … → APPROVED_FOR_EXECUTION)
- rejection needs the reject permission and a mandatory reason; terminal
  states lock transitions and edits
- commercial handoff is a dead end for operations; cancellation reason stored
- coordinator assignment + activity history from the audit trail
- RBAC: viewer cannot create/update/transition; reviewer without reject
  cannot reject; unauthenticated calls 401

### inspections.test.ts (8 tests)
- INSP numbering; multiple inspections per request keep full history
- INSPECTION_COMPLETED / NO_INSPECTION_REQUIRED → READY_FOR_OPERATIONAL_APPROVAL
- REQUIRES_COMMERCIAL_REVIEW → PENDING_COMMERCIAL_APPROVAL
- ADDITIONAL_INSPECTION_REQUIRED stays on the inspection desk
- NOT_SERVICEABLE never auto-rejects (reviewer decision only)
- updates (fields + required skills) without losing history
- unknown request / inactive inspector rejected; viewer cannot create
- approval requires a recorded result + inspections.approve

### work-orders.test.ts (10 tests)
- conversion from an approved request is atomic (request → CONVERTED)
- non-approved requests cannot convert
- duplicate conversion blocked; additional linked WO needs a documented reason
- standalone creation requires a justification (400 without, 201 with)
- cross-customer property link rejected
- unauthorized creation (no work_orders.create) → 403; conversion additionally
  needs service_requests.convert
- controlled status machine; invalid jump 409; approver + approval reference
  recorded; plain updater cannot approve
- CLOSED requires completion + VERIFIED (CLOSURE_REQUIREMENTS_MISSING)
- cancellation reason mandatory; CANCELLED locks edits
- list filters (unassigned, overdue); activity history recorded

### assignments.test.ts (10 tests)
- ACTIVE technician assigned, WO → ASSIGNED, history kept
- INACTIVE technician rejected (409)
- leave overlapping the planned window rejected
- missing required skills rejected; qualified technician accepted
- overlapping assignment across WOs detected
- override only with assignments.override + reason (403 otherwise)
- **concurrent** racing assignments: exactly one 201, one 409 (advisory lock)
- acceptance recorded (event + status move)
- reassignment requires a reason and preserves both rows
- non-assignable WOs and RBAC enforced

### execution-verification.test.ts (9 tests)
- events drive the machine: arrival, pause (reason required), resume,
  customer-away, additional work
- events immutable: no update/delete route (404/405)
- corrections appended with reference + mandatory reason (400 otherwise)
- incomplete checklist rejected (400 CHECKLIST_INCOMPLETE), WO stays IN_PROGRESS
- completion → COMPLETED; unauthorized verifier 403; PENDING_VERIFICATION;
  rejection without reason 400; rejection returns WO to IN_PROGRESS with the
  completion REJECTED; resubmission + verification + close succeed
- completion outside IN_PROGRESS rejected
- execution record updated on behalf of the technician
- RBAC on execution endpoints; unauthenticated 401

### scheduling.test.ts (5 tests)
- slot created for an assigned WO → SCHEDULED
- overlapping slots for the same technician blocked by default
- override only via scheduling.override + reason
- reschedule supersedes + appends (mandatory reason, history preserved)
- unassigned WO cannot be scheduled (NO_ASSIGNED_TECHNICIAN); calendar,
  unassigned, overdue views + RBAC

### ops-security.test.ts (4 tests)
- cross-tenant isolation: second tenant lists 0 rows, direct ids 404,
  foreign references rejected in payloads
- attachment authorization: read vs write permission split, BEFORE category
  stored, missing execution row 404, unknown entity type 400
- RBAC probe across 18 operations endpoints (403 without permissions,
  401 unauthenticated)
- audit records written for every significant action; ordinary users cannot
  read the audit log; no API mutates/deletes audit rows

### ops-dashboard.test.ts (3 tests)
- KPIs reflect real database data (created requests counted)
- technician workload from assignment data
- operations_dashboard.view enforced (403 / 401)

## PART 04 coverage by area (6 new files, 69 tests + 4 added to existing files)

### commercial-rules.test.ts (21 tests) — pure engine, no DB
- priority surcharge: explicit rule beats the settings default; both never apply together
- settings default Gouna behavior: urgent percent, `urgentPriorities` list, `sameDayOnly`
- time-window: evening window, Friday percent, configured holidays — all in the company timezone
- SUM vs MAX stacking of multiple matched rules; FIXED vs PERCENT adjustments
- per-rule `capPercent` and the global settings cap (incl. cap = null → uncapped)
- no rule matches → zero surcharge; inactive rules never evaluate; `appliesTo` respected

### pricing.test.ts (10 tests)
- FIXED/RANGE price creation with amount-format validation; min > max and missing bounds rejected
- editing closes the current period and inserts a successor (immutable history)
- concurrency: two parallel edits of the same service → exactly one cycle survives (advisory lock)
- explicit close, double close rejected; price resolve returns a snapshot for the quotation form
- price list marks unpriced services explicitly; rules CRUD; the seed never creates rules

### inspection-fees.test.ts (8 tests)
- refuses to record a fee when nothing is configured (never invents an amount)
- per-request double fee blocked (partial unique index + in-request check)
- collection by company and by technician (clearing payload) with validation
- waive/cancel with mandatory reason; only INSPECTION-type WO fees accepted

### quotations.test.ts (14 tests)
- DRAFT creation with eligibility checks (customer/property mismatch rejected)
- **totals tampering neutralized** — client-supplied totals ignored, server Decimal recompute
- RANGE final price within bounds; out-of-range rejected, override needs permission + reason + audit
- four-eyes internal approval (creator blocked, a different approver passes)
- invalid status-machine transitions rejected (DRAFT→CONVERTED, READY_TO_SEND→SENT etc.)
- full happy path: send → customer approves (channel + evidence) → request
  APPROVED_FOR_EXECUTION → convert → WO `approvalReference`
- concurrent double conversion → exactly one work order (advisory lock)
- immutability after SENT; revise creates rev n+1 and supersedes
- customer rejection requires a reason and returns the request to UNDER_REVIEW
- lazy expiry (EXPIRED on read; no approval/conversion afterwards)
- discount limits + override permission + audit row
- deductible inspection fee becomes a fee line + one-time automatic deduction
- **snapshot isolation**: later price-list changes never alter existing quotations
- print payload never contains internal costs or internal notes

### part04-integration.test.ts (6 tests)
- execution gate: WORK_STARTED blocked while the linked quotation is not customer-approved
- supplemental quotation for ADDITIONAL_WORK_REQUIRED blocks completion until decided
- urgent same-day scheduling check when `billing.enforceUrgentSameDay` is on
- commercial handoff: PENDING_COMMERCIAL_APPROVAL → APPROVED_FOR_EXECUTION via waiver
  (quotations.waive + reason)
- EMERGENCY exception path with `executedWithoutApproval` stamp and reason
- commercial dashboard KPIs reflect real data

### part04-security.test.ts (10 tests)
- every commercial endpoint requires its exact permission (403) and authentication (401)
- COMMERCIAL_OFFICER role denied `pricing.manage` / `pricing.rules.manage` /
  `quotations.convert` / `inspection_fees.record_collection` (positive-capability checks)
- print/export endpoints enforce `quotations.export`; internal fields never leak to
  unprivileged viewers

### files.test.ts additions (+4 net)
- authenticated download endpoint; revoked session cannot fetch content;
  public `/uploads` mount removed; logo endpoint serves only the login-screen logo
