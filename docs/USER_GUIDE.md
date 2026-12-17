# USER GUIDE — OOS Maintenance ERP

_Part 01 (Foundation) — for system administrators._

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
