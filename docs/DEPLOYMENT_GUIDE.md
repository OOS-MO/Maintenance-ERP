# DEPLOYMENT GUIDE — OOS Maintenance ERP

_Part 01 (Foundation)._

## Requirements

- Node.js ≥ 20, PostgreSQL ≥ 14 server (system package, Docker or managed
  cloud PostgreSQL), reverse proxy with TLS (nginx/Caddy) in front.
- The embedded PostgreSQL used in the reference sandbox is a **development
  convenience only** — production uses a standard PostgreSQL server.

## Build

```bash
# frontend
cd frontend && npm install && npm run build      # -> frontend/dist

# backend
cd ../backend && npm install && npm run build    # -> backend/dist (tsc)
```

## Configure

- Set environment variables (or a `.env` file next to `backend/`):

| Variable | Production guidance |
|---|---|
| `DATABASE_URL` | Your PostgreSQL server (secrets via environment/secret manager, not committed) |
| `JWT_ACCESS_SECRET` | Long random string; rotate by restarting with a new value after revoking sessions |
| `PORT` / `HOST` | e.g. `3000` / `0.0.0.0` — single origin serves SPA + API |
| `CORS_ORIGINS` | Leave empty for same-origin deployments |
| `NODE_ENV` | `production` (enables `Secure` refresh cookies) |
| `UPLOAD_DIR` | Persistent volume for the local-disk storage driver |
| `MAX_UPLOAD_MB` | Default 2 |

- Apply database migrations: `npx prisma migrate deploy` (from `backend/`).
- Seed on first install only: `npm run seed` — creates the default tenant,
  permission catalog, system roles, the initial administrator and settings.

## Run

```bash
NODE_ENV=production node dist/index.js
```

The process serves the API (`/api`), uploaded files (`/uploads`) and the built
SPA (with a fallback to `index.html` for client routes) on one port.

## Operational notes

- **Backups (tested in PART 06):** `pg_dump` for the database + the uploads
  directory. Restore = create DB, `prisma migrate deploy`, restore dump,
  restore uploads, start process. A built-in Backup/Restore UI ships with
  PART 06.
- **Reverse proxy:** forward HTTPS → `127.0.0.1:3000`, keep
  `X-Forwarded-For` (the app sets `trustProxy`).
- **Updates:** pull, `npm install` in both packages, `prisma migrate deploy`,
  rebuild, restart. Migrations are reviewable SQL in `database/migrations/`.
- **Never ship secrets:** `.env` and real credentials must never be packaged
  into the delivery ZIP (Master Instructions §13).
- Docker/systemd samples will be added in PART 06 with the final delivery
  structure (`deployment/`).
