# SECURITY REVIEW — OOS Maintenance ERP

_Part 13 (Hardening) — a structured review of the implemented security
controls with file references, plus the findings of the repository /
history secret scan. Companion to `docs/SECURITY.md` (PART 01)._

## 1. Authentication

| Control | Where | Notes |
|---|---|---|
| JWT access tokens (Authorization header, never localStorage) | `frontend/src/api/client.ts`, `backend/src/plugins/auth.ts` | access tokens in memory only |
| Refresh-cookie rotation, single-flight refresh | `backend/src/modules/auth/routes.ts`, `frontend/src/api/client.ts` | a stolen refresh cookie dies on the next legitimate refresh |
| Password hashing bcrypt (cost 10) | `backend/src/modules/auth/routes.ts`, `seed.ts` | no plaintext password is ever stored or logged |
| Forced password change on first login / admin reset (`mustChangePassword`) | `backend/src/modules/auth/routes.ts` | seeded admin gets the flag |
| Account lockout after N failed logins (settings-driven, default 5 / 15 min) | `backend/src/modules/auth/routes.ts`, `backend/src/services/settings.ts` (`auth` module) | per-account counters persisted |
| Login rate limit 10/min (in addition to the global limit) | `backend/src/modules/auth/routes.ts` (`config.rateLimit`), `backend/src/app.ts` | |
| Secrets from environment only, validated at boot | `backend/src/config/env.ts` | `JWT_ACCESS_SECRET` min 16 chars; missing/weak config refuses to start |

## 2. Authorization (RBAC)

- Every route declares its permission via `requirePermission` /
  `requireAnyPermission` (`backend/src/plugins/auth.ts`) — the decorator
  authenticates AND checks `req.user.permissions` (a per-request,
  cached set: `invalidatePermissionsFor` busts the 30s cache on grant
  changes).
- Permission catalog is data (`Permission` rows, seeded per part);
  roles are per tenant; system roles (`SUPER_ADMIN`, `ACCOUNTANT`,
  `FINANCE_MANAGER`, `CASHIER`, `INVENTORY_MANAGER`, `STOREKEEPER`,
  `BI_VIEWER`, `NOTIFICATION_MANAGER`, ...) get **upsert-only**
  baselines — owner customizations are never removed by a re-seed
  (`backend/src/seed.ts` §3).
- Four-eyes / segregation of duties where money and stock move:
  creator != approver on threshold documents (receipts/issues/
  quotations/payments) and creator != poster on transfers/counts
  (PART 09). Verified in the part test suites.

## 3. Tenant isolation

- Single database, shared tables; **every** query filters
  `tenantId` (enforced by convention, asserted by cross-tenant tests in
  every module test suite: 404/empty across tenants).
- JWT carries the tenant; `req.user.tenantId` is always server-side
  derived — clients cannot pass a tenant id in.
- Known gap (accepted, documented): the filter is a convention, not a
  Postgres row-level-security policy. RLS would be a defense-in-depth
  upgrade for a future hardening pass.

## 4. Input validation & wire contract

- All bodies and queries parse through **zod** schemas
  (`parseBody`/`listQuerySchema`, e.g. `modules/finance/*.ts`,
  `modules/inventory/*.ts`); failures are 400s before any handler code.
- Money is `Prisma.Decimal` end-to-end; wire format `Decimal.toString()`
  — no floating point in accounting (`modules/commercial/money.ts`).
- Document numbers are allocated server-side (`services/numbering.ts`);
  clients never supply identifiers that must be unique.
- Accounting postings go exclusively through the engine
  (`postFinance`/`postFinance` idempotency keys,
  `modules/finance/common.ts`, `modules/accounting/engine.ts`) — no
  module writes journal lines directly; postings are balanced by
  construction and tied to locked fiscal periods.

## 5. Rate limits & headers

- Global: 300 requests/minute per IP (`backend/src/app.ts`, disabled only
  when `RATE_LIMIT_DISABLED` is explicitly set for load tests).
- Login endpoint: 10/minute (`modules/auth/routes.ts`).
- `@fastify/helmet` (CSP off for the SPA), CORS from `CORS_ORIGINS`
  with credentials, `trustProxy` for the reverse proxy
  (`backend/src/app.ts`).

## 6. Secrets & configuration

- `.env` is gitignored (`.gitignore`); only `.env.example` with
  placeholders is committed. The seed admin password must come from the
  environment (`SEED_ADMIN_PASSWORD`), except in the isolated test DB.
- Notification gateway keys are environment-only
  (`NOTIFY_EMAIL_API_URL`/`_KEY` etc., `modules/notifications/providers.ts`)
  — never stored in the database.

### Secret scan (PART 13, working tree + full git history)

Scanned: `git grep` over the working tree and `git log -p --all` for
AWS access keys (`AKIA…`), GitHub tokens (`ghp_…`/`gho_…`),
Slack tokens (`xox…`), Stripe keys (`sk_live_…`), Google API keys
(`AIza…`), PEM private-key blocks, credential-bearing URLs, and
suspicious `password/secret/apikey = "…"` assignments.

**Findings — no real secrets in the tree or in any commit:**

| Hit | Assessment |
|---|---|
| `postgresql://postgres:postgres@…` URLs (dev/test scripts, `.env.example`, `tests/db-manager.mjs`, `scripts/dev-db.mjs`, `scripts/migrate-db.mjs`) | intentional, documented defaults for the local embedded PostgreSQL instances; not production credentials |
| `TestAdmin@123!`, `InvWorld@123!`, `FinWorld@123!`, `NtfWorld@123!` in `backend/tests/*` | test-world passwords, used only against the isolated embedded test database, created fresh per run |
| `SEED_ADMIN_PASSWORD=""` in `.env.example` | placeholder, intentionally empty |
| `.env` | never committed (verified: only `.env.example` ever appears in history) |

**Recommendations:** rotate `JWT_ACCESS_SECRET` per environment; keep
production `DATABASE_URL` credentials in a secret manager; consider
adding `gitleaks` to CI to keep the history clean automatically.

## 7. File uploads & downloads

- Size cap `MAX_UPLOAD_MB` (default 2 MB) enforced server-side
  (`services/storage.ts`, 413 `FILE_TOO_LARGE`).
- Files are stored OUTSIDE the web root and served only through the
  authenticated `GET /api/files/:id/content` with `files.read`
  (`modules/files/routes.ts`) — nothing is publicly linkable (the
  public branding route only exposes the logo by its stored-file id,
  `modules/settings/routes.ts`).
- Audit trail on upload/download (`files.ts`).

### Known gap

The original file name / client mime type are stored and replayed on
download without an extension allow-list or magic-byte sniffing. Risk
is limited (downloads are authenticated, `Content-Disposition` is
attachment, and the SPA never renders uploads inline), but an
allow-list + stored-content-type allow-list is a recommended follow-up.

## 8. Audit trail

- Every state-changing action writes an `AuditLog` row with
  actor, entity, before/after and request metadata
  (`services/audit.ts`; per-module `writeAudit` calls) — including
  every notification send (PART 12).
- Audit reads are permission-gated (`audit.read`) and tenant-filtered.

## 9. Open items (accepted risks / follow-ups)

1. Postgres row-level security as defense-in-depth for tenant isolation.
2. Upload allow-list + magic-byte sniffing (see §7).
3. Automated secret scanning in CI (gitleaks/trufflehog).
4. Session revocation UI ("log me out everywhere") — sessions are
   revocable server-side but there is no self-service screen yet.
5. Per-tenant encryption keys for uploads at rest (currently filesystem
   permissions only).
