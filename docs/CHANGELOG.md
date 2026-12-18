# CHANGELOG — OOS Maintenance ERP
## 0.13.0 - PART 13: Hardening and deployment (2026-12-18)
### Added
- **Backup scripts** (PowerShell, PostgreSQL client tools):
  `scripts/backup.ps1` (pg_dump custom format into `./backups`,
  non-empty verification, 30-day pruning) and `scripts/restore-test.ps1`
  — restores the latest (or given) dump into a **scratch database**,
  runs `prisma migrate deploy` (must be a no-op), runs the **seed** and
  asserts row counts are **unchanged** (idempotency proof), prints key
  table counts, then drops the scratch database.
  `docs/BACKUP_RESTORE.md` covers both, RPO/RTO notes and the uploads
  caveat.
- **`docs/SECURITY_REVIEW.md`**: structured review with file
  references — auth (JWT + rotating refresh cookies, lockout, login
  rate limit), RBAC (`requirePermission` decorator + cached permission
  sets + system-role baselines), tenant isolation (convention +
  cross-tenant tests; RLS noted as defense-in-depth follow-up),
  validation (zod everywhere, Decimal money, engine-only postings),
  rate limits/headers, secrets handling, uploads, audit trail — plus
  the **secret scan results** (working tree + entire git history,
  patterns: AWS/GitHub/Slack/Stripe/Google keys, PEM blocks,
  credential URLs): **no real secrets found**; only documented
  dev/test-sandbox credentials and placeholders.
- **`docs/USER_GUIDE.md`**: extended with a short per-module reference
  for every part (master data, operations, pricing/quotations, finance
  documents, inventory incl. transfers/counts/FIFO, work-order costing,
  BI dashboards, notifications).
- **`Dockerfile` + `.dockerignore` + `docker-compose.yml`** (app +
  postgres 16): multi-stage build (vite -> tsc -> node:20-slim runtime
  with openssl), migrations + idempotent seed + serve on every start,
  healthchecks for both services, persistent volumes for db + uploads,
  no database port published by default.
- **`docs/DEPLOYMENT.md`**: compose quickstart, the full environment
  variable table (incl. PART 12 notification gateways), migration/seed
  behavior, update procedure, backup integration and a production
  hardening checklist.
- **Deployment fix discovered while containerizing**: the backend build
  (tsconfig incl. tests + the seed entry) emitted a nested
  `dist/backend/src/...` layout, so `npm start` and the static-SPA path
  were broken. New **`backend/tsconfig.build.json`** (src-only,
  `rootDir: ./src`) emits a flat `dist/index.js`; `npm run build` uses
  it, tests no longer ship in the build, and the typecheck command
  (`tsc -p tsconfig.json --noEmit`) is unchanged. `backend/dist/` is
  now gitignored.
- **Final state**: full suite **49 files / 441 tests green**; backend
  `tsc --noEmit` and production build clean; frontend `tsc --noEmit` +
  `vite build` clean. No feature changes in this part.

## 0.12.0 - PART 12: Notifications engine with a fake provider (2026-12-18)
### Added
- **Migration `20261224000000_part12_notifications`** (new tables
  only): `NotificationTemplate` (tenant + code + channel, subject/body
  with `{{placeholders}}`), `NotificationSetting` (per-channel switch +
  default recipient), `Notification` (recipient, channel, rendered
  subject/body, payload, status QUEUED/SENT/FAILED, attempts,
  lastError, source trace) and `NotificationLog` (the FAKE provider's
  delivery log) + enums `NotificationChannel` (EMAIL/SMS/WHATSAPP) and
  `NotificationStatus`.
- **Provider interface** (`modules/notifications/providers.ts`): the
  **FAKE** provider is the default for every channel - it "delivers" by
  writing a `NotificationLog` row and can simulate gateway failures
  with `NOTIFY_FAKE_FAIL=1` (tests / drills). Real providers are generic
  HTTP gateways configured **entirely via environment variables**
  (`NOTIFY_EMAIL_API_URL` + `NOTIFY_EMAIL_API_KEY`, same for
  `_SMS_` / `_WHATSAPP_`) - no secret is ever stored in the database;
  when a channel has no URL configured it falls back to the FAKE
  provider.
- **Queue** (`modules/notifications/queue.ts`): `notifyEvent`
  best-effort enqueue after business postings (rendered at enqueue,
  never throws - a notification problem can never fail the business
  operation); `processQueue` delivers QUEUED + retryable FAILED rows
  with **exponential back-off** (1/2/4 minutes, max 3 attempts), and
  **audits every send** (`NOTIFICATION_SENT` /
  `NOTIFICATION_DELIVERY_FAILED`).
- **Endpoints** (`/api/notifications`, reads `notifications.view`,
  writes `notifications.manage`): queue list + detail with delivery
  logs, manual enqueue, `/:id/retry`, `POST /process`, template CRUD
  and per-channel settings (GET/PUT).
- **Business hooks** (best-effort, after the posting transaction):
  invoice issued -> customer (INVOICE_ISSUED), customer receipt
  posted -> customer (RECEIPT_RECORDED), payment posted -> payee
  (PAYMENT_RECORDED), work-order slot scheduled -> technician
  (WORK_ORDER_SCHEDULED). Recipients: the record's email / phone, else
  the channel's `defaultRecipient` setting.
- **Seed** (`src/notifications-seed.ts`): permissions
  `notifications.view|manage`, NOTIFICATION_MANAGER system role, four
  templates (owner edits never overwritten), channel settings
  (EMAIL on, SMS/WHATSAPP off by default).
- **Tests** (`tests/notifications.test.ts`, 9 tests): template
  seeding, `{{placeholder}}` rendering (missing keys -> empty),
  delivery via the FAKE provider with log + audit rows, failure ->
  back-off window -> retry -> exhaustion (max 3) -> `RETRIES_EXHAUSTED`,
  recovery on a later attempt, retry state rules, end-to-end
  INVOICE_ISSUED hook, RBAC and cross-tenant isolation.

## 0.11.0 - PART 11: BI dashboards and CSV exports (2026-12-18)
### Added
- **BI endpoints** (`modules/bi/routes.ts`, prefix `/api/bi`, permission
  **`bi.view`**, new system role **BI_VIEWER**): read-only aggregations
  over POSTED data, each scoped to a period `from`/`to` (+filters) and
  to the caller's tenant:
  - `GET /api/bi/operations` - jobs by status / priority (created in
    period, priority/status/category filters), completions, and the
    SLA-overdue list (active work orders whose planned completion has
    passed, with days overdue);
  - `GET /api/bi/finance` - revenue (issued-invoice line totals,
    informational lines excluded), cash in / out (posted receipts /
    payments), AR and AP ageing buckets from the open items
    (CURRENT / 1-30 / 31-60 / 61-90 / 90+);
  - `GET /api/bi/inventory` - current stock value by warehouse, the
    low-stock list (below reorder / minimum) and issue volume read
    from the immutable movement ledger (count, value, by warehouse,
    by document type);
  - `GET /api/bi/technicians` - per technician: completed jobs (as
    primary technician), labour hours + cost (PART 08 labour entries),
    parts cost (direct TECHNICIAN issues + WORK_ORDER issues of their
    primary jobs, POSTED only) and revenue (issued invoices linked to
    their jobs), with totals.
- **CSV exports**: `GET /api/bi/{operations|finance|inventory|
  technicians}/export` with the same filters, `text/csv` attachments.
- **Seed** (`src/bi-seed.ts`): `bi.view` permission in the global
  catalog (granted to SUPER_ADMIN) + idempotent BI_VIEWER system role.
- **Frontend**: `/bi` page with tabs (Operations / Finance /
  Inventory / Technicians), period picker, KPI cards, pure-CSS bar
  charts (no new dependency), low-stock and overdue tables, technician
  performance table with totals, and a per-tab CSV download button
  (authenticated fetch -> blob). New `authHeaders()` helper in the API
  client for raw downloads.
- **Tests** (`tests/bi.test.ts`, 7 tests): exact numbers against
  known fixtures across all four sections (draft / informational /
  out-of-period rows excluded), CSV content, RBAC (403 without
  `bi.view`, BI-only viewer allowed) and cross-tenant isolation.

## 0.10.0 - PART 10: FIFO valuation (2026-12-18)
### Added
- **Migration `20261223000000_part10_fifo_valuation`** (new table
  only): `StockLayer` (tenant, item, warehouse, remainingQty,
  remainingValue, unitCost, layerDate, source document trace) with
  layer-lookup and consumption-order indexes.
- **FIFO as a full alternative costing method**: the inventory setting
  `valuation.method` now accepts `WEIGHTED_AVERAGE` (default, unchanged
  behavior) or `FIFO`. Everything still posts through `moveStock` /
  `postFinance`; only the cost derivation changes:
  - every inbound move (receipt, supplier-bill PARTS line, transfer-in,
    goods return, count surplus) writes a `StockLayer` carrying the
    move's value - the balance value always equals the sum of its
    layers;
  - issue / transfer-out / count-shortage costs come from the new
    method-aware `issueCost` (stock.ts): consume the **oldest layers
    first**, whole layers give up their exact remaining value, and a
    full-quantity issue takes the full remaining value (no residue);
  - document-specific reversals (receipt / bill-PARTS, transfer-in,
    count surplus) consume **the layer the document created**, so the
    mirrored journal always matches the stock change; blocked with 409
    `INSUFFICIENT_STOCK_TO_REVERSE` when that layer was already issued;
  - an issue reversal (goods return) creates a NEW layer at the issued
    cost (returned stock is the newest).
- **Method-switch guard**: changing `valuation.method` via
  `PUT /api/settings/inventory` is rejected with 409
  `VALUATION_METHOD_LOCKED` while any stock balance has quantity on
  hand - existing balances and layers are costed under the current
  method and would drift from the 1400 ledger.
- **Tests** (`tests/inventory-fifo.test.ts`, 7 tests): the classic FIFO
  example (10 @ 100 + 10 @ 120 -> issues 500.00 / 1100.00), the
  no-residue full-quantity rule, goods return as a new layer, the
  strict own-layer reversal rule, transfer + count costing under FIFO,
  the method lock, and - after every step - 1400 ledger = stock
  valuation = sum of layers. All existing weighted-average tests are
  untouched and still green (47 files / 425 tests).

## 0.9.0 - PART 09: Stock transfers, stock counts and adjustments (2026-12-18)
### Added
- **Migration `20261222000000_part09_stock_transfers_counts`** (additive
  only): new tables `StockTransfer` (+ `StockTransferLine`) and
  `StockCount` (+ `StockCountLine`), enum values `TRANSFER_OUT /
  TRANSFER_IN / TRANSFER_OUT_REVERSAL / TRANSFER_IN_REVERSAL` on
  `StockMovementType` and `STOCK_COUNT` on `JournalSourceType`.
- **Stock transfers** (`modules/inventory/transfers.ts`,
  `/api/inventory/transfers`): DRAFT -> POSTED -> REVERSED between two
  ACTIVE distinct warehouses. Posting (four-eyes: poster != creator)
  moves each line out of the source at the current moving weighted
  average (`lineCost`) and into the destination at the same value
  (`TRANSFER_OUT` / `TRANSFER_IN` movements through `moveStock`, per
  item+warehouse locks). **No journal entries** - the company still owns
  the stock, only its location changes. Reversal (reason required) moves
  the stock back and is blocked with 409 `INSUFFICIENT_STOCK_TO_REVERSE`
  while the destination no longer holds the transferred quantity.
- **Stock counts** (`modules/inventory/counts.ts`, `/api/inventory/counts`):
  DRAFT -> POSTED (-> REVERSED). The posted difference adjusts stock per
  line: surplus in at the current average or the entered unit cost
  (`UNIT_COST_REQUIRED` when there is nothing to average from), shortage
  out at the current average (full remaining value when the shelf is
  counted to zero - no residue). The **net** value difference posts
  through `postFinance` as one journal entry: net surplus via the new
  `INVENTORY_ADJUST` rule (Dr Inventory 1400 / Cr expense), net shortage
  via `INVENTORY_ISSUE` (Dr expense / Cr 1400), against the new setting
  **`stockAdjust.defaultAccountCode`** (default 5390). Zero-difference
  counts post without a journal. Reversal (reason required) undoes every
  adjustment and mirrors the journal.
- **Seed**: permissions `inventory.transfers.create|post|reverse`,
  `inventory.counts.create|post|reverse` (INVENTORY_MANAGER all,
  STOREKEEPER create/post), sequences TRF / CNT, the `INVENTORY_ADJUST`
  posting-rule template (same idempotent placeholder upgrade as PART 07)
  and the `stockAdjust` inventory settings key.
- **Frontend**: `/inventory/transfers` and `/inventory/counts` pages
  (Inventory group) with draft editors, posting / reversal actions and
  the count diff breakdown (counted / system / diff / unit cost / value).
- **Tests** (`tests/inventory-transfers.test.ts`,
  `tests/inventory-counts.test.ts`, 18 tests): full flows, four-eyes,
  insufficient stock on post and on reverse, entered-cost surplus,
  counted-to-zero full value, zero-diff count without journal, settings
  account override, validation, RBAC (storekeeper create/post only),
  cross-tenant isolation, and 1400 ledger = valuation after every step.

## 0.8.0 - PART 08: Supplier-bill parts capitalisation + work-order costing (2026-12-18)
### Added
- **Migration `20261221100000_part08_supplier_bill_parts`** (new columns
  only): `SupplierBillLine.itemId / warehouseId / quantity / unitCost`
  (nullable; populated for PARTS lines) + index `SupplierBillLine(tenantId,
  itemId)`.
- **Supplier-bill PARTS lines capitalise into inventory**: PARTS lines now
  require `itemId`, `warehouseId` and `quantity`, validate the warehouse
  (ACTIVE) and item (ACTIVE), derive `unitCost = amount / quantity` (4 dp,
  must be positive) and post **Dr Inventory 1400** with the PARTS subtotal
  instead of the expense account, alongside the unchanged SERVICES /
  EXPENSE / OTHER expense lines, Dr Input VAT 1300 / Cr AP 2110. The stock
  moves in through `inventory/stock.ts moveStock` (movement type RECEIPT,
  document type SUPPLIER_BILL, per item+warehouse advisory locks), so the
  valuation report still equals the 1400 ledger. Voiding a posted bill moves
  the stock back out (`RECEIPT_REVERSAL`) and is blocked with 409
  `INSUFFICIENT_STOCK_TO_REVERSE` when the parts are no longer on hand
  (same rule as goods-receipt reversals) and `BILL_HAS_PAYMENTS` when paid.
- **Seed**: the `SUPPLIER_BILL` posting-rule template gained the
  `DEBIT INVENTORY 1400` role line (same INVENTORY role as
  `INVENTORY_RECEIPT`). Tenants whose template still exactly matches the
  PART 06 default are upgraded idempotently; owner-customized templates are
  never overwritten - posting a PARTS bill against a customized template
  without the INVENTORY line fails with a clear `POSTING_RULE_INVALID`
  instead of an unbalanced journal.
- **Frontend**: the supplier-bill editor shows item / warehouse / quantity
  inputs on PARTS lines and the bill detail lists the stock data; PARTS
  lines are labelled "Capitalised into Inventory 1400".
- **Tests** (`tests/finance-bills-parts.test.ts`): mixed-bill journal lines
  (Dr 1400 / Dr 5390 / Dr 1300 / Cr 2110), stock balance + movement row +
  valuation = 1400 ledger, services-only bills unchanged, void restores
  stock, insufficient-stock block, template upgrade + customization guard,
  validation errors, RBAC, cross-tenant isolation.
- **Migration `20261221110000_part08_work_order_costing`** (new table
  only): `WorkOrderLabour` (tenantId, workOrderId, technicianId, workDate,
  hours 8,2, hourlyRate 18,4, amount 14,2, notes, createdBy/updatedBy) with
  tenant/work-order/date/technician indexes.
- **Work-order labour CRUD** (`modules/operations/labour.ts`):
  `GET/POST /api/work-orders/:id/labour`,
  `PATCH/DELETE /api/work-orders/:id/labour/:labourId`
  (writes `work_orders.update`, reads `work_orders.view`).
  `amount = round(hours x hourlyRate, 2)`; hourly rate defaults to the new
  **`labour.defaultHourlyRate` setting** (settings module `labour`, seeded
  `0.00` = not configured, entry then rejected with `HOURLY_RATE_REQUIRED`);
  technician must be ACTIVE; no accounting posting. Full audit trail
  (`WO_LABOUR_*`).
- **Work-order costing (read-only)**:
  `GET /api/work-orders/:id/cost` and
  `GET /api/reports/work-order-costing?from&to&page&limit&format=json|csv`
  (both `work_orders.view`). Per work order: `partsCost` (posted,
  non-reversed stock issues linked via `StockIssue.workOrderId`),
  `labourCost`, `totalCost`, `revenue` (issued invoice lines linked via
  `CustomerInvoice.workOrderId`, informational lines excluded, null when no
  issued invoice exists) and `margin` (null while revenue is null). Report
  rows are period-filtered by the underlying activity dates (labour
  `workDate`, issue `issueDate`, invoice `issueDate`) with grand totals and
  a CSV export.
- **Frontend**: "Costing" tab on the work-order detail page (labour table
  with add/edit/delete, totals cards, posted-issue breakdown) and a
  Work-Order Costing report page (`/operations/costing`, sidebar Operations
  group) with date range, totals and CSV export.
- **Tests** (`tests/work-order-costing.test.ts`): labour CRUD + validation
  (rate defaulting, inactive technician, cancelled work order, cross-WO
  entry patch 404), parts cost counts POSTED issues only and drops on
  reversal, revenue/margin with draft vs issued invoices, report range
  filters + totals + CSV + INVALID_RANGE, RBAC, cross-tenant isolation.

## 0.7.0 - PART 07: Inventory Transactions (Goods Receipts, Stock Issues, Valuation, COGS) (2026-12-18)
### Added
- **Migration `20261220000000_part07_inventory`** (new tables only): enums
  `StockDocStatus`, `StockIssueType`, `StockMovementType`, the
  `JournalSourceType` values `STOCK_RECEIPT` / `STOCK_ISSUE`, and the tables
  `StockReceipt` + `StockReceiptLine`, `StockIssue` + `StockIssueLine`,
  `StockBalance` (moving weighted average per item + warehouse) and
  `InventoryMovement` (immutable stock ledger).
- **Inventory transactions (`src/modules/inventory/`)**: goods receipts
  (`receipts.ts`, GRN) and stock issues (`issues.ts`, WORK_ORDER /
  TECHNICIAN / INTERNAL_USE / WRITE_OFF), stock reports (`stock-reports.ts`:
  balances, movement ledger, valuation, item stock card), valuation engine
  (`stock.ts`: per-item locking, moving weighted average, residue-free
  full-quantity issues). All postings go through `postFinance` /
  `reverseFinance` (rules `INVENTORY_RECEIPT`, `INVENTORY_COGS`,
  `INVENTORY_ISSUE` - PART 05 placeholders upgraded from PENDING_POLICY to
  ACTIVE), idempotency keys, four-eyes approval, reversal with reasons.
- **PART 06 integration**: goods receipts create AP open items
  (`originType = STOCK_RECEIPT`) settled FIFO by supplier payments (or by
  explicit allocations); payment reversal restores the receipt balance;
  supplier statements list goods receipts.
- **Seed / settings**: permissions `inventory.transactions.view`,
  `inventory.receipts.*`, `inventory.issues.*`, `inventory.valuation.view`,
  `inventory.settings.manage`; system roles INVENTORY_MANAGER and
  STOREKEEPER; ACCOUNTANT view grants; sequences GRN / ISS; inventory
  settings module (`receipts`, `issues` approval thresholds, `valuation`,
  `openingCreditAccount`).
- **Auth**: `requireAnyPermission` decorator; items / categories / UoMs /
  warehouses can be read with `inventory.master.read` or
  `inventory.transactions.view` (selectors for storekeepers).
- **Frontend (PART 07)**: Goods Receipts, Stock Issues, Stock Levels &
  Valuation pages under `frontend/src/pages/inventory/`, "Inventory" sidebar
  group, routes `/inventory/receipts`, `/inventory/issues`,
  `/inventory/stock`.
- **Docs**: `docs/INVENTORY_RULES.md`, `docs/PART07_IMPLEMENTATION_REPORT.md`.
- **Tests**: `inventory-receipts`, `inventory-issues` (receipt -> valuation
  -> issue -> COGS, weighted average, residue handling, reversal, approval,
  RBAC, cross-tenant isolation, payments settlement). Full backend suite:
  Full backend suite: 42 files / 383 tests passing (was 40 files / 361); frontend `tsc` + `vite build` clean.
### Fixed
- Test helper: permission grants invalidate the 30 s auth permission cache
  (`invalidatePermissionsFor`) so freshly granted inventory permissions are
  visible immediately.

## 0.6.0 - PART 06: Finance (Invoices, Receipts, Payables, Payments, Expenses) (2026-12-18)
### Added
- **Migration `20261219000000_part06_finance`** (new tables only): customer
  invoices from quotations (`CustomerInvoice` + lines), `CustomerReceipt` +
  `ReceiptAllocation`, `CustomerAdvance`, `CreditNote`, `Refund`,
  `SupplierBill` + lines, `Payment` + `PaymentAllocation`, `Expense`,
  `ExpenseCategory`, plus the finance permission set and document number
  series (INV, RCP, CRN, SB, EXP, REF, PAY).
- **Finance service (`src/modules/finance/`)** on top of the PART 05 engine:
  every document posts through `postFinance`/`reverseFinance` (posting rules
  `INVOICE`, `CUSTOMER_RECEIPT`, `CUSTOMER_RECEIPT_TECHNICIAN`, `CREDIT_NOTE`,
  `REFUND`, `SUPPLIER_BILL`, `PAYMENT`, `EXPENSE` seeded in `finance-seed.ts`).
  FIFO allocation per party with row-level locks, four-eyes approval,
  attachment requirement for supplier bills / expenses, statements, aging,
  finance dashboard, control-account reconciliation, finance settings.
- **Frontend (PART 06)**: Finance Dashboard, Invoices (list + detail with
  print), Receipts, Payments, Supplier Bills, Expenses, Credit Notes &
  Refunds, Finance Reports (aging, reconciliation, statements, settings),
  shared `components/finance.tsx`; sidebar "Finance" group and routes.
- **Tests**: `finance-invoices`, `finance-receipts`, `finance-suppliers`,
  `finance-adjustments-reports` (45 tests). Full backend suite: 361 tests in
  40 files passing; frontend `tsc` + `vite build` clean.
### Fixed (PART 05 ledger scope)
- Ledger movements, trial-balance inputs, cash/bank balances, accounting
  admin reports and finance reconciliation now count `REVERSED` originals as
  well as their reversal entries, so a reversed posting nets to zero in every
  balance report (previously only the reversal side was counted).

## 0.5.0 — PART 05: Accounting Engine (2026-12-18)

### Added
- **Database migration `20261218100000_part05_accounting`** (new tables
  only; previous migrations untouched): 15 new tables — `Account`,
  `FiscalYear`, `FiscalPeriod`, `JournalEntry`, `JournalLine`, `PostingRule`,
  `ExchangeRate`, `CostCenter`, `CostCenterLink`, `AccountingEvent`,
  `CashBankAccount` (the spec's BankAccount + CashAccount unified with a
  CASH|BANK `kind` discriminator — documented decision),
  `TechnicianCashRemittance` + `TechnicianCashRemittanceFee`,
  `CustomerOpenItem`, `SupplierOpenItem`, `TechnicianOpenItem`; additive
  columns `InspectionFee.journalEntryId` and `TechnicianReward.journalEntryId`
  (unique).
- **DB-level defence in depth (all tested)**: CHECK that a POSTED entry
  balances in transaction AND base currency with non-negative totals; CHECK
  line non-negativity + debit XOR credit; TRIGGER `JournalEntry_immutable`
  (POSTED/REVERSED rows reject UPDATE/DELETE; sole sanctioned change =
  status POSTED→REVERSED by the reversal routine); TRIGGER `JournalLine_guard`
  (lines of non-DRAFT entries immutable); TRIGGER `JournalLine_account_check`
  (ACTIVE postable same-tenant accounts only); TRIGGER `Account_change_guard`
  (code/type/parent immutable once journal history exists); TRIGGER
  `FiscalPeriod_no_overlap` / `FiscalYear_no_overlap`; UNIQUE
  `(tenantId, idempotencyKey)` — duplicate posting impossible at the DB level;
  UNIQUE `(tenantId, entryNumber)`, `(tenantId, eventType, sourceId)` on
  events and `reversalOfId` (one reversal per original).
- **Accounting engine (`src/modules/accounting/`)**: posting core
  (engine.ts) with balance validation in transaction + base currency,
  idempotent posting (retries return the existing entry), period control
  (LOCKED rejected; SOFT_CLOSED needs override + reason; opening-balance
  exception), Decimal-only money with HALF_UP 2-dp base rounding, one
  transaction for entry + lines + audit, full/partial reversal engine with
  mirrored lines and a mandatory reason; event handlers per business event;
  CoA, manual journals/drafts, opening balances, fiscal years/periods/
  closing, general ledger + aging + reconciliation, cash & bank accounts,
  technician cash clearing + remittances, financial reports (trial balance,
  income statement, balance sheet, cash flow + CSV), admin (event queue +
  retry, posting rules, exchange rates, accounting settings, dashboard).
- **Business hooks (outbox pattern)**: inspection fee collect/waive/cancel,
  technician reward approval, quotation fee deduction — every `AccountingEvent`
  row is written **in the same transaction** as the business change, then
  processed after commit; failures land in the FAILED queue (retryable),
  never silently dropped.
- **Chart of accounts seeded template** (codes 1000..5450 incl. Technician
  Cash Clearing 1150, AR 1200, AP-Suppliers 2110, Technician Payable 2120,
  Output VAT 2200, Input VAT 1300, Retained Earnings 3200, Inspection Fee
  Revenue 4110, Technician Incentives Expense 5200, FX Gains 4900 / FX
  Losses 5450) — full list in docs/ACCOUNTING_RULES.md §3.
- **Posting rules seeded** incl. `PENDING_POLICY` placeholders:
  `TECHNICIAN_JOB_SHARE` stays disabled by the owner's Q4 decision (events
  queued, nothing posted); PART 06/07 document types registered without code
  paths.
- **Fiscal periods & closing**: calendar-year monthly periods (Q1),
  soft-close / lock / unlock with audit and reopen counter, closing preview,
  year-end close that zeroes P&L into Retained Earnings (3200) via an
  explicitly posted closing entry.
- **Multi-currency journals**: base currency EGP, manual `ExchangeRate`
  table, per-line transaction + base amounts (`Decimal(14,2)`), rates
  `Decimal(18,8)`; non-EGP entries require a supplied or resolvable rate.
- **New RBAC**: 18 accounting permission codes + the **ACCOUNTANT** system role
  (journal create/post/reverse, reports, ledger, cash; no CoA/settings/
  period-lock/opening-balance). ADMIN gets view/post/reports/ledger/cash;
  sensitive permissions stay with SUPER_ADMIN. Seed is upsert-only
  (SUPER_ADMIN reset).
- **Frontend**: 12 accounting pages + the events queue (Dashboard, Chart of
  Accounts, Journal Entries + detail, Create Manual Journal with live
  balancing, Fiscal Periods & Closing, General Ledger, Aging, Cash & Clearing
  incl. remittance recording, Reports with CSV export, Accounting Settings,
  Events Queue), Accounting navigation group, and "Accounting" panels in the
  inspection-fee and incentive detail views.
- **Documentation**: ACCOUNTING_RULES, POSTING_RULES,
  PART05_IMPLEMENTATION_REPORT (+ updated CHANGELOG/DATABASE_CHANGES/
  DATABASE_SCHEMA/ERD/API/SECURITY/BUSINESS_RULES/TEST_REPORT/USER_GUIDE).
- **Tests**: 73 new tests in 5 suites — accounting-engine (20),
  accounting-events (18), accounting-periods (10), accounting-reports (9),
  accounting-security (16). Full suite: **36 files / 316 tests passing**
  (was 31/243 at v0.4.0), including all PART 01–04 suites untouched and green.

### Known limitations (documented, not hidden)
- Cash flow is the **direct method from cash/bank movements only**;
  classification and the indirect presentation arrive with PART 06.
- No VAT lines on inspection-fee postings (the fee document has no tax
  fields — posting an amount would invent one); VAT lines begin with PART 06
  documents.
- Technician settlement (netting incentives against deductions) is PART 06;
  deductions show as "unapplied" in the reconciliation formula.
- Opening AR/AP balances post to control accounts without party detail
  until PART 06 documents exist.
- Q4 (technician job share) remains PENDING_POLICY by the owner's explicit
  decision — enabled later via the documented reversal + repost procedure.

### Browser E2E (PART 05)
- Live-server E2E chain: fee collected by technician → journal posted → clearing balance → remittance → clearing zero → manual opening journal → TB/IS/BS consistent numbers; browser pass (headless Chromium): login → all accounting pages → journal detail → reports, zero console errors (screenshots in docs/screenshots/). Browser smoke against the built SPA (login → accounting
  pages render, journal list/detail/ledger/trial balance present real data);
  full scripted E2E will be re-run in the PART 06 cycle.

## 0.4.0 — PART 04: Services Pricing & Quotations (2026-12-17)

### Added
- **Service Prices (§2)**: immutable price-period rows per service
  (FIXED/RANGE/ON_INSPECTION/NOT_PRICED, warranty days, effective
  period); editing closes the old cycle and inserts a new row in one
  transaction (partial unique index: one ACTIVE price per service);
  concurrent publication serialized by an advisory lock;
  `GET /api/pricing/price-list` + bilingual printable view.
- **Inspection Fees (§3)**: INF-numbered fees with PENDING → COLLECTED →
  DEDUCTED/WAIVED/CANCELLED lifecycle, per-service/category/default
  amounts (Settings → Pricing), one-active-fee-per-request partial
  unique index, one-time quotation deduction (advisory lock + unique
  `deductedInQuotationId`), auto-deduction lines exempt from the
  discount cap.
- **Pricing Rules Engine (§6)**: pure deterministic evaluator with four
  rule types (PRIORITY_SURCHARGE, TIME_WINDOW_SURCHARGE,
  CATEGORY_MULTIPLIER, CUSTOMER_SURCHARGE), PERCENT/FIXED adjustments,
  SUM/MAX stacking, per-rule and global caps, company-timezone
  boundaries; explicit rule rows override the configurable settings
  defaults (Gouna plan: urgent +30 % — configuration, never code);
  stateless `POST /api/pricing/rules/evaluate` preview used by the
  quotation form.
- **Quotations (§7)**: QUO-numbered commercial documents with 10-status
  server-enforced state machine, revision chain (rev n+1 supersedes rev
  n in one advisory-locked transaction), lazy expiry (`validUntil`
  evaluated on read/transition), immutable after SENT, seven line types
  with full `priceSnapshot` provenance (list price, matched rules,
  technician final price within RANGE, out-of-range justification),
  server-computed Decimal(14,2) totals (HALF_UP) — client totals are
  ignored; `internalCost` stored but never printed.
- **Customer decision & conversion (§8)**: human-recorded decisions only
  (channel, contact, reason, evidence file); conversion creates/links a
  work order with `approvalReference`/`quotationId`/`approvedBy`, flips
  the linked request APPROVED_FOR_EXECUTION → CONVERTED_TO_WORK_ORDER,
  duplicate conversion rejected, concurrent double conversion leaves
  exactly one WO.
- **Commercial approval workflow (§10)**: auto handoff of a linked
  request to PENDING_COMMERCIAL_APPROVAL on quotation submit/send;
  customer approval flips it to APPROVED_FOR_EXECUTION; authorized
  zero-charge waiver with mandatory reason; four-eyes principle
  (internal approver ≠ creator when `segregationOfDuties` is on);
  execution gate (no execution without approved quotation) with the
  documented EMERGENCY exception (`executedWithoutApproval` stamp +
  reason + dashboard listing for retroactive closure); supplemental-work
  completion block until an addendum quotation is approved.
- **Commercial dashboard (§11)**: quotation status counts, monthly
  quoted vs converted value, pending decisions, overdue quotations,
  executed-without-approval work orders, inspection-fee collection
  stats, quoted vs realized variance per completed WO.
- **Settings → Pricing**: surcharge defaults (urgent/evening/Friday/
  holiday percents, evening window, holidays list, caps, urgent
  priorities, same-day-only), quotation policy (validity days, auto-send
  threshold, max discount, segregation of duties, rounding, tax display),
  inspection-fee policy, billing gates.
- **New permissions & role**: `pricing.view/manage/rules.manage`,
  `inspection_fees.view/record_collection/waive`,
  `quotations.create/view/update/submit_internal/approve_internal/send/
  customer_decision.record/revise/cancel/convert/export/waive`,
  `commercial_dashboard.view`, and the `COMMERCIAL_OFFICER` role; seed
  catalog is upsert-only for ADMIN (never removes granted permissions).
- **Files**: authenticated downloads (`GET /api/files/:id/content`);
  the public `/uploads` static mount was removed (T4 security fix).
- **Frontend**: Commercial navigation group (Dashboard, Quotations, Price
  List, Pricing Rules, Inspection Fees), quotation form with live rules
  preview + RANGE handling + fee deduction, quotation detail with
  timeline/decision/revise/convert/bilingual print, commercial panels on
  the request and work-order detail pages, pricing tab in Settings.
- **Documentation**: PRICE_LIST_GUIDE, INSPECTION_FEES, PRICING_RULES,
  QUOTATION_RULES, COMMERCIAL_APPROVAL_WORKFLOW (+ updated
  SECURITY/API/ERD/TEST_REPORT).
- **Tests**: 73 new tests — 6 new suites (commercial-rules 21, quotations
  14, pricing 10, part04-security 10, inspection-fees 8,
  part04-integration 6) plus 4 net additions to existing suites; full
  suite 31 files / 243 tests passing.

### Fixed (technical debt from the baseline)
- T1 cross-platform embedded-Postgres testing (no root required),
  T2 seed dependency ordering, T3 UTF-8 initdb locale, T4 authenticated
  file downloads, T5 revoked-session checks on file content, T6
  timezone-aware document-number resets, T7 Prisma client output path
  pinned, T8 dev-db lock file.

### Browser E2E (real Chromium against the Vite SPA)
- Full commercial chain verified end-to-end: customer → property →
  service + price → service request → quotation (urgent +30 % rule
  resolved 250 → 325 EGP server-side) → internal approval → sent →
  customer acceptance → conversion to work order; second pass with a
  request-linked quotation verified the PENDING_COMMERCIAL_APPROVAL →
  APPROVED_FOR_EXECUTION → CONVERTED_TO_WORK_ORDER request chain and
  both linkage directions (WO ↔ QUO panels).
- Found + fixed during E2E: five frontend pages requested
  `GET /api/services?limit=200` against the backend's 100-row page cap
  (400 VALIDATION_ERROR, empty service dropdowns) — now `limit=100`.

## 0.3.0 — PART 03: Operations Management (2026-12-17)

### Added
- **Service Requests (§4)**: inbound issues from 7 sources (PHONE/WHATSAPP/
  FACEBOOK/EMAIL/WEBSITE/WALK_IN/OTHER, manual registration only), SR
  numbering, 10-status review workflow enforced by a server-side transition
  map, rejection/cancellation with mandatory reasons, coordinator
  assignment, property-customer validation, attachments and audit history.
  `PENDING_COMMERCIAL_APPROVAL` is a controlled PART 04 handoff.
- **Inspections (§5)**: INSP numbering, multiple records per request with
  complete history, six results that auto-drive the request status while it
  sits on a review desk, supervisor approval, no costs or commitments.
- **Work Orders (§6)**: WO numbering, conversion from APPROVED requests
  (atomic status flip) or documented standalone creation, duplicate-
  conversion guard with `additionalReason`, 16-status controlled machine
  with per-transition permissions, approval reference recording, closure
  only after completion + VERIFIED, cancellation with reason.
- **Technician Assignment (§7)**: reuses PART 02 technicians, 6-point
  eligibility validation (status/skills/schedule/leave/overlaps/type),
  override only with `assignments.override` + reason, reassignment with
  mandatory reason and full row history, concurrency-safe via a PostgreSQL
  advisory lock.
- **Scheduling & Dispatch (§8)**: day/week calendar, technician calendars,
  unassigned + overdue queues, slots validated against availability in the
  configurable company timezone (`localization.timezone`, default
  Africa/Cairo), overlap prevention with authorized override, append-only
  rescheduling with reasons.
- **Execution Tracking (§9)**: coordinator updates on behalf of the
  technician, execution record per WO, append-only events driving the status
  machine, immutable history (corrections = new CORRECTION events),
  before/during/after photo categories.
- **Completion & Verification (§10)**: configurable per-category checklists
  (seeded defaults, managed API), structured completion report (parts as
  free text only), supervisor verify / reject (mandatory reason returns the
  WO to IN_PROGRESS), CLOSE guarded.
- **Operational Dashboard (§12)**: 14 live KPIs, upcoming schedule, urgent
  requests, overdue jobs, technician workload, recent operational activity —
  real database data only.
- **34 new permissions** across service requests, inspections, work orders,
  assignments, scheduling, execution, verification and the operations
  dashboard; overrides and checklist-template management reserved to
  SUPER_ADMIN.
- `INSPECTION` document sequence, `localization` settings module, operational
  attachment entity types + `category` column.

### Tests
- 7 new suites (67 tests) covering every §18 requirement including
  concurrency conflicts, event immutability and cross-tenant isolation.
  Full suite: **170/170 passing**, 3 consecutive green runs.

### Docs
- PART03_IMPLEMENTATION_REPORT, OPERATIONS_WORKFLOW, SERVICE_REQUEST_RULES,
  WORK_ORDER_RULES, TECHNICIAN_ASSIGNMENT_RULES, SCHEDULING_RULES,
  EXECUTION_AND_VERIFICATION_RULES, DATABASE_CHANGES; API_DOCUMENTATION,
  TEST_REPORT and CHANGELOG updated.

## 0.2.0 — PART 02: Master Data Management (2026-12-17)

### Added
- **Customer management** (§3): INDIVIDUAL/COMPANY types, bilingual names,
  three phones + WhatsApp, automatic CUS numbering, phone normalization,
  duplicate *warnings* (phones are never unique), search/filter/pagination/
  sorting, archiving (no hard delete), attachments, activity history,
  external WhatsApp/Facebook identity fields prepared for future channel
  matching.
- **Property management** (§4): linked to customers (FK), villa/apartment/
  commercial/office/other types, compound/zone/building/unit, coordinates,
  access instructions, automatic PRP numbering, search by property number
  or customer, compound/zone filters, attachments, archiving only
  (operational records can never be orphaned).
- **Technician management** (§5): EMPLOYEE + INDEPENDENT_CONTRACTOR profiles,
  shared skill & service-area catalogs, specialization + secondary skills,
  agreements (draft-editable, non-draft protected), documents/attachments,
  automatic TEC numbering, guarded status transitions
  (ACTIVE/INACTIVE/SUSPENDED/ON_LEAVE/UNAVAILABLE behind
  `technicians.archive`).
- **Availability & leave** (§6): validated weekly working schedules
  (7 ISO weekdays), date-range leave records (5 types), PENDING/APPROVED
  conflict detection, approve/reject/cancel workflow, per-technician
  availability ranges and a cross-technician month calendar endpoint for
  the future Scheduling PART. Approved UNAVAILABLE leaves covering today
  set the technician status (restored on cancel/reject).
- **Incentives & deductions** (§7): 7 record types, non-negative Decimal(14,2)
  amounts, currency validated against settings, type-determined direction
  (explicit direction for OTHER_ADJUSTMENT), DRAFT → PENDING_APPROVAL →
  APPROVED/REJECTED workflow with a dedicated approve permission, approved
  records immutable (correction = new record), optional work-order
  reference prepared for PART 03. No payroll/journal effects.
- **Supplier management** (§8): 4 supplier types, tax registration, payment
  terms, contacts sub-CRUD, automatic SUP numbering, search/filters,
  archiving. No supplier bills/payments.
- **Service catalog** (§9): 5 seeded categories (AC, Plumbing, Electrical,
  Appliances, General Maintenance) + admin-created ones, services with
  bilingual names, estimated duration, required skills (shared skill
  catalog), enable/disable.
- **Inventory master data** (§10): item categories, units of measurement,
  warehouses (seeded MAIN), items with type/category/UOM/min-stock/reorder/
  preferred-supplier links. No stock quantities or movements.
- **26 new RBAC permission codes** enforced server-side; audit coverage for
  every sensitive mutation (creates, updates, archives, approvals, contact
  and attachment changes).
- **Polymorphic attachments** (customer/property/technician) reusing the
  secure upload pipeline; entity history surfaced through the audit viewer
  (now filterable by `entityId`).
- Frontend: 16 responsive master-data pages + grouped navigation
  (Master Data / System), bilingual name display, duplicate-warning flow in
  the customer form, permission-gated actions, loading/empty/error states.
- Automated tests: 55 new PART 02 tests (8 files) — 103/103 total passing,
  deterministic across 3 consecutive full runs, dedicated isolated test DB.

### Changed (security corrections, PART 02 review issues A–D)
- **Seed admin credential** (issue C): no insecure default password remains
  in code; `SEED_ADMIN_PASSWORD` is required (the seed aborts otherwise)
  except in the explicitly isolated test environment. Existing accounts and
  sessions untouched (issue D).
- **Login tenant resolution**: `tenantSlug` (optional) disambiguates emails
  that exist in more than one tenant; single-tenant behavior unchanged.
- **Document numbering terminology** (issue B): docs no longer claim
  "gap-free" allocation — properties are: no duplicates under any
  concurrency, strict monotonic increase; gaps possible on rolled-back
  transactions.
- **Documented table count corrected** (issue A): PART 01 shipped **11**
  Prisma models, not 13 (miscounted join tables); CHANGELOG and phase
  reports corrected.
- Frontend API client: single-flight refresh — concurrent 401 retries
  share one rotation request (prevents a logout race when PART 02 pages
  fire parallel queries at token expiry).

## 0.1.0 — PART 01: Foundation (2026-12-17)

### Added
- Monorepo structure: `frontend/`, `backend/`, `database/{schema,migrations,seeds}`,
  `docs/`, `scripts/`, `deployment/`, `.env.example`, `.gitignore`, `README`.
- PostgreSQL schema (11 business tables — model count corrected in v0.2.0,
  see PART 02 review issue A) with tenant-ready design, FKs, unique
  constraints, indexes, soft deletion, attribution columns; initial migration
  `20261217085217_init`; idempotent seed (tenant, 13 permissions, SUPER_ADMIN +
  ADMIN system roles, initial administrator, default settings, 7 document
  sequences).
- Authentication: JWT access tokens (settings-driven TTL), rotating hashed
  refresh sessions in httpOnly cookies, per-IP login rate limiting,
  per-account lockout, forced first-login password change, session revocation
  on password change/reset, bcrypt hashing, settings-driven password policy.
- RBAC: server-side permission enforcement on every route, permission cache
  with mutation-time invalidation, system-role and last-super-admin guards.
- Users module: paginated search, create (one-time temp password), update,
  soft delete with session revocation, admin password reset, self/last-admin
  guards.
- Roles module: permission catalog listing, CRUD, protected system roles,
  role-in-use protection.
- Settings module: company (bilingual) with logo upload, branding, currency,
  tax, payment methods, security (auth) — all persisted, strictly validated,
  audited; public branding endpoint for the login screen.
- Document numbering: atomic allocation (UPDATE…RETURNING) — unique under
  any concurrency, monotonic; gaps possible on rolled-back transactions
  (terminology corrected in v0.2.0) — configurable prefix/padding/reset
  policy (never/yearly/monthly).
- Audit trail: immutable logs with actor, before/after, IP, user agent for
  auth events, users/roles/settings/numbering mutations and uploads;
  filterable viewer API.
- Secure file uploads: MIME whitelist, size limit, generated storage keys,
  metadata in `stored_files`; public serving under `/uploads`.
- Dashboard: live KPIs (users, roles, sessions, login stats, recent activity).
- Frontend (React 19 + Tailwind v4, ERP-standard light theme): login,
  forced change-password, dashboard, users, roles, settings (4 tabs), audit
  log pages; SPA served same-origin in production.
- Automated test suite: 48 tests across 9 files (auth, lockout, refresh
  rotation, RBAC, users, roles, settings, numbering concurrency, audit,
  uploads) with a self-contained dedicated test database lifecycle.
- Documentation set: README, ARCHITECTURE, DATABASE_SCHEMA, ERD,
  API_DOCUMENTATION, ACCOUNTING_RULES (reserved for PART 04), BUSINESS_RULES,
  SECURITY, INSTALLATION, USER_GUIDE, DEPLOYMENT_GUIDE, CHANGELOG, TEST_REPORT,
  PHASE_COMPLETION_REPORTS.

### Development environment notes
- Sandbox runs a real PostgreSQL in user space (`scripts/dev-db.mjs`) due to
  no root access — documented workaround, production unchanged.
- npm `workspaces` deliberately not used (vitest 3.2 discovery bug, see
  ARCHITECTURE.md §3.2).
