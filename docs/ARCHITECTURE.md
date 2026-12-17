# ARCHITECTURE — OOS Maintenance ERP

_Last updated: PART 01 (Foundation)_

## 1. Architectural style

**Modular Monolith**, per the approved Master Instructions (§3). All layers run in
a single deployable backend process; no microservices were introduced.

```
┌─────────────────────────────────────────────────────────────┐
│                     Browser (React 19 SPA)                  │
└───────────────────────────┬─────────────────────────────────┘
                            │ /api (same origin, JSON)
┌───────────────────────────▼─────────────────────────────────┐
│  Fastify 5 (port 3000 in production / 4000 behind Vite dev)  │
│  ┌─────────────┐ ┌──────────────┐ ┌────────────────────┐    │
│  │ helmet/cors │ │ rate-limit   │ │ cookie + multipart │    │
│  └─────────────┘ └──────────────┘ └────────────────────┘    │
│  Plugins: errors (AppError contract) · auth (JWT + RBAC)     │
│  Modules (routes): auth · users · roles · settings · public  │
│                    numbering · audit · files · dashboard    │
│  Services: audit · settings · numbering · passwords          │
├──────────────────────────────────────────────────────────────┤
│  Prisma ORM (singleton PrismaClient)                         │
├──────────────────────────────────────────────────────────────┤
│  PostgreSQL 17+ (embedded PG in the dev sandbox)             │
└──────────────────────────────────────────────────────────────┘
```

## 2. Layer separation (Master Instructions §3)

| Layer | Location | Notes |
|---|---|---|
| Frontend | `frontend/src` | React + TS, no business rules, never a security control |
| Backend API | `backend/src/modules/*/routes.ts` | HTTP contract, zod validation, permissions |
| Business Logic | `backend/src/services` | audit, settings, numbering, password policy |
| Database Layer | `backend/src/plugins` + `database/` | Prisma client + schema/migrations/seeds |
| Auth & Authorization | `backend/src/plugins/auth.ts` | JWT verify, permission resolution + cache |
| File Storage | `backend/src/modules/files` | local-disk driver behind an S3-ready contract |
| Background jobs | reserved | none required in PART 01; Fastify hooks + a job queue in later PARTs |
| AI Engine / MCP | reserved | PART 05 |

## 3. Key decisions (approved)

1. **PostgreSQL is mandatory.** The development sandbox has no root access, so a
   *real* PostgreSQL 17 cluster runs in user space via the `embedded-postgres`
   npm package (`scripts/dev-db.mjs`, port 54329). Production uses a standard
   PostgreSQL server (see DEPLOYMENT_GUIDE). This is a documented workaround
   for a sandbox limitation, not a change of database engine.
2. **Monorepo without npm workspaces.** Vitest 3.2 mis-detects npm `workspaces`
   and nondeterministically reports "No test files found"; the layout keeps
   independent `backend/` and `frontend/` packages instead. Install each.
3. **Migrations and schema live in `database/`** (not inside `backend/prisma`)
   to match the mandated delivery structure. `backend/prisma.config.ts` wires
   the Prisma CLI to `database/schema/schema.prisma` and `database/migrations/`.
4. **Environment precedence.** A valid `DATABASE_URL` from the process
   environment always wins; the repo `.env` is the fallback; sandbox-injected
   non-postgres defaults (`file:` URLs) are discarded. Implemented identically
   in `backend/src/config/env.ts`, `backend/prisma.config.ts`, `database/seeds/seed.ts`.
5. **Tenant-ready, single-tenant.** Every business table carries `tenantId`
   with FK to `tenants`; the seed creates one default tenant (`gouna`).
   No SaaS subscription features were built.
6. **Frontend served same-origin.** In production the Fastify process serves
   `frontend/dist` on port 3000 with an SPA fallback; in dev, Vite serves the
   SPA on 3000 and proxies `/api` + `/uploads` to the backend on 4000.

## 4. Authentication design

- Access token: JWT (HS256, `@fastify/jwt`), TTL from Settings → Security
  (default 15 min), carried as `Authorization: Bearer`, kept in memory only.
- Refresh token: 384-bit random, **stored only as SHA-256 hash** in
  `sessions`, delivered in an `httpOnly` cookie scoped to `/api/auth`,
  rotated on every refresh, revoked on logout/password change/admin reset.
- Login hardening: per-IP rate limit (10/min) + per-account lockout after
  N failures (settings-driven), generic error messages, full audit trail.
- Passwords: bcrypt (cost 10); policy (length/complexity) is data-driven
  from Settings → Security and enforced server-side on every path
  (create user, change password, admin reset).

## 5. Permission model

- Global `permissions` catalog seeded by the system (13 codes in PART 01).
- Roles are tenant-scoped; `role_permissions` joins roles to permissions.
- `requirePermission(code)` preHandler resolves the caller's permission set
  from the database (30 s in-process cache, invalidated on any user/role
  mutation) and rejects with 403 otherwise.
- Guards beyond permissions: cannot deactivate/delete yourself; cannot
  demote/deactivate/delete the last active SUPER_ADMIN; SUPER_ADMIN role and
  system roles are protected from modification/deletion.

## 6. Extensibility points for the next PARTs

- `database/schema/schema.prisma` — all PART 02/03/04 tables will be added via
  reviewed `prisma migrate dev` migrations.
- `allocateDocumentNumber(app, tenantId, docType)` — the single numbering
  service every business document will call.
- `writeAudit(app, entry)` — uniform audit contract for new modules.
- Storage: `StoredFile` metadata + generated keys; swap the local-disk driver
  for an S3 driver without changing the metadata contract.
- Settings: add new modules (e.g. `notifications`, integrations) by adding a
  zod schema to `moduleSchemas` — they become validated, persistent and
  audited automatically.
