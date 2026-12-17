# OOS Maintenance ERP

Enterprise Maintenance Management & Financial ERP for the **Gouna Maintenance Project (Egypt)**.

**Product owner:** OOS · **Version:** 0.5.0 (PART 05 – Accounting Engine) · **Base currency:** EGP

---

## What is implemented (PARTs 01–05)

| Module | Status |
|---|---|
| Authentication (JWT access + rotating hashed refresh sessions, lockout) | ✔ |
| Role-Based Access Control with server-side permission enforcement | ✔ |
| Users management (CRUD, soft delete, admin password reset, guards) | ✔ |
| Roles & permissions management (system-role protection) | ✔ |
| Centralized Settings (company, branding, currency, tax, payments, security) | ✔ |
| Document numbering (atomic, gap-free, configurable, periodic reset) | ✔ |
| Audit trail (immutable, filterable, with before/after snapshots) | ✔ |
| Secure file uploads (local-disk driver, S3-ready interface) | ✔ |
| Master data (customers, properties, technicians, suppliers, services, inventory) | ✔ |
| Operations (service requests, inspections, work orders, scheduling, execution, verification) | ✔ |
| Commercial (service prices, pricing rules, inspection fees, quotations, approval workflow) | ✔ |
| **Accounting engine (PART 05)**: chart of accounts, journals, fiscal periods & closing, ledgers, technician cash clearing + remittances, financial reports (TB/IS/BS/CF + CSV) | ✔ |
| Accounting dashboard & event queue (auto-posting of fee collections, rewards, remittances) | ✔ |
| ACCOUNTANT role + 18 accounting permissions | ✔ |
| Dashboard with live KPIs | ✔ |

Coming in the approved PART sequence: 06 finance documents (invoicing, receipts, payments, supplier bills) on top of the accounting engine → 07 inventory movements & COGS → integrations (see `docs/PHASE_COMPLETION_REPORTS.md`).

## Stack

- **Frontend:** React 19 + TypeScript + Vite + Tailwind CSS v4
- **Backend:** Node.js + Fastify 5 + TypeScript
- **Database:** PostgreSQL (Prisma ORM, migrations + seeds)
- **Architecture:** Modular Monolith (tenant-ready design)

## Quick start (development)

Prerequisites: Node.js ≥ 20. PostgreSQL is REQUIRED.
In the reference sandbox an **embedded PostgreSQL** (real PG binaries, user space)
is used because no root access exists — `npm run db:start` manages it.
Production uses a standard PostgreSQL server.

```bash
# 1. Install dependencies (backend and frontend)
cd backend  && npm install && cd ..
cd frontend && npm install && cd ..

# 2. Configure environment
cp .env.example .env        # then edit values (JWT secret, DB URL)

# 3. Start the database (embedded PG for the sandbox dev environment)
npm run db:start            # creates .pgdata/ cluster on 127.0.0.1:54329

# 4. Migrate + seed
npm run db:migrate
npm run db:seed             # default tenant, roles, permissions, settings, admin

# 5. Run the app
npm run dev:backend         # Fastify API on 127.0.0.1:4000
npm run dev:frontend        # Vite dev server + proxy on 0.0.0.0:3000
```

Sign in with the seeded administrator (`SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD`
from `.env`; you will be forced to change the password on first login).

## Testing

```bash
npm test        # full backend suite: starts a DEDICATED embedded PostgreSQL,
                # applies migrations, seeds, runs 316 tests, stops the database
```

See `docs/TEST_REPORT.md` for results.

## Project layout

```
oos-maintenance-erp/
├── backend/          Fastify API (src/modules/<domain>/routes.ts)
├── frontend/         React SPA (src/pages/)
├── database/
│   ├── schema/       schema.prisma
│   ├── migrations/   SQL migrations
│   └── seeds/        idempotent seed scripts
├── docs/             architecture, API, security, test reports, …
├── scripts/          dev database lifecycle (embedded PostgreSQL)
└── deployment/       production deployment guide assets
```

## Documentation

All required documents live in `docs/` (see `docs/ARCHITECTURE.md`,
`docs/API_DOCUMENTATION.md`, `docs/SECURITY.md`, `docs/INSTALLATION.md`, …).
