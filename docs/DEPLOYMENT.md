# DEPLOYMENT — OOS Maintenance ERP

_Part 13 (Hardening). Quick, reproducible deployments with Docker; the
manual (bare-metal) procedure stays in `docs/DEPLOYMENT_GUIDE.md` and
`docs/INSTALLATION.md`._

## 1. Docker Compose (recommended)

```bash
git clone <repo> && cd Maintenance-ERP
cp .env.example .env
# edit .env - at minimum:
#   POSTGRES_PASSWORD   strong password for the database user
#   JWT_ACCESS_SECRET   long random string (openssl rand -base64 48)
#   SEED_ADMIN_EMAIL    initial administrator login
#   SEED_ADMIN_PASSWORD strong one-time password (forced change on first login)
docker compose up -d --build
```

The stack:

| Service | What it does |
|---|---|
| `db` | PostgreSQL 16 (named volume `pgdata`), health-checked, **not** published to the host by default |
| `app` | Builds from `Dockerfile` (multi-stage: vite build → tsc build → node:20-slim runtime). On every start: `prisma migrate deploy` → idempotent seed → `node dist/index.js`. Serves the API and the built SPA on one port (`APP_PORT`, default 8080). Uploads persist in the `uploads` volume. |

Verify: `docker compose ps` (both healthy) and
`curl http://localhost:8080/api/health`, then sign in with the seed
administrator (you are asked to change the password immediately).

### Environment variables (all read at boot — `backend/src/config/env.ts`)

| Variable | Required | Notes |
|---|---|---|
| `DATABASE_URL` | yes | compose sets it from the `db` service; standalone: `postgresql://user:pass@host:5432/oos_erp?schema=public` |
| `JWT_ACCESS_SECRET` | yes | ≥ 16 chars, unique per environment |
| `JWT_REFRESH_TTL_DAYS` | no | default 7 |
| `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` | on first seed | the seed refuses to run without them (except in the isolated test environment); the admin must change the password at first login |
| `HOST` / `PORT` | no | container defaults `0.0.0.0` / `4000` |
| `CORS_ORIGINS` | no | comma-separated; leave empty behind the same-origin reverse proxy |
| `LOG_LEVEL` | no | `info` default |
| `UPLOAD_DIR` / `MAX_UPLOAD_MB` | no | `/app/uploads` / `2` in the container |
| `RATE_LIMIT_DISABLED` | no | set only for load tests |
| `NOTIFY_EMAIL_API_URL` + `NOTIFY_EMAIL_API_KEY` | no | real email gateway; absent → FAKE provider (see `docs/PART12_IMPLEMENTATION_REPORT.md`) |
| `NOTIFY_SMS_API_URL` + `_KEY`, `NOTIFY_WHATSAPP_API_URL` + `_KEY` | no | same pattern for SMS / WhatsApp |
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB`, `APP_PORT` | compose only | database container credentials and the published app port |

Secrets live in the environment / secret manager — never in the repo,
never in the database.

## 2. Migrations & seed

- **Migrations**: `database/migrations/` applied with
  `prisma migrate deploy` (idempotent, forward-only; the container runs
  it before every start). Generate new migrations only the documented
  way (clean DB → diff), as in every PART report.
- **Seed**: `database/seeds/seed.ts` (re-exported from
  `backend/src/seed.ts`) — idempotent upserts: permission catalog,
  system roles, posting-rule templates (PENDING_POLICY placeholders
  upgraded only), settings, sequences, CoA, notification templates.
  Safe to run on every boot; it never overwrites owner edits.
- The seed administrator is created **only when none exists**; existing
  credentials and sessions are never touched.

## 3. Backups

See `docs/BACKUP_RESTORE.md`:

```powershell
.\scripts\backup.ps1            # pg_dump -> ./backups (prunes old dumps)
.\scripts\restore-test.ps1     # full restore + migrate + seed-idempotency proof
```

The uploaded files (`uploads` volume) are NOT part of the database —
back up the volume alongside. With compose, dump the `db` service:
`docker compose exec db pg_dump -U $env:POSTGRES_USER -Fc oos_erp > backup.dump`.

## 4. Updates

```bash
git pull
docker compose up -d --build     # migrate deploy + seed run on start
docker compose ps                # wait for healthy
```

Downgrades are unsupported (migrations are forward-only). Take a backup
before updating: `.\scripts\backup.ps1`.

## 5. Production hardening checklist

- Put TLS in front (nginx/Caddy/traefik) and keep `CORS_ORIGINS` empty
  for same-origin; never expose the database port.
- Restrict the compose network / security groups to the app port only.
- Set a strong `POSTGRES_PASSWORD`; rotate `JWT_ACCESS_SECRET` per
  environment (rotating it invalidates all sessions).
- Schedule `backup.ps1` daily and `restore-test.ps1` weekly (Task
  Scheduler / cron).
- Consider Postgres row-level security as defense-in-depth for tenant
  isolation and upload allow-listing — open items in
  `docs/SECURITY_REVIEW.md`.
- Secrets scan of this repository + full history: **clean**
  (`docs/SECURITY_REVIEW.md` §6 has the findings and the patterns).
