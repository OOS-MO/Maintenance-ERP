# USER GUIDE — OOS Maintenance ERP

_Part 01 (Foundation) + a per-module quick reference for every later
part. Accounting (PART 05) walkthrough below._

## Signing in

1. Open the application URL. The login screen shows your company name and logo.
2. Enter your email and password. If this is your first sign-in (or an
   administrator reset your password), you are immediately asked to set a new
   password — pick one with at least 8 characters including upper case, lower
   case and a digit.
3. After five wrong passwords the account locks for 15 minutes (both values
   are configurable in Settings → Security).

## Dashboard

Shows live counters: users (total/active), roles, your active sessions,
logins in the last 7 days, failed logins in the last 24 hours, and the ten
most recent audit events.

## Users

- **New user**: name, email, phone, at least one role. If you leave the
  password empty, the system generates a **one-time temporary password** and
  shows it once — copy and share it securely; the user must change it at
  first sign-in.
- **Edit**: change name, phone, roles, or deactivate/reactivate the account.
  You cannot deactivate or delete your own account, and the system protects
  the last active Super Administrator.
- **Reset password**: generates a new one-time password and signs out all of
  the user's devices.
- **Delete**: soft-deletes the account (rows stay for audit); sessions are
  revoked.

## Roles & Permissions

- Roles group permissions; permissions are enforced by the server on every
  request.
- Create a role (uppercase code, e.g. `DISPATCHER`), tick the permissions it
  needs (grouped by module), then assign it to users on the Users page.
- The `SUPER_ADMIN` system role always has every permission and cannot be
  modified. System roles cannot be deleted; roles still assigned to users
  must be emptied first.

## Settings

- **Company**: bilingual profile (EN/AR), legal name, tax number, contacts,
  addresses and logo upload (PNG/JPEG/SVG/WebP, max 2 MB).
- **Security**: access-token TTL, refresh-token TTL, password policy, lockout
  thresholds. Changes apply to new logins immediately.
- **Document Numbering**: prefix, padding and reset policy per document type
  (service requests, quotations, work orders, invoices, receipts, payments,
  credit notes). The "Next number" column previews the next value.
- **Financial**: base currency (EGP by mandate), enabled currencies, default
  VAT rate, and the payment-methods catalog used by later PARTs.

Read-only users (without `settings.manage`) can view every tab but cannot save.

## Audit Logs

Immutable history of logins, user/role changes, settings and numbering edits,
and uploads. Filter by module, action, or date range; "View" opens the exact
before/after JSON of each change. Entries can never be edited or deleted.

## Per-module quick reference (PARTs 02-12)

### Master Data
Customers (with properties and units), technicians (with skills, service
areas and availability windows), suppliers, item categories, units of
measure, warehouses and inventory items. Codes are unique per company;
records are deactivated, never deleted, once history references them.

### Service Requests & Operations
A request moves through review/inspection to a **work order**; the work
order carries approval, assignment (the assigned technician must accept),
scheduling (slots per technician, overlap and leave checks), execution
tracking and a completion checklist; verified jobs become closable.
The Operations Dashboard shows live pipeline counters.

### Pricing & Quotations
Per-service and per-category price lists, pricing rules, inspection fees
(collected by technicians and auto-posted through the clearing account)
and quotations — draft, send, customer approval, internal approval
(four-eyes on discounts), emergency execution exceptions and
supplemental quotations for additional work.

### Finance documents
- **Invoices**: created from an approved quotation, approved, **issued**
  (posts Dr AR / Cr Revenue + VAT, opens the customer open item),
  printed, paid, credited or voided with a reason.
- **Receipts**: money in — allocate to open invoices (FIFO plan by
  default) or park the excess as a customer advance; posts Dr Cash/Bank /
  Cr AR.
- **Payments**: money out to supplier bills, goods receipts or
  technician items; posts Dr AP / Cr Cash/Bank.
- **Supplier bills**: SERVICES / EXPENSE / OTHER lines post to their
  expense accounts; **PARTS lines carry item + warehouse + quantity and
  capitalise into stock** (Dr Inventory 1400). Pay them from Payments.
- **Expenses**, **credit notes** and **refunds** with the same draft ->
  approve -> post discipline.
- **Reports** (Finance → Reports): receivables/payables + ageing,
  revenue, cash flow, CSV exports.

### Inventory
- **Goods receipts (GRN)**: stock in at line cost (moving weighted
  average); posts Dr Inventory 1400 + VAT / Cr AP (or a credit account
  for contributed stock). Supplier payments settle GRNs FIFO.
- **Stock issues**: parts out to a work order / technician (Dr COGS
  Parts 5100) or internal use / write-off (Dr operating expense).
- **Stock transfers** (PART 09): move stock between warehouses at the
  current average; a different user posts than created it; no journal
  (the value only changes location); reversible while the destination
  still holds the quantity.
- **Stock counts** (PART 09): enter the physical quantity per item.
  Posting adjusts the stock (surplus in at the average or your entered
  cost, shortage out at the average) and books the net difference
  against the stock-adjustment expense account (default 5390).
- **Stock Levels / Valuation**: on-hand per warehouse with reorder flags;
  the valuation report always equals the Inventory ledger.
- **FIFO** (PART 10): Settings → Inventory can switch the costing
  method to `FIFO` (oldest layers first) — only while no stock is on
  hand.

### Work-order costing (PART 08)
Each work order has a **Costing** tab: labour entries (hours x rate,
default rate from Settings → Labour), parts (posted issues linked to
the job) and — when an invoice is issued — revenue and margin. The
Work-order costing report (Reports) totals these per period with a CSV
export.

### BI dashboards (PART 11)
**BI Dashboards** in the sidebar (needs the `bi.view` permission,
granted to the BI Viewer role): Operations (jobs by status/priority,
completions, SLA-overdue list), Finance (revenue, cash in/out, AR/AP
ageing), Inventory (stock value by warehouse, low stock, issue volume)
and Technicians (jobs, hours, labour, parts cost, revenue) — all over
posted data, with a CSV download per tab.

### Notifications (PART 12)
Issued invoices, posted receipts and payments and scheduled work-order
slots queue customer/technician/finance-office messages (templates with
`{{placeholders}}`, per-channel switches, EMAIL on by default). The
queue is managed via `POST /api/notifications/process` (retry with
back-off, max 3 attempts) by a Notification Manager; delivery goes
through the configured provider — the built-in FAKE provider logs to
the database, real gateways are configured via environment variables
only. A first UI page is a known follow-up.

## Good to know

- Your session refreshes automatically; after 7 days (default) you sign in again.
- Changing your password signs out every other device.
- Everything you change is recorded with your name, timestamp and IP address.

## Accounting (PART 05)

A day in the life of the accounting ledger — every step below is a real
database posting; nothing is mocked.

1. **Create a fiscal year** (Accounting → Fiscal Periods): enter the year
   range; twelve monthly periods are created automatically. Nothing can post
   without a period covering the posting date.
2. **Look at the chart of accounts** (Accounting → Chart of Accounts): the
   seeded template (1000..5450) — cash 1101, bank 1110, technician cash
   clearing 1150, revenue 4110, technician incentives expense 5200, and so
   on. Control accounts (clearing, AR/AP, technician payable) are system-only;
   account codes, types and parents never change once history exists.
3. **Record a fee collection** (Inspection Fees): when a technician collects
   an inspection fee, the system posts automatically — Dr Technician Cash
   Clearing / Cr Inspection Fee Revenue. Open the fee's detail page and check
   the "Accounting" panel: the event is POSTED and linked to its journal
   entry number.
4. **See the journal** (Accounting → Journal Entries): the auto-posted entry
   appears with its number, period, source document and balanced debit/credit
   lines. You can also create manual journals here (with a live balancing
   check), keep them as drafts, post, and reverse posted entries — a reversal
   needs a reason and creates a mirrored entry; posted entries are never
   edited.
5. **Record a remittance** (Accounting → Cash & Clearing): pick the
   technician's outstanding collected fees, enter the amount and method —
   when you mark it received the system posts Dr Cash/Bank / Cr Clearing and
   the technician's outstanding balance drops. The system refuses to remit
   more than the technician holds, or another technician's fees.
6. **Check the clearing balance**: the clearing account balance always equals
   technician-collected fees minus received remittances — the Cash & Clearing
   page and the reconciliation endpoint assert this continuously.
7. **Run reports** (Accounting → Reports): trial balance, income statement,
   balance sheet and cash flow, each with a CSV export for Excel. Posted
   entries only — drafts never appear.
8. **Close the books** (Accounting → Fiscal Periods): soft-close a period
   when work is winding down, lock it at month end (locking needs a reason),
   and preview the year-end close before running it — revenue and expense
   are zeroed into Retained Earnings by one explicit closing entry.
9. **Watch the events queue** (Accounting → Events): every accounting event
   and its status (POSTED / PENDING_POLICY / FAILED / SKIPPED_BY_RULE) is
   visible; failures can be retried from here and are never dropped
   silently. Pending-policy events (e.g. the technician job share decision)
   queue visibly until the owner decides.
