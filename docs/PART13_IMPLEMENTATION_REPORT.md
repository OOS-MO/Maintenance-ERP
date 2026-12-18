# PART 13 Implementation Report — Hardening and Deployment (v0.13.0)

No feature changes. Deliverables, findings and one deployment fix
discovered along the way.

## 1. Backup / restore-test scripts + guide

- `scripts/backup.ps1` — `pg_dump --format=custom` into `./backups`
  (timestamped), verifies the dump is non-empty, prunes backups older
  than `-KeepDays` (default 30). `-DatabaseUrl` or `$env:DATABASE_URL`.
- `scripts/restore-test.ps1` — full restore proof against a **scratch
  database** (`oos_erp_restore_test`, never touching production):
  `pg_restore` → `prisma migrate deploy` (must be a no-op: the dump is
  at the latest schema) → **seed run with before/after row-count
  comparison** (the seed must change nothing) → row counts of 22 key
  tables printed → scratch dropped (`-KeepScratch` to inspect).
- `docs/BACKUP_RESTORE.md` — usage, what is NOT covered by a database
  dump (`UPLOAD_DIR`, `.env`), cadence recommendation, disaster-recovery
  procedure, limitations (RPO = backup interval; PowerShell-primary;
  `--no-owner` restore caveat).
- The scripts could not be **executed** in this Linux sandbox (no
  PowerShell, no production database); they are carefully reviewed
  against the repository layout and psql/pg_dump semantics. Run them
  once from the Windows environment as the first acceptance step.

## 2. Security review (`docs/SECURITY_REVIEW.md`)

Structured review with file references: authentication (JWT + rotating
refresh cookies, single-flight refresh, bcrypt, lockout, login rate
limit 10/min, env-validated secrets), RBAC (route decorators, cached
permission sets, upsert-only system-role baselines, four-eyes points),
tenant isolation (per-query filtering + a cross-tenant test in every
suite; Postgres RLS listed as a defense-in-depth follow-up), validation
(zod schemas, Decimal money, engine-only accounting), rate limits and
headers, uploads (size cap, private authenticated downloads, allow-list
gap noted), audit trail. Open items are listed with owners.

### Secret scan (working tree + full git history)

Patterns: AWS `AKIA…`, GitHub `ghp_/gho_`, Slack `xox…`,
Stripe `sk_live_…`, Google `AIza…`, PEM private-key blocks,
credential-bearing URLs, suspicious `password/secret/apikey = "…"`
assignments — scanned with `git grep` (tree) and `git log -p --all`
(history).

**Result: clean.** Findings (all intentional, none a secret leak):

| Finding | Assessment |
|---|---|
| `postgresql://postgres:postgres@…` in dev/test scripts + `.env.example` | documented defaults of the local embedded PostgreSQL instances |
| `TestAdmin@123!`, `*World@123!` in `backend/tests/*` | throwaway passwords for per-run isolated test databases |
| `password: "postgres"` in `scripts/migrate-db.mjs` | dev sandbox database manager |
| `.env` | never committed (verified across history) |
| `SEED_ADMIN_PASSWORD=""` in `.env.example` | empty placeholder |

No token, key or private key was ever committed; nothing needs
rotation. Recommendation recorded: add gitleaks to CI.

## 3. User guide (`docs/USER_GUIDE.md`)

Kept the existing PART 01/05 content and added a **short per-module
reference** for Parts 02-12 (master data, operations, pricing &
quotations, finance documents, inventory incl. transfers/counts/FIFO,
work-order costing, BI dashboards, notifications).

## 4. Docker + compose + deployment guide

- `Dockerfile` — multi-stage: vite build → backend deps + build →
  `node:20-slim` runtime (openssl for Prisma), carrying backend dist +
  node_modules (prisma CLI + tsx for start-time migrations/seed),
  backend/src (tsx seed entrypoint), `database/` and `frontend/dist`.
  CMD: `prisma migrate deploy` → idempotent seed → `node dist/index.js`.
- `docker-compose.yml` — `db` (postgres:16-alpine, volume, healthcheck,
  **no host port by default**) + `app` (env wiring incl. notification
  gateways, `uploads` volume, `/api/health` healthcheck, published on
  `APP_PORT` default 8080). Required variables fail fast
  (`POSTGRES_PASSWORD`, `JWT_ACCESS_SECRET`, `SEED_ADMIN_PASSWORD`).
- `.dockerignore` — keeps the context minimal and secrets out.
- `docs/DEPLOYMENT.md` — quickstart, the complete environment variable
  table, migrations/seed semantics, updates (forward-only), backups,
  hardening checklist.
- Not executed here (no Docker daemon in the sandbox); the compose file
  is YAML-validated and every command in it is taken from verified
  repo scripts. First real `docker compose up` remains an acceptance
  step on the target host.

## 5. Deployment fix (found while containerizing)

The backend build emitted a **nested** `dist/backend/src/...` layout
(the dev tsconfig includes tests + `../database/seeds/seed.ts`, so the
common-root rule re-rooted the outDir). That silently broke
`npm start` (`node dist/index.js`) and the static-SPA path resolution.
Fix: new **`backend/tsconfig.build.json`** (src-only, `rootDir: ./src`)
used by `npm run build` → flat `dist/index.js` (verified); tests and
the seed no longer ship in the build; the documented typecheck command
(`tsc -p tsconfig.json --noEmit`) is untouched and still covers tests.
`backend/dist/` added to `.gitignore`.

## Verification

- Full suite: **49 files / 441 tests green** (unchanged from PART 12).
- Backend: `tsc -p tsconfig.json --noEmit` clean; production build
  (`tsconfig.build.json`) emits flat `dist/index.js`.
- Frontend: `tsc -p tsconfig.app.json --noEmit` clean; `vite build` OK.
- Compose YAML parsed and validated.

## Files added / changed

Added: `scripts/backup.ps1`, `scripts/restore-test.ps1`,
`docs/BACKUP_RESTORE.md`, `docs/SECURITY_REVIEW.md`,
`docs/DEPLOYMENT.md`, `Dockerfile`, `.dockerignore`,
`docker-compose.yml`, `backend/tsconfig.build.json`,
`docs/PART13_IMPLEMENTATION_REPORT.md`.
Changed: `docs/USER_GUIDE.md` (per-module sections),
`backend/package.json` (build script), `.gitignore` (backend/dist),
`docs/CHANGELOG.md` (0.13.0), `docs/IMPLEMENTATION_ROADMAP.md`.
