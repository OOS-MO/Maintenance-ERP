# PART 11 Implementation Report — BI Dashboards and CSV Exports (v0.11.0)

## Scope delivered

- Endpoints under **`/api/bi/*`** with the new **`bi.view`** permission and
  the **BI_VIEWER** system role (seeded idempotently; SUPER_ADMIN gets the
  permission through the global catalog).
- Four dashboards, each period-filtered (`from`/`to`) and tenant-scoped,
  reading **posted data only**:
  - **operations** - jobs by status / priority (created in period; filters
    priority / status / category), completions, and the SLA-overdue list
    (active work orders - not DRAFT / pending approval / completed /
    verified / closed / cancelled - whose planned completion date has
    passed, with days overdue).
  - **finance** - revenue = non-informational line totals of issued (or
    partially paid / paid) invoices in the period; cash in = posted
    customer receipts; cash out = posted payments; AR / AP ageing
    (CURRENT, 1-30, 31-60, 61-90, 90+) from OPEN open items, reusing the
    PART 06 `agingBucket` helper.
  - **inventory** - current stock value by warehouse; low-stock list
    (below reorder level or minimum); issue volume (count, value, by
    warehouse and document type) from the immutable movement ledger.
  - **technicians** - per technician: completed jobs (as primary
    technician), labour hours + cost (PART 08 labour entries), parts cost
    (POSTED TECHNICIAN issues + WORK_ORDER issues of their primary jobs)
    and revenue (issued invoices linked to their jobs), with totals.
- **CSV export** twin endpoints (`/api/bi/<section>/export`) with the same
  filters, served as `text/csv` attachments (same helper style as the
  PART 08 work-order-costing report).
- **Frontend** `/bi`: tabbed page (period picker, KPI cards, pure-CSS bar
  charts - deliberately no new chart dependency), low-stock and
  SLA-overdue tables, technician performance table with totals, and a
  CSV download button per tab (authenticated fetch -> blob download,
  with the shared 401-refresh retry). Route + sidebar entry gated on
  `bi.view`.

## Design notes

- Read-only module: no business writes, no accounting posts; reuses the
  wire conventions (`Decimal.toString()` -> 2dp money strings via a local
  `m2` helper, `toWire` serialization).
- "Jobs by status/priority" counts work orders **created in the period**
  grouped by their CURRENT status/priority; completions and overdue are
  computed from the completion / planned-completion dates. This keeps
  every number derivable from posted / current data without snapshots.
- Technician parts cost includes both direct TECHNICIAN issues and
  WORK_ORDER issues of jobs where the technician is primary - both are
  POSTED-only. Revenue excludes informational invoice lines (PART 08
  convention).
- The seed adds `bi.view` to the global permission catalog (ALL_PERMISSIONS)
  so SUPER_ADMIN receives it; the ADMIN baseline is deliberately
  unchanged (BI visibility is an explicit role assignment).

## Files added / changed

- `backend/src/modules/bi/routes.ts` (new), `backend/src/bi-seed.ts` (new)
- `backend/src/app.ts` (register `/api/bi`), `backend/src/seed.ts`
  (catalog + seedBi call)
- `frontend/src/pages/BiPage.tsx` (new), `frontend/src/App.tsx`,
  `frontend/src/components/Layout.tsx`, `frontend/src/api/client.ts`
  (`authHeaders()` for raw downloads)
- `backend/tests/bi.test.ts` (new, 7 tests)
- docs: `CHANGELOG.md` 0.11.0, `IMPLEMENTATION_ROADMAP.md`, this report

## Tests

- `tests/bi.test.ts`: exact-number fixtures across all four sections -
  including that DRAFT documents, informational lines, out-of-period rows
  and settled open items are excluded; priority filter narrows
  aggregations; CSV export content and headers; RBAC (403 with full
  inventory access but no `bi.view`; a BI-only viewer gets 200);
  cross-tenant isolation (another tenant's BI viewer sees zeros and no
  jobs).
- **Full suite: 48 files / 432 tests green** (was 47 / 425). Backend
  `tsc --noEmit` clean; frontend `tsc --noEmit` + `vite build` clean.

## Known limitations

- No snapshot / trend storage: figures are computed on the fly, so
  historical dashboards reflect the CURRENT status of period documents
  (e.g. a job created in the period that was later completed counts as
  COMPLETED in "jobs by status").
- Ageing is always "as of today" (the open items are live), independent
  of the selected period.
- Technician "jobs" uses the primary technician only (multi-technician
  assignments are not split per head).
- No scheduler / caching: dashboards recompute per request; fine for the
  current data volumes, a materialized cache can be added later.
