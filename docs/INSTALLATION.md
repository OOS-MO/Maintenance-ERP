# INSTALLATION — OOS Maintenance ERP

_Part 01 (Foundation)._

## Prerequisites

- **Node.js ≥ 20** (developed and tested on Node 24)
- **PostgreSQL ≥ 14** (developed on 17/19; the app itself only needs a standard
  PostgreSQL server)
- npm ≥ 10

> **Sandbox note:** the reference development sandbox has no root access, so a
> *real* PostgreSQL cluster is started in user space with the
> `embedded-postgres` package (`scripts/dev-db.mjs`). Production and normal
> development environments should use a standard PostgreSQL server — the
> application does not care which, only that `DATABASE_URL` points to it.

## Steps

```bash
# 1. Install dependencies (backend and frontend are independent packages)
#    npm ci reproduces the lockfile exactly; npm install works as well
cd backend  && npm ci
cd ../frontend && npm ci
cd ..

# 2. Environment configuration
cp .env.example .env
# - set DATABASE_URL to your PostgreSQL server
# - set JWT_ACCESS_SECRET to a long random string (openssl rand -base64 48)
# - set SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD (first-boot administrator)

# 3. Start the database
# 3a. Sandbox / no root access:
npm run db:start      # embedded PostgreSQL on 127.0.0.1:54329 (data in .pgdata/)
# 3b. Standard environment:
#     ensure your PostgreSQL server is running and reachable via DATABASE_URL

# 4. Apply migrations
npm run db:migrate

# 5. Seed (idempotent - safe to re-run)
npm run db:seed       # creates tenant, permissions, system roles, admin, settings, sequences

# 6. Run
npm run dev:backend   # Fastify API on 127.0.0.1:4000
npm run dev:frontend  # Vite + proxy on 0.0.0.0:3000  -> open http://localhost:3000
```

First login uses `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD`; the account is
flagged `mustChangePassword` and the app forces a new password immediately.

## Production mode

```bash
cd frontend && npm run build    # outputs frontend/dist
cd ../backend && npm run build && npm start
# The backend serves the built SPA and the API on one port (PORT, HOST from .env)
```

## Running the test suite

```bash
cd backend && npm test
```

The suite is self-contained: it starts a dedicated embedded PostgreSQL on
port 54330, applies migrations, seeds test fixtures, runs all tests and stops
the database. It requires no running dev server and does not touch the dev
database.

## PART 05 (Accounting) notes

- No extra steps: the accounting engine arrives with migration
  `20261218100000_part05_accounting` (applied by `npm run db:migrate`) and is
  seeded by the **standard** `npm run db:seed` — the chart-of-accounts
  template, posting rules, cost centers, cash/bank accounts, the `JOURNAL`/`JE`
  and `REMITTANCE`/`REM` sequences, the 18 `accounting.*` permissions and the
  ACCOUNTANT system role are all idempotent upserts (re-running the seed
  creates nothing new).
- Accounting behavior is configured in Settings → Accounting (the `accounting`
  settings module: posting-date policy, auto-post flags, rounding, lock
  policy) — editable with the `accounting.settings.manage` permission.
- Before posting journals, create at least one fiscal year (Accounting →
  Fiscal Periods); postings resolve their fiscal period from the posting date.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `P1001 Can't reach database server` | Database not started (`npm run db:start`) or wrong `DATABASE_URL` |
| initdb: "directory exists but not empty" | `.pgdata/pg` belongs to another cluster — stop the DB, remove `.pgdata/`, run `db:start` again (dev data only) |
| 401 on every request after restart | Refresh cookie expired — sign in again |
| Vitest "No test files found" | Run via `npm test` (uses `tests/db-manager.mjs`); do not add npm `workspaces` back to the root package.json (see ARCHITECTURE.md §3.2) |
