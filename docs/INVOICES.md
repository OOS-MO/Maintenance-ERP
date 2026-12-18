# Invoices (PART 06)

## Creation

Invoices are created only from an approved quotation (`CUSTOMER_APPROVED` or `CONVERTED_TO_WORK_ORDER`). One invoice per quotation revision (DB unique on `quotationId` + `revision`); a second attempt returns `409 INVOICE_EXISTS`. Totals are copied from the quotation snapshot (subtotal, surcharge, parts, discount, inspection fee deduction, VAT, grand total) - the invoice never recalculates pricing.

- Due date defaults from the finance setting `invoices.defaultDueDays` (14), or from the customer payment terms.
- If `invoices.requireApproval` is on the invoice is created with `approvalRequired = true` and must be approved by a different user before it can be issued.
- Overriding the snapshot total needs `invoices.override_amount` and a reason (`INVOICE_AMOUNT_OVERRIDDEN` is audited).

## Issue and void

- Issuing (DRAFT -> ISSUED) posts `INVOICE`: Dr Accounts Receivable 1200 / Cr Revenue + Cr Output VAT, and creates the AR open item with the due date. Issue date defaults to today.
- Issuing is blocked while approval is pending (`409 APPROVAL_REQUIRED`). Re-issuing an issued invoice is blocked by state (`409`).
- Void (DRAFT / PENDING_APPROVAL / ISSUED only, `invoices.void` + reason): an issued invoice with any receipts or credit notes cannot be voided (`409 INVOICE_HAS_ACTIVITY`) - raise a credit note instead. Voiding an issued invoice posts a reversal, cancels the AR open item and sets status `VOID`.

## Reducing an issued invoice

Only a credit note reduces an issued invoice. See `FINANCE_RULES.md`. The credit note total can never exceed the open balance (`409 CREDIT_EXCEEDS_BALANCE`).

## Print

`GET /api/finance/invoices/:id/print` returns a customer-facing payload: drafts are refused (`409 NOT_ISSUED`), internal notes and internal costs are never included. The frontend renders it in a print window (`InvoiceDetailPage.tsx`).

## Receipts against invoices

Receipts are created against the customer, not the invoice. Posting applies them FIFO to open invoices by due date (oldest first). The invoice status becomes PARTIALLY_PAID / PAID and the AR open item shrinks. Any surplus becomes a customer advance and can later be refunded.
