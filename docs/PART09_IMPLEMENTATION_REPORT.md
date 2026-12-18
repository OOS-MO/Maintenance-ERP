# PART 09 Implementation Report — Stock Transfers, Stock Counts and Adjustments (v0.9.0)

## Scope delivered

Two new inventory document types, both built on the PART 07 stock core
(`inventory/stock.ts` - `lockStock` / `moveStock` / `getBalance`) and the
PART 05 accounting engine (`postFinance` / `reverseFinance` only, idempotency
keys, no direct journal writes):

1. **Stock transfers** — move stock between two ACTIVE, distinct warehouses
   of the same company. DRAFT -> POSTED -> REVERSED.
2. **Stock counts** — physical inventory per warehouse. DRAFT -> POSTED
   (-> REVERSED), with the net value difference posted to the GL.

## Accounting design

- **Transfers post NO journal entries.** The stock leaves the source at the
  current moving weighted average and arrives at the destination at the same
  value (`TRANSFER_OUT` / `TRANSFER_IN` movements). The company still owns
  the stock; only its location changes, so the total stock value and the
  1400 ledger are untouched.
- **Counts post the NET difference** (surplus value - shortage value) as one
  journal entry per document:
  - net surplus -> new posting rule **`INVENTORY_ADJUST`**:
    Dr Inventory 1400 / Cr stock-adjustment expense (seeded template, the
    account resolved at posting time from the setting via the EXPENSE role);
  - net shortage -> existing **`INVENTORY_ISSUE`** rule:
    Dr stock-adjustment expense / Cr Inventory 1400 (`expenseByCode`).
  - net zero -> no journal (a verification count that matches the system).
- The stock-adjustment expense account is the new inventory setting
  **`stockAdjust.defaultAccountCode`** (default `5390`), validated as
  ACTIVE + postable + EXPENSE. The schema key has a zod default so tenants
  seeded before PART 09 keep parsing.
- Valuation rules per count line: surplus in at the entered unit cost or,
  when absent, the current average (`UNIT_COST_REQUIRED` when there is no
  stock to average from); shortage out at the current average, taking the
  full remaining value when the shelf is counted to zero (no residue) -
  the same `lineCost` rule as stock issues.
- Standing invariant re-asserted by the tests after every step:
  **stock valuation = Inventory 1400 ledger balance.**

## Controls

- **Four-eyes on posting** both documents: the poster must differ from the
  creator (`409 FOUR_EYES_VIOLATION`) - transfers and counts have no
  separate approval state, so the segregation of duties is enforced at post.
- **Reversal guards**: transfers only while the destination still holds the
  transferred quantity, counts only while the surplus stock is still on hand
  (`409 INSUFFICIENT_STOCK_TO_REVERSE`); reason required on every reversal;
  journals mirrored through `reverseFinance`.
- **RBAC**: new permissions `inventory.transfers.create|post|reverse` and
  `inventory.counts.create|post|reverse`. INVENTORY_MANAGER gets all;
  STOREKEEPER gets create/post (posting still needs a second user);
  viewing goes through the existing `inventory.transactions.view`.
- **Tenant isolation**: every query filters `tenantId` (cross-tenant 404s
  covered by tests). Document locks `transfer:<id>` / `count:<id>` +
  `lockStock` per (item, warehouse) in sorted order.
- Full audit trail: `STOCK_TRANSFER_CREATED/UPDATED/POSTED/REVERSED`,
  `STOCK_COUNT_CREATED/UPDATED/POSTED/REVERSED`.

## Database (additive migration `20261222000000_part09_stock_transfers_counts`)

- New tables `StockTransfer` / `StockTransferLine` (line unit cost and value
  captured at posting) and `StockCount` / `StockCountLine` (counted, system,
  diff, unit cost, signed diff value).
- Enum additions: `StockMovementType` += `TRANSFER_OUT`, `TRANSFER_IN`,
  `TRANSFER_OUT_REVERSAL`, `TRANSFER_IN_REVERSAL`; `JournalSourceType` +=
  `STOCK_COUNT`.
- Generated the PART 07 way (clean embedded DB -> `prisma migrate deploy` ->
  `prisma migrate diff --from-url ... --to-schema-datamodel ... --script`).

## API

- `GET/POST /api/inventory/transfers`, `GET/PATCH /api/inventory/transfers/:id`,
  `POST /api/inventory/transfers/:id/post|reverse`
- `GET/POST /api/inventory/counts`, `GET/PATCH /api/inventory/counts/:id`,
  `POST /api/inventory/counts/:id/post|reverse`
- Sequences: `STOCK_TRANSFER` -> `TRF-#####`, `STOCK_COUNT` -> `CNT-#####`
  (yearly, 5 digits). Lists return `{ items, total, page, limit }` with
  `Decimal.toString()` money.
- Movement ledger filters extended: movement types TRANSFER_*, document
  types STOCK_TRANSFER / STOCK_COUNT / SUPPLIER_BILL.

## Frontend

- `/inventory/transfers` and `/inventory/counts` pages (Inventory sidebar
  group): draft editors, post / reverse actions, reversal reason dialog,
  journal links, and the count breakdown (counted / system / diff /
  unit cost / value).

## Tests

- `tests/inventory-transfers.test.ts` (7) and `tests/inventory-counts.test.ts`
  (11): posting flows and weighted-average values, four-eyes, insufficient
  stock on post and on reverse, entered-cost surplus, counted-to-zero full
  value, zero-diff count without journal, settings account override,
  validation errors, RBAC (storekeeper create/post only), cross-tenant
  isolation, valuation = 1400 ledger.
- Test world (`tests/inventory-helpers.ts`): second warehouse, second
  storekeeper for four-eyes posts, new permission grants.
- **Full suite: 46 files / 418 tests green** (was 44 / 400). Backend
  `tsc --noEmit` clean, frontend `tsc --noEmit` + `vite build` clean.

## Known limitations

- Transfers have no in-transit state: the stock is available at the
  destination the moment the transfer is posted.
- Counts value surplus strictly at the entered cost or the current average;
  there is no back-dated re-costing.
- Transfers and counts post at the moment of posting, not at document date,
  for stock balances (movement rows carry the document date; the balance is
  current) - same convention as receipts and issues.
- Count journals net surplus and shortage of the same document into one
  entry (one journal id per document); per-line detail lives in the
  movement ledger and `StockCountLine`.
