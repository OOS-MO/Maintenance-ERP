# SECURITY — OOS Maintenance ERP

_Part 01 (Foundation) + Part 02 (Master Data). Master Instructions §9 is
the mandate; this document describes the actual implementation._

## Authentication

- JWT access tokens (HS256) with configurable TTL (default 15 min). Secret from
  `JWT_ACCESS_SECRET` (min 16 chars, validated at boot).
- Refresh tokens: 384-bit CSPRNG values, **stored only as SHA-256 hashes**,
  rotated on every `/api/auth/refresh`, revocable per session.
- Refresh cookie: `httpOnly`, `SameSite=Lax`, `Path=/api/auth`, `Secure` in
  production, TTL = refresh token TTL.
- Lockout: `maxFailedLogins` failures (default 5) → account locked for
  `lockoutMinutes` (default 15). Both configurable in Settings → Security.
- Login endpoint rate-limited to 10 requests/min/IP (global limit 300/min).
- Generic `INVALID_CREDENTIALS` responses — no user enumeration.
- **Tenant resolution (PART 02):** login locates the user across tenants;
  when the same email exists in more than one tenant the request must carry
  `tenantSlug` (400 `AMBIGUOUS_EMAIL` otherwise). Access tokens carry the
  user's `tid`; every query is tenant-scoped server-side.
- **Single-flight refresh (PART 02):** the SPA coalesces concurrent 401
  retries into one rotation request, so parallel queries can never race
  the refresh-cookie rotation (a logout-race observed with PART 02
  multi-query pages, fixed and verified).
- **Seed credential policy (PART 02 review, issue C):** the initial
  administrator is created **only** from `SEED_ADMIN_EMAIL` /
  `SEED_ADMIN_PASSWORD`; without them the seed aborts (the hardcoded
  fallback was removed from `env.ts` and `seed.ts`). The isolated test
  environment (`NODE_ENV=test`, dedicated test database with its own
  injected credential) is the sole exception.
- Forced password change: seeded admin and admin-created users
  (`mustChangePassword`) must change before using the app.
- Password policy (length + uppercase/lowercase/digit) is stored in Settings
  and enforced server-side on user creation, self change, admin reset.
- bcrypt cost 10 for all password hashing.
- Password change/reset revokes all *other* sessions.

## Authorization (RBAC)

- Permission-based; every route declares its required permission via
  `requirePermission(code)` executed **server-side** on every request.
- Permission resolution from the DB with a 30 s in-process cache; cache is
  invalidated on any user/role mutation (roles flush the entire cache).
- **Frontend visibility is never a security control** — hiding UI is UX only.
- PART 02 adds **26 granular master-data codes** (39 total): customers
  (read/create/update/archive), properties (…), technicians (read/create/
  update/archive, availability.manage, leave.manage, rewards.read/create/
  approve), suppliers (read/create/update/archive), services (read/manage),
  inventory.master (read/manage).
- PART 04 adds **22 commercial codes** (95 in the full catalog): pricing
  (`pricing.view`, `pricing.manage`, `pricing.rules.manage`),
  inspection fees (`inspection_fees.view`, `inspection_fees.record_collection`,
  `inspection_fees.waive`), quotations (`quotations.create`, `quotations.view`,
  `quotations.update`, `quotations.submit_internal`, `quotations.approve_internal`,
  `quotations.send`, `quotations.customer_decision.record`, `quotations.revise`,
  `quotations.cancel`, `quotations.convert`, `quotations.export`,
  `quotations.waive`, `quotations.price.override`,
  `quotations.discount.apply`, `quotations.discount.override`), and
  `commercial_dashboard.view` — plus the seeded `COMMERCIAL_OFFICER` role
  (view/prepare quotations, no pricing administration, no conversion).
- Business guards in addition to permissions:
  - cannot deactivate or delete your own account;
  - cannot demote, deactivate or delete the last active SUPER_ADMIN;
  - SUPER_ADMIN role and `isSystem` roles cannot be modified or deleted;
  - roles still assigned to users cannot be deleted;
  - technician **status** changes require `technicians.archive` while profile
    edits use `technicians.update` (privilege separation);
  - reward **approval** requires the dedicated `technicians.rewards.approve`
    (not granted to the ADMIN role by default);
  - attachments require BOTH the owning module's write permission and
    `files.upload`;
  - **four-eyes principle (PART 04)**: with `segregationOfDuties` enabled
    the internal quotation approver must differ from the creator
    (`403 SOD_VIOLATION`);
  - **execution gate**: work orders cannot be executed without an approved
    quotation; the EMERGENCY exception requires the dedicated
    `work_orders.execute_without_approval` permission and a mandatory
    reason (`executedWithoutApproval` stamped + listed on the commercial
    dashboard);
  - quotation/print payloads strip `internalCost` and internal notes
    (`quotations.export` never leaks margins).

## Server-side validation

- Zod schemas validate every request body/query at the route boundary;
  failures → 400 `VALIDATION_ERROR` with field details.
- Settings writes are validated against strict per-module schemas — invalid
  configuration cannot be persisted.
- Prisma enforces unique/foreign-key constraints at the database level.

## Secrets management

- No secrets in code; `.env` is git-ignored; `.env.example` holds placeholders.
- The packaged ZIP must never contain real credentials (Master Instructions §13).
- API keys for AI providers (integration PART) will live server-side only,
  encrypted at rest; the frontend will only ever reference provider metadata,
  never keys.
- Error responses never leak stack traces or SQL (central error handler).

## Transport & headers

- `@fastify/helmet` sets security headers (CSP disabled for the API; the SPA
  build sets its own in deployment).
- CORS only enabled when `CORS_ORIGINS` is configured (same-origin by default).
- `trustProxy` enabled for correct IP attribution behind the proxy.

## File uploads

- MIME whitelist (png, jpeg, svg, webp, pdf) + size limit (default 2 MB,
  enforced by multipart limits and re-checked after buffering).
- Storage keys are generated (ULID) — user-controlled filenames never touch
  the filesystem. Served from `/uploads/<generated>`.

## Audit trail

- Immutable `audit_logs` rows for: logins (success/fail/lockout), logout,
  password change/reset, user/role CRUD, settings/sequence changes, uploads
  — and (PART 02) every master-data mutation: creates, updates, archives/
  restores, technician status/schedule/skills/areas changes, agreements,
  leave transitions, reward transitions, contacts, catalog changes and
  attachment add/remove.
- Every row: actor, module, action, entity, before/after JSON, IP, user agent.
- No API can edit or delete audit rows. Viewer supports filtering/pagination,
  including `entityType`+`entityId` (the master-data activity history).

## Tenant isolation (PART 02)

- Every master-data table carries `tenantId` with FK + composite unique
  constraints (`@@unique([tenantId, code])`); all queries filter by the
  caller's tenant; cross-tenant ids yield 404, never data. Verified by
  dedicated two-tenant automated tests.
- Phone numbers are normalized for duplicate warnings but are **never**
  unique constraints; external channel ids (WhatsApp/Facebook) are stored
  for the integration PART and unique per tenant when present.

## Sessions data

- `sessions` table stores hashed refresh tokens, device metadata, expiry and
  revocation. Expired sessions are purged opportunistically at login.

## Known limitations / roadmap

- No forced logout of all devices for a *user* (other than password reset) in
  the UI — available at DB/API level; a "sessions management" screen is a
  candidate for PART 06 hardening.
- `GET /api/uploads/*` files are public by design (logo/assets). Private
  attachments (request photos, contracts) will need signed URLs when the
  Storage layer moves to S3 — documented for the relevant PART.
- Webhook signature verification (§9) becomes relevant with the Facebook /
  WhatsApp integrations (integration PART); the fastify raw-body handling is
  available.

## Accounting (PART 05)

**18 new `accounting.*` permission codes** (113 in the full catalog — 95 at
v0.4.0 + 18), enforced server-side on every `/api/accounting/*` route:

`accounting.coa.view`, `accounting.coa.manage`, `accounting.journal.view`,
`accounting.journal.create`, `accounting.journal.post`,
`accounting.journal.reverse`, `accounting.period.view`,
`accounting.period.manage`, `accounting.period.lock`,
`accounting.period.override`, `accounting.reports.view`,
`accounting.ledger.view`, `accounting.cash.view`, `accounting.cash.manage`,
`accounting.cash.remittance.record`, `accounting.settings.manage`,
`accounting.dashboard.view`, `accounting.opening_balance.post` —
see `backend/src/seed.ts` for the authoritative list.

New seeded **ACCOUNTANT** system role (upsert-only seeding; a re-run of the
seed resets SUPER_ADMIN to the full catalog and never removes permissions it
previously granted to other roles).

| Permission | SUPER_ADMIN | ADMIN | ACCOUNTANT |
|---|---|---|---|
| `coa.view` / `journal.view` / `period.view` / `reports.view` / `ledger.view` / `cash.view` / `dashboard.view` | ✔ | ✔ | ✔ |
| `journal.create` / `journal.post` / `journal.reverse` | ✔ | ✔ (create/post) | ✔ |
| `cash.manage` / `cash.remittance.record` / `period.manage` | ✔ | ✔ | ✔ (cash.manage/remittance.record) |
| `coa.manage` / `settings.manage` / `period.lock` / `period.override` / `opening_balance.post` | ✔ | — | — |

In words: ADMIN gets view/post/reports/ledger/cash; ACCOUNTANT gets journal
create/post/reverse plus reports/ledger/cash; CoA management, accounting
settings, period locking/override and the opening-balance journal stay with
SUPER_ADMIN.

Additional PART 05 controls:

- **Money as strings + Zod on every accounting route** — amounts are
  decimal-string validated (`Decimal(14,2)`, rates `Decimal(18,8)`) and
  parsed to `Prisma.Decimal`; no floating-point arithmetic anywhere in the
  accounting path.
- **DB-level immutability as defence in depth** — service-level guards are
  backed by database triggers: POSTED/REVERSED entries and their lines reject
  UPDATE/DELETE (the sole sanctioned change is the status transition
  POSTED→REVERSED by the reversal routine), lines only reference ACTIVE
  postable same-tenant accounts, and `(tenantId, idempotencyKey)` is unique
  so duplicate posting is impossible even under direct SQL.
- **The event queue never drops silently** — every business change writes its
  `AccountingEvent` row in the same transaction; processing failures land in
  the FAILED queue with `lastError` and are retryable; PENDING_POLICY events
  stay visibly queued.
- **Cross-tenant isolation verified by dedicated tests** (accounting-security
  suite): two tenants, empty lists, 404 on foreign ids, foreign references
  rejected — every accounting table is tenant-scoped.
