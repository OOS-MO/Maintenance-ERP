# PART 07 - Inventory Transactions: Implementation Report

Version 0.7.0. Builds on PART 04/05/06 (complete, 40 files / 361 tests). Scope from `docs/IMPLEMENTATION_ROADMAP.md`: goods receipts, stock issues, valuation, COGS. No git commit was made.

## 1. What was built

**Goods receipts (GRN)** record stock coming in from a supplier or as contributed/opening stock. Posting is `Dr Inventory 1400 (subtotal) + Dr Input VAT 1300 / Cr Accounts Payable 2110` through `postFinance` with idempotency key `STOCK_RECEIPT:StockReceipt:<id>:POST`. A supplier receipt creates a PART 06 `SupplierOpenItem` (`originType = STOCK_RECEIPT`) that supplier payments settle FIFO (together with supplier bills) or explicitly; payment reversal restores the receipt balance; the supplier statement lists goods receipts as `GOODS_RECEIPT`.

**Stock issues** move stock out of a warehouse: `WORK_ORDER` / `TECHNICIAN` parts consumption posts `INVENTORY_COGS` (Dr 5100 / Cr 1400) at the moving weighted average; `INTERNAL_USE` / `WRITE_OFF` post `INVENTORY_ISSUE` (Dr operating expense 5390 or `expenseAccountCode` / Cr 1400).

**Valuation** is a moving weighted average per (item, warehouse) in `StockBalance`, fed by an immutable `InventoryMovement` ledger (signed qty/value, balance after, movement type). Issuing the whole remaining quantity takes the full remaining value, so no rounding residue accumulates. Concurrency is serialised with `lockTenantKey` per item/warehouse and per document; insufficient stock fails with 409 `INSUFFICIENT_STOCK` before anything is written.

**Lifecycle:** DRAFT -> (PENDING_APPROVAL -> APPROVED when approval applies) -> POSTED -> REVERSED, four-eyes approval (`FOUR_EYES_VIOLATION`), reversal with a mandatory reason. Receipt reversal is blocked while supplier payments exist (`RECEIPT_HAS_PAYMENTS`) or the stock was already issued (`INSUFFICIENT_STOCK_TO_REVERSE`). Issue reversal is a goods return at the issued cost.

**Reports:** balances (low-stock filter), movement ledger, valuation (by warehouse, category, item), item stock card. All go through `/api/inventory/...`; the stock value equals the 1400 ledger balance.

**Seed / permissions:** `inventory.transactions.view`, `inventory.receipts.create|approve|post|reverse`, `inventory.issues.create|approve|post|reverse`, `inventory.valuation.view`, `inventory.settings.manage`; system roles INVENTORY_MANAGER and STOREKEEPER; ACCOUNTANT view grants; sequences GRN / ISS; PART 05 placeholders `INVENTORY_RECEIPT`, `INVENTORY_ISSUE`, `INVENTORY_COGS` upgraded from PENDING_POLICY to ACTIVE; inventory settings module (approval thresholds, valuation method, `openingCreditAccount`). `requireAnyPermission` decorator lets storekeepers read items / categories / UoMs / warehouses with `inventory.transactions.view`.

**Frontend:** `frontend/src/pages/inventory/` - Goods Receipts, Stock Issues, Stock Levels & Valuation (balances / movement ledger / valuation tabs), "Inventory" sidebar group, routes `/inventory/receipts`, `/inventory/issues`, `/inventory/stock`. English UI, reuses `components/finance.tsx`.

**Docs:** `docs/INVENTORY_RULES.md` (rules, lifecycle, valuation, reversal, permissions, limitations), this report, CHANGELOG 0.7.0, roadmap updated.

## 2. Tests

| File | Covers |
|---|---|
| `tests/inventory-receipts.test.ts` | posting lines (1400/1300/2110), supplier open item, weighted average after two receipts, contributed stock (Cr 3100), duplicate supplier reference, payment FIFO settlement + reversal, receipt reversal and blocked reversal, four-eyes approval, RBAC, cross-tenant isolation, posting rules ACTIVE, valuation = 1400 ledger |
| `tests/inventory-issues.test.ts` | COGS at weighted average, write-off (reason required, 5390), internal use to a specific expense account, work-order validation, insufficient stock without side effects, residue-free full-quantity issue, issue reversal, approval threshold, storekeeper/viewer RBAC, balances / movements / valuation agreement |
| `tests/inventory-helpers.ts` | isolated inventory world per file (tenant, roles, users, warehouse, items) |

Result: **383 tests in 42 files passing (361 previous + 22 new inventory tests in inventory-receipts.test.ts and inventory-issues.test.ts); backend tsc clean**. All other 40 PART 04/05/06 test files keep passing. Frontend `tsc -p tsconfig.app.json` and `vite build` are clean; backend `tsc` is clean.

During test development one infrastructure finding: the auth layer caches a user's permissions for 30 s, so a role grant made after the user's first request is not visible immediately. The test helper now calls `invalidatePermissionsFor()` after granting (production behaviour unchanged - role edits by administrators are expected to take effect within the cache TTL).

## 3. Files changed

| Area | Files |
|---|---|
| Schema / migration | `database/schema/schema.prisma` (PART 07 models, Tenant relations, `JournalSourceType` values), `database/migrations/20261220000000_part07_inventory/migration.sql` (new tables/enums only; previous migrations untouched) |
| Backend new | `backend/src/inventory-seed.ts`, `backend/src/modules/inventory/stock.ts`, `receipts.ts`, `issues.ts`, `stock-reports.ts` |
| Backend modified | `modules/inventory/routes.ts` (registers the new route modules; master-data GETs accept `transactions.view`), `modules/finance/common.ts` (roles INVENTORY/COGS, source types STOCK_RECEIPT/STOCK_ISSUE, `roleCodes` override), `modules/finance/payments.ts` (STOCK_RECEIPT open items in FIFO/apply/reverse), `modules/finance/reports.ts` (statement), `services/settings.ts`, `seed.ts`, `plugins/auth.ts` + `types.ts` (`requireAnyPermission`) |
| Tests | `backend/tests/inventory-helpers.ts`, `inventory-receipts.test.ts`, `inventory-issues.test.ts` |
| Frontend | `pages/inventory/GoodsReceiptsPage.tsx`, `GoodsIssuesPage.tsx`, `StockBalancesPage.tsx`, `App.tsx`, `components/Layout.tsx` |
| Docs | `docs/INVENTORY_RULES.md`, `docs/PART07_IMPLEMENTATION_REPORT.md`, `docs/CHANGELOG.md`, `docs/IMPLEMENTATION_ROADMAP.md` |

Scratch scripts (`_notes/gen_migration.mjs`, `_notes/part07_schema_patch.py`, progress notes, run logs) stay in the git-ignored `_notes/`.

## 4. Known limitations

- Only the moving weighted average; FIFO and specific identification are not implemented.
- No stock transfers between warehouses, stock counts / adjustments or back-dated re-costing; corrections are issue + receipt reversals.
- Supplier-bill `PARTS` lines still post to the expense account (5390); buy spare parts through goods receipts to capitalise them.
- A goods receipt cannot be reversed once any of its stock was issued, or once supplier payments exist; reverse the issues / payments first.
- Posting of a receipt does not link to a PART 06 supplier bill (the bill and the GRN are independent AP documents; both settle from Payments).
- Approval settings are simple thresholds per document family; no per-user limits.
- No stock reports by cost centre / work order yet (technician and work order ids are stored on issues and movements for later analysis).
