# USER GUIDE — OOS Maintenance ERP

_Part 01 (Foundation) — for system administrators. Accounting (PART 05)
walkthrough below._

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
