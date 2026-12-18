# PART 07 - Inventory Rules (Goods Receipts, Stock Issues, Valuation, COGS)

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

A draft can be posted directly when approval is not required. Posted documents are immutable; corrections are reversals. Idempotency keys: `STOCK_RECEIPT:StockReceipt:<id>:POST`, `STOCK_ISSUE:StockIssue:<id>:POST`. Every posting also records an `AccountingEvent` (`INVENTORY_RECEIPT`, `INVENTORY_COGS`, `INVENTORY_ISSUE`).

## 1b. Supplier-bill PARTS lines (PART 08)

Supplier-bill lines of type `PARTS` capitalise the parts into stock (they no longer debit the 5390 expense account):

- The line carries `itemId`, `warehouseId` (per line, required for PARTS) and `quantity` (`PARTS_LINE_REQUIRES_STOCK_DATA` when missing). Validation: `quantity > 0`, warehouse ACTIVE (`WAREHOUSE_INACTIVE`), item ACTIVE (`ITEM_INACTIVE`), derived `unitCost = amount / quantity` (4 dp) must be positive - zero-value lines are rejected.
- On posting, `moveStock` moves the quantity in at the **line subtotal as value** (movement type `RECEIPT`, document type `SUPPLIER_BILL`), so the weighted average is updated exactly like a goods receipt and the valuation report still equals the 1400 ledger. Per item+warehouse locks are taken via `lockStock`, same as receipts.
- Voiding a posted bill returns the stock (`RECEIPT_REVERSAL`) and mirrors the journal; blocked with 409 `INSUFFICIENT_STOCK_TO_REVERSE` when the quantity is no longer on hand (reverse the issues first) and with `BILL_HAS_PAYMENTS` when the bill was paid - same rules as goods-receipt reversals.
- The `SUPPLIER_BILL` posting-rule template (seeded in `finance-seed.ts`) carries a `DEBIT INVENTORY 1400` role line, equivalent to the INVENTORY role of `INVENTORY_RECEIPT`. Tenants whose template still matches the old PART 06 default are upgraded by the seed; posting against a customized template without that line fails with `POSTING_RULE_INVALID`.

## 2. Valuation - moving weighted average

Valuation is kept per (item, warehouse) in `StockBalance` (`quantity 14,3`, `value 14,2`, `avgCost 18,6`), method setting `valuation.method` = `WEIGHTED_AVERAGE` (the only method implemented in PART 07; FIFO is reserved for a later part).

- **Receipt:** `quantity += qty`, `value += round(qty x unitCost)`, `avgCost = value / quantity` (6 dp).
- **Issue cost:** `qty == on hand` takes the **full remaining value** (no rounding residue); otherwise `round(qty x avgCost)`.
- Each stock move writes an immutable `InventoryMovement` row (signed quantity / value, unit cost, balance after, type RECEIPT / ISSUE / RECEIPT_REVERSAL / ISSUE_REVERSAL). The balance row is always the sum of its movements.

Example: 10 @ 100 then 10 @ 120 -> on hand 20, value 2200, average 110. Issuing 5 costs 550.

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

## 8. Permissions (PART 07)

`inventory.transactions.view`, `inventory.receipts.create|approve|post|reverse`, `inventory.issues.create|approve|post|reverse`, `inventory.valuation.view`, `inventory.settings.manage`. System roles: **Inventory Manager** (all) and **Storekeeper** (view + create/post, no approve/reverse/settings). Reading items, categories, UoMs and warehouses for selectors is allowed with `inventory.master.read` **or** `inventory.transactions.view`.

## 9. Numbering and wire format

Sequences `GOODS_RECEIPT` (prefix GRN) and `STOCK_ISSUE` (prefix ISS), yearly, 5 digits. Money and quantities are serialised as `Decimal.toString()` (PART 05 convention); the UI formats with `money()`.

## 10. Known limitations (PART 07)

- Only moving weighted average; FIFO and specific identification are not implemented.
- No stock transfers between warehouses, stock counts / adjustments or back-dated re-costing; corrections go through issue + receipt reversals.
- Reversal of a receipt requires the received quantity to still be on hand; a receipt cannot be reversed once any of its stock was issued (reverse the issues first). The same applies to supplier-bill PARTS lines: void the bill only before the parts were consumed.
- Currency: documents default to EGP; the exchange rate is resolved by the PART 05 rate table (`rateFor`) like all other finance postings.
