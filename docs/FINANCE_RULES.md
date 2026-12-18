# PART 06 - Finance Rules (Receivables, Payables, Cash)

All finance documents post through the PART 05 accounting engine (`postFinance`). No finance module writes journal lines directly, so every figure on the dashboards, aging and reconciliation reports is derived from posted journals and open items.

## 1. Document lifecycle

| Document | Lifecycle | Posting event |
|---|---|---|
| Customer invoice | DRAFT -> (PENDING_APPROVAL -> APPROVED when `invoices.requireApproval`) -> ISSUED -> PARTIALLY_PAID / PAID / CREDITED / VOID | `INVOICE`: Dr AR 1200 / Cr Revenue, VAT |
| Customer receipt | DRAFT -> POSTED -> REVERSED | `CUSTOMER_RECEIPT` (company-collected) or `CUSTOMER_RECEIPT_TECHNICIAN` (technician cash): Dr Cash 1101 / Bank 1110 or Clearing 1150 / Cr AR, Cr Customer advances 2300 |
| Credit note | DRAFT -> PENDING_APPROVAL -> APPROVED -> POSTED -> REVERSED | `CREDIT_NOTE`: Dr Revenue, Dr Output VAT / Cr AR |
| Refund | DRAFT -> PENDING_APPROVAL -> APPROVED -> POSTED -> REVERSED | `REFUND`: Dr Customer advances / Cr Cash or Bank |
| Supplier bill | DRAFT -> (PENDING_APPROVAL) -> APPROVED -> POSTED -> REVERSED (void) | `SUPPLIER_BILL`: Dr Inventory 1400 (PARTS lines) + Dr expense accounts (other lines) + Dr Input VAT / Cr AP 2110 |
| Payment | APPROVED (or PENDING_APPROVAL above threshold) -> POSTED -> REVERSED | `PAYMENT`: Dr AP / technician payable / expense / Cr Cash or Bank |
| Expense | DRAFT -> (PENDING_APPROVAL) -> APPROVED -> POSTED -> REVERSED / VOID | `EXPENSE`: Dr expense category account, Dr Input VAT / Cr Cash or Bank |

Posted documents are immutable. Corrections are new documents (credit note, refund) or reversals. A reversal creates a mirrored entry and marks the original `REVERSED`; ledger movements and finance reports count both, so a reversed pair nets to zero.

## 2. Four-eyes approval

- Payments at or above `payments.approvalThreshold` are created as `PENDING_APPROVAL`. The creator can never approve their own payment (`FOUR_EYES_VIOLATION`, HTTP 409).
- Credit notes, refunds, supplier bills and expenses follow the same pattern whenever their approval flag is set (by amount threshold or `requireApproval` setting).
- `payments.override_limit` holders may skip the threshold only with a reason; the override is written to the audit log and stored on the payment (`approvalReason`).

## 3. Allocations (FIFO)

- Receipts: applied to the customer's open invoices oldest **due date** first. Anything left becomes a customer advance (Cr 2300).
- Payments: applied to the supplier's open bills or the technician's open items, oldest due date first; the remainder is tracked as `unallocatedAmount`.
- Manual allocation needs `receipts.allocate.override` (receipts) - without it the API returns 403. Manual plans are stored and posted exactly as chosen.
- Concurrency is serialised per party (`lockTenantKey` on the customer / supplier AP key), so two simultaneous receipts cannot over-allocate the same invoice.

## 4. Cash and technician clearing

- Company-collected cash/bank receipts and payments use the cash/bank account matching the method (`CASH` -> 1101, `BANK` -> 1110 by default).
- Technician-collected cash posts to Technician cash clearing (1150). It leaves clearing only when the cash remittance is received (PART 05) or the receipt is reversed. A receipt cannot be reversed after its remittance was received (`ALREADY_REMITTED`).

## 5. Attachments

Supplier bills and expenses require an uploaded proof file before posting when the setting `supplierBills.requireAttachment` / `expenses.requireAttachment` is on (both default on). Files are stored through the PART 04 file service; downloads always go through the authenticated `/api/files/:id/content` endpoint.

## 5b. Supplier-bill PARTS lines (PART 08)

Since PART 08, supplier-bill lines of type `PARTS` are **capitalised into inventory** instead of hitting an expense account:

- A PARTS line carries `itemId`, `warehouseId` and `quantity` (all required; `warehouseId` is chosen per line, the warehouse must be ACTIVE and the item must not be inactive). The unit cost is derived: `unitCost = round(amount / quantity, 4dp)` and must be positive - zero-value lines are rejected (`INVALID_AMOUNT`).
- Posting: Dr Inventory 1400 with the **subtotal** of all PARTS lines (not the tax), one expense line per distinct account code for SERVICES / EXPENSE / OTHER lines, Dr Input VAT 1300 with the bill tax, Cr AP 2110 with the total. The stock is moved in through `inventory/stock.ts moveStock` (movement type `RECEIPT`, document type `SUPPLIER_BILL`, per item+warehouse advisory lock), so the valuation report and the 1400 ledger stay in balance.
- The seeded `SUPPLIER_BILL` posting-rule template gained the `DEBIT INVENTORY 1400` role line (same role as `INVENTORY_RECEIPT`). The seed upgrades only tenants whose template still matches the PART 06 default; owner-customized templates are never overwritten - a customized rule without the INVENTORY line makes posting PARTS bills fail with `POSTING_RULE_INVALID` (409) instead of posting an unbalanced journal.
- Voiding a posted bill moves the capitalised stock back out (`RECEIPT_REVERSAL`) and mirrors the journal. It is blocked with `INSUFFICIENT_STOCK_TO_REVERSE` (409) when any PARTS line's quantity is no longer on hand in its warehouse - reverse the stock issues first. Bills with payments cannot be voided (`BILL_HAS_PAYMENTS`), unchanged.

## 6. Control accounts and reconciliation

| Control | GL | Sub-ledger |
|---|---|---|
| AR | 1200 | Customer open items |
| AP | 2110 | Supplier open items |
| Technician payable | 2120 | Technician open items |
| Clearing | 1150 | fees posted - technician receipts + remittances |
| Advances | 2300 | Customer advances outstanding |

`GET /api/finance/reconciliation` compares GL movement with the sub-ledger for each control account. Liability controls are reported credit-positive (absolute value). A non-reconciled line means a posting bypassed the finance service - investigate before closing the period.

## 7. Permissions (PART 06)

`invoices.*`, `receipts.create|post|reverse|allocate.override`, `payments.create|approve|post|reverse|override_limit`, `credit_notes.create|approve|post`, `refunds.create|approve|post`, `supplier_bills.create|update|approve|post|void`, `expenses.create|update|approve|post|reverse`, `statements.view`, `finance_dashboard.view`, `finance.settings.manage`. Finance Manager has all of them; Finance Officer has create/post only and can never approve.

## 8. Money format on the wire

Decimals are serialised as `Decimal.toString()` (e.g. `"1140"`, `"0.5"`), following the PART 05 convention. Clients format to two decimals for display (`money()` in `frontend/src/components/finance.tsx`).
