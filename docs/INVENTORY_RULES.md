# PART 07 - Inventory Rules (Goods Receipts, Stock Issues, Valuation, COGS)

(Extended by PART 09: stock transfers and stock counts - sections 1c / 1d. Extended by PART 10: FIFO valuation - section 2b.)

All inventory documents post through the PART 05 accounting engine (`postFinance` / `reverseFinance`). No inventory module writes journal lines directly, so the stock balance sheet value always equals the Inventory (1400) ledger balance.

## 1. Document lifecycle

| Document | Lifecycle | Posting event |
|---|---|---|
| Goods receipt (GRN, supplier) | DRAFT -> (PENDING_APPROVAL -> APPROVED when approval applies) -> POSTED -> REVERSED | `INVENTORY_RECEIPT`: Dr Inventory 1400 (subtotal) / Dr Input VAT 1300 / Cr Accounts Payable 2110 |
| Goods receipt (contributed / opening stock, no supplier) | same | `INVENTORY_RECEIPT`: Dr 1400 / Cr opening account (setting `openingCreditAccount`, default 3100) |
| Supplier-bill PARTS line (PART 08) | follows the bill: DRAFT -> (PENDING_APPROVAL) -> APPROVED -> POSTED -> REVERSED (void) | `SUPPLIER_BILL`: Dr Inventory 1400 (PARTS subtotal) + Dr expense accounts (other lines) + Dr Input VAT 1300 / Cr Accounts Payable 2110 |
| Stock issue - job consumption (WORK_ORDER / TECHNICIAN) | DRAFT -> (PENDING_APPROVAL -> APPROVED) -> POSTED -> REVERSED | `INVENTORY_COGS`: Dr COGS - Parts 5100 / Cr 1400 |
| Stock issue - INTERNAL_USE / WRITE_OFF | same | `INVENTORY_ISSUE`: Dr operating expense (5390 by default, or `expenseAccountCode`) / Cr 1400 |
| Issue reversal (goods return) | POSTED -> REVERSED | mirror of the original at the **issued** cost |
| Stock transfer (PART 09) | DRAFT -> POSTED -> REVERSED | **no journal entry** - the value only changes warehouse |
| Stock count (PART 09) | DRAFT -> POSTED -> REVERSED | net surplus `INVENTORY_ADJUST`: Dr 1400 / Cr expense; net shortage `INVENTORY_ISSUE`: Dr expense / Cr 1400 (setting `stockAdjust.defaultAccountCode`, default 5390) |

A draft can be posted directly when approval is not required. Posted documents are immutable; corrections are reversals. Idempotency keys: `STOCK_RECEIPT:StockReceipt:<id>:POST`, `STOCK_ISSUE:StockIssue:<id>:POST`. Every posting also records an `AccountingEvent` (`INVENTORY_RECEIPT`, `INVENTORY_COGS`, `INVENTORY_ISSUE`).

## 1b. Supplier-bill PARTS lines (PART 08)

Supplier-bill lines of type `PARTS` capitalise the parts into stock (they no longer debit the 5390 expense account):

- The line carries `itemId`, `warehouseId` (per line, required for PARTS) and `quantity` (`PARTS_LINE_REQUIRES_STOCK_DATA` when missing). Validation: `quantity > 0`, warehouse ACTIVE (`WAREHOUSE_INACTIVE`), item ACTIVE (`ITEM_INACTIVE`), derived `unitCost = amount / quantity` (4 dp) must be positive - zero-value lines are rejected.
- On posting, `moveStock` moves the quantity in at the **line subtotal as value** (movement type `RECEIPT`, document type `SUPPLIER_BILL`), so the weighted average is updated exactly like a goods receipt and the valuation report still equals the 1400 ledger. Per item+warehouse locks are taken via `lockStock`, same as receipts.
- Voiding a posted bill returns the stock (`RECEIPT_REVERSAL`) and mirrors the journal; blocked with 409 `INSUFFICIENT_STOCK_TO_REVERSE` when the quantity is no longer on hand (reverse the issues first) and with `BILL_HAS_PAYMENTS` when the bill was paid - same rules as goods-receipt reversals.
- The `SUPPLIER_BILL` posting-rule template (seeded in `finance-seed.ts`) carries a `DEBIT INVENTORY 1400` role line, equivalent to the INVENTORY role of `INVENTORY_RECEIPT`. Tenants whose template still matches the old PART 06 default are upgraded by the seed; posting against a customized template without that line fails with `POSTING_RULE_INVALID`.

## 1c. Stock transfers (PART 09)

`StockTransfer` (+ lines) moves stock **between two warehouses of the same company** - `fromWarehouseId` -> `toWarehouseId`, both ACTIVE and distinct (`SAME_WAREHOUSE` otherwise). Lifecycle DRAFT -> POSTED -> REVERSED.

- **No journal entries**: the company still owns the stock, only its location changes. The total stock value (and the 1400 ledger balance) is unchanged by a transfer.
- Posting values each line at the **current moving weighted average** of the source warehouse (`lineCost`: full remaining value when the whole stock moves, else `round(qty x avg)`). `moveStock` writes `TRANSFER_OUT` (source, negative) and `TRANSFER_IN` (destination, positive) movement rows at the same value; the destination average recalculates from its own balance.
- **Four-eyes**: the user who posts must differ from the creator (`FOUR_EYES_VIOLATION`), like the approval of receipts.
- Posting fails with 409 `INSUFFICIENT_STOCK` when the source warehouse does not hold the quantity.
- **Reversal** (reason required) moves the stock back at the transferred value (`TRANSFER_OUT_REVERSAL` / `TRANSFER_IN_REVERSAL`) and is blocked with 409 `INSUFFICIENT_STOCK_TO_REVERSE` while the destination no longer holds the transferred quantity (reverse the issues first).
- Locking: `lockStock` over every (item, source) and (item, destination) pair, in sorted order, plus the document lock `transfer:<id>`.

## 1d. Stock counts (PART 09)

`StockCount` (+ lines) records the physical quantity counted per item in one warehouse (`countedQty >= 0` - counting a shelf to zero is valid). Lifecycle DRAFT -> POSTED (-> REVERSED).

- At posting, each line's `diff = countedQty - system on hand` is applied with `moveStock` (document type `STOCK_COUNT`):
  - **Surplus** (diff > 0): stock in at the **entered unit cost** (`unitCost` line field) or, when absent, the current `avgCost`; 400 `UNIT_COST_REQUIRED` when there is no stock to average from.
  - **Shortage** (diff < 0): stock out at the current average (`lineCost` - the full remaining value when the shelf is counted to zero, no rounding residue).
  - **No difference**: no movement, no journal.
- The **NET value difference** (`adjustmentTotal = sum of signed line values`) posts through `postFinance` as ONE journal entry (idempotency key `STOCK_COUNT:StockCount:<id>:POST`):
  - net surplus -> `INVENTORY_ADJUST`: Dr Inventory 1400 / Cr the stock-adjustment expense account;
  - net shortage -> `INVENTORY_ISSUE`: Dr the stock-adjustment expense account / Cr 1400;
  - net zero -> no journal.
  The account comes from the inventory setting **`stockAdjust.defaultAccountCode`** (default `5390`), validated as ACTIVE + postable + EXPENSE (`INVALID_ACCOUNT`). The `INVENTORY_ADJUST` posting-rule template (Dr INVENTORY / Cr EXPENSE) is seeded like every other rule; PENDING_POLICY placeholders are upgraded, owner edits preserved.
- **Four-eyes** on posting (poster != creator, `FOUR_EYES_VIOLATION`).
- **Reversal** (reason required) undoes every line (`RECEIPT_REVERSAL` for surplus lines, `ISSUE_REVERSAL` for shortage lines) and mirrors the journal via `reverseFinance`. Blocked with 409 `INSUFFICIENT_STOCK_TO_REVERSE` when surplus stock is no longer on hand.
- After every step the invariant holds: stock valuation = Inventory (1400) ledger balance.

## 2. Valuation - moving weighted average (default) or FIFO (PART 10)

Valuation is kept per (item, warehouse) in `StockBalance` (`quantity 14,3`, `value 14,2`, `avgCost 18,6`), method setting `valuation.method` = `WEIGHTED_AVERAGE` (default) or `FIFO`.

**WEIGHTED_AVERAGE** (PART 07):

- **Receipt:** `quantity += qty`, `value += round(qty x unitCost)`, `avgCost = value / quantity` (6 dp).
- **Issue cost:** `qty == on hand` takes the **full remaining value** (no rounding residue); otherwise `round(qty x avgCost)`.
- Each stock move writes an immutable `InventoryMovement` row (signed quantity / value, unit cost, balance after, type RECEIPT / ISSUE / RECEIPT_REVERSAL / ISSUE_REVERSAL / TRANSFER_OUT / TRANSFER_IN / TRANSFER_OUT_REVERSAL / TRANSFER_IN_REVERSAL). The balance row is always the sum of its movements.

Example: 10 @ 100 then 10 @ 120 -> on hand 20, value 2200, average 110. Issuing 5 costs 550.

## 2b. FIFO valuation (PART 10)

Setting `valuation.method = FIFO` switches the tenant to first-in-first-out costing. Everything still posts through the same `moveStock` core - only the cost derivation changes:

- **Layers:** every inbound move (receipt, supplier-bill PARTS line, transfer-in, goods return, count surplus) writes a `StockLayer` row (remaining quantity, remaining value, unit cost, source document trace). The balance value always equals the sum of its layer remaining values.
- **Issue / transfer-out / count-shortage cost** (`issueCost` in `stock.ts`): consume the **oldest layers first**. A fully consumed layer gives up its **exact remaining value**; a partially consumed layer gives `round(take x remainingValue / remainingQty)`. Issuing the entire remaining quantity takes the **full remaining value** (no rounding residue) - identical to the weighted-average rule.
- **Document-specific reversals** (receipt / bill-PARTS reversal, transfer-in reversal, count surplus reversal) consume **the layer the document created** at its stored value, so the mirrored journal always matches the stock change exactly. When that layer was already (partially) issued, the reversal is blocked with 409 `INSUFFICIENT_STOCK_TO_REVERSE` even though the total quantity is on hand - under FIFO the value would be wrong; reverse the issues first.
- **Issue reversal** (goods return) creates a **new layer** at the issued cost - returned stock is the newest, not re-inserted at its old position.
- **Method switch:** changing `valuation.method` is rejected with 409 `VALUATION_METHOD_LOCKED` while any balance has quantity on hand; switch only on an empty warehouse (or a fresh tenant).

All outbound costing goes through the method-aware `issueCost` (stock.ts): issue posting, transfer posting and count shortages produce identical estimates and applied costs under both methods, and the 1400 ledger = stock valuation invariant holds after every step.

## 3. Concurrency and validation

- Stock moves lock the balance rows of the document's (item, warehouse) pairs with `lockTenantKey(tx, "stock:<tenant>:<item>:<warehouse>")` in sorted order, plus the document lock `receipt:<id>` / `issue:<id>`.
- An issue that exceeds the on-hand quantity fails with 409 `INSUFFICIENT_STOCK` before anything is written (validated inside the transaction, then re-checked under the lock).
- Warehouses must be active (`WAREHOUSE_INACTIVE`), items active (`ITEM_INACTIVE`), receipt lines need qty > 0, unit cost > 0 (zero-value lines would create value-less stock) and a total > 0 (`INVALID_AMOUNT`).
- `WORK_ORDER` issues need an existing, non-cancelled work order (`WORK_ORDER_REQUIRED`); `TECHNICIAN` issues need an ACTIVE technician (`TECHNICIAN_REQUIRED`); `WRITE_OFF` needs a reason (`REASON_REQUIRED`).
- `expenseAccountCode` / `creditAccountCode` must be postable ACTIVE accounts of the right type (`INVALID_ACCOUNT`); control accounts (AP/AR/clearing) cannot be used as the receipt credit account.
- Supplier reference is unique per supplier (`DUPLICATE_SUPPLIER_REFERENCE`, 409).

## 4. Supplier payables (integration with PART 06)

- Posting a supplier receipt creates a `SupplierOpenItem` (`originType = STOCK_RECEIPT`, due date from the supplier's payment terms) for the receipt total.
- Supplier payments (Payments page) settle goods-receipt open items **FIFO** together with supplier bills (oldest due date first), or through explicit allocations (`targetType = STOCK_RECEIPT`). Payment reversal restores the receipt balance.
- The supplier statement lists goods receipts as `GOODS_RECEIPT`.

## 5. Reversal rules

- Goods receipt: blocked while supplier payments exist (`RECEIPT_HAS_PAYMENTS`) or the stock has already been issued (`INSUFFICIENT_STOCK_TO_REVERSE`, 409). On reversal the stock is removed at the received cost, the journal is mirrored and the AP open item is cancelled. A reason is required.
- Stock issue: returns the stock at the issued cost and mirrors the COGS / expense posting. A reason is required. Double reversal is refused (`ALREADY_POSTED` / state guard).
- A reversed pair nets to zero in stock balances, valuation and the 1400 ledger (movement rows of both documents remain).

## 6. Approval

- Receipts need approval when `receipts.requireApproval` is on **or** the total is at/above `receipts.approvalThreshold` (default 10000.00). Issues use `issues.requireApproval` / `issues.approvalThreshold` (default 0 = threshold disabled; approval then only on `requireApproval`).
- Four-eyes: the creator can never approve their own document (`FOUR_EYES_VIOLATION`, 409).
- Settings: `GET/PUT /api/settings/inventory` (permission `inventory.settings.manage`).

## 7. Reports

| Report | Endpoint | Notes |
|---|---|---|
| Stock balances | `GET /api/inventory/balances` | item + warehouse, on hand, avg cost, value, `belowReorder` / `belowMin` flags; `lowStock=true` filter |
| Movement ledger | `GET /api/inventory/movements` | item / warehouse / type / document filters, signed qty & value, balance after |
| Valuation | `GET /api/inventory/valuation` | total value, by warehouse, by category, by item; equals the 1400 ledger |
| Item stock card | `GET /api/inventory/items/:id/stock` | balances + last 100 movements |

## 8. Permissions (PART 07 + 09)

`inventory.transactions.view`, `inventory.receipts.create|approve|post|reverse`, `inventory.issues.create|approve|post|reverse`, `inventory.valuation.view`, `inventory.settings.manage` + PART 09: `inventory.transfers.create|post|reverse`, `inventory.counts.create|post|reverse`. System roles: **Inventory Manager** (all) and **Storekeeper** (view + create/post including transfers and counts, no approve/reverse/settings - posting still needs a second user). Reading items, categories, UoMs and warehouses for selectors is allowed with `inventory.master.read` **or** `inventory.transactions.view`.

## 9. Numbering and wire format

Sequences `GOODS_RECEIPT` (prefix GRN), `STOCK_ISSUE` (ISS) and PART 09 `STOCK_TRANSFER` (TRF) / `STOCK_COUNT` (CNT), yearly, 5 digits. Money and quantities are serialised as `Decimal.toString()` (PART 05 convention); the UI formats with `money()`.

## 10. Known limitations (PART 07)

- Specific identification is not implemented; costing is either moving weighted average (default) or FIFO (PART 10).
- The FIFO method switch requires empty stock (409 `VALUATION_METHOD_LOCKED`); there is no re-costing migration between methods.
- Transfers and counts value adjustments strictly at the current average (or the entered surplus cost); there is no back-dated re-costing. Corrections go through reversal + a new document.
- Transfers move one direction per document; there is no in-transit warehouse state (the stock is available at the destination immediately).
- Reversal of a receipt requires the received quantity to still be on hand; a receipt cannot be reversed once any of its stock was issued (reverse the issues first). The same applies to supplier-bill PARTS lines: void the bill only before the parts were consumed.
- Currency: documents default to EGP; the exchange rate is resolved by the PART 05 rate table (`rateFor`) like all other finance postings.
