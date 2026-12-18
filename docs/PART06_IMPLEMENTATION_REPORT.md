# PART 06 Implementation Report - Finance

Date: 2026-12-18. Version: 0.6.0.

## Scope delivered

| Area | Backend | Frontend |
|---|---|---|
| Customer invoices | `GET/POST /api/finance/invoices`, `GET :id`, `PATCH` (draft), `approve`, `issue`, `void`, `print`, `by-quotation/:quotationId` | `InvoicesPage`, `InvoiceDetailPage` (issue/approve/void/override/print) |
| Receipts | `GET/POST /api/finance/receipts`, `GET :id`, `PATCH` (draft), `post`, `reverse`, `GET /customers/:id/advances` | `ReceiptsPage` (company / technician-collected, FIFO preview, manual allocation with override permission) |
| Payments | `GET/POST /api/finance/payments`, `GET :id`, `GET /payments/pending`, `approve`, `reject`, `post`, `reverse` | `PaymentsPage` (supplier / technician / other payees, threshold approval, override) |
| Supplier bills | `GET/POST /api/finance/supplier-bills`, `GET :id`, `PATCH`, `submit`, `approve`, `post`, `void` | `SupplierBillsPage` with multi-line editor and attachment panel |
| Expenses | `GET/POST /api/finance/expenses`, `GET :id`, `PATCH`, `submit`, `approve`, `post`, `reverse`, `void`; `GET/POST/PATCH /expense-categories` | `ExpensesPage` with receipt upload |
| Adjustments | `GET/POST /credit-notes` (+ `:id`, `submit`, `approve`, `post`, `reverse`), `GET/POST /refunds` (+ same actions) | `AdjustmentsPage` (two tabs) |
| Reports | `/aging`, `/statements/customer/:id`, `/statements/supplier/:id`, `/dashboard`, `/reconciliation`, `/settings` (GET/PUT), `/accounts-by-type` | `FinanceDashboardPage`, `ReportsPage` |

## Design decisions

- No finance document writes journal lines itself; all postings go through the PART 05 `postFinance` with idempotency keys (`RECEIPT:CustomerReceipt:<id>:POST` etc.), so retries never double-post.
- Allocation plans are computed inside the transaction after `lockTenantKey` on the party key (`ar:<tenant>:<customer>`, `ap:<tenant>:<type>:<id>`), which serialises FIFO across concurrent receipts/payments.
- Manual receipt allocation is gated by `receipts.allocate.override` on create and update (403 otherwise).
- Four-eyes: the creator of a payment / credit note / refund / bill / expense can never approve it (409 `FOUR_EYES_VIOLATION`).
- Liability control accounts (AP 2110, technician payable 2120, advances 2300) are reported credit-positive on reconciliation and dashboard; `reconciled` compares absolute values.
- Wire money values follow the PART 05 convention (`Decimal.toString()`, no forced trailing zeros); the frontend formats for display.

## PART 05 change (justified)

`REVERSED` original entries were excluded from ledger movements (`accountBaseMovement`, trial balance inputs, cash/bank balances, admin reports), while their reversal entries were included - a reversed posting left a one-sided balance. All movement queries now include `POSTED` and `REVERSED`, so original + reversal net to zero. The full PART 04/05 suite still passes (361 tests).

## Verification

- `backend`: `tsc -p tsconfig.json --noEmit` clean; `vitest run` 40 files / 361 tests passing (finance: 4 files / 45 tests).
- `frontend`: `tsc -p tsconfig.app.json --noEmit` clean; `vite build` succeeds.
- Finance test coverage: invoice creation/unique-per-quotation/issue/AR posting/print sanitisation/void rules/override/RBAC, receipt FIFO by due date, advances, technician-collected clearing, manual allocation permission, reversal, supplier bill attachment gate and posting, payment thresholds + four-eyes + FIFO settlement + OTHER payee, expenses, credit notes (four-eyes, balance reduction, reversal), refunds (advance limit), statements, aging buckets, dashboard reconciliation, settings, cross-tenant isolation (404).

## Known limitations

- Finance Settings UI is a validated JSON editor rather than field-level forms.
- Document PDF generation relies on the browser print dialog (`/print` payload); no server-side PDF renderer yet.
- Pagination on Credit Notes / Refunds lists is client-side (first 100).
