# PART 12 Implementation Report — Notifications Engine (v0.12.0)

## Scope delivered

Email / SMS / WhatsApp notifications with a queue, retry/back-off, a
provider interface and a FAKE provider, per the task:

- **Tables** (migration `20261224000000_part12_notifications`, new
  tables + 2 enums only): `NotificationTemplate` (code, channel,
  subject, body with `{{placeholders}}`), `Notification` (recipient,
  channel, status QUEUED/SENT/FAILED, attempts, payload, source trace),
  `NotificationSetting` (per-channel enabled switch + default
  recipient) and `NotificationLog` (the FAKE provider's delivery log).
- **Provider interface**: `NotificationProvider.send()`. The **FAKE**
  provider (default for every channel) writes a `NotificationLog` row
  per delivery and simulates gateway failures with
  `NOTIFY_FAKE_FAIL=1` (drills / tests). Real providers are generic
  HTTP gateways configured entirely through environment variables -
  `NOTIFY_EMAIL_API_URL` + `NOTIFY_EMAIL_API_KEY` (same pattern for
  `_SMS_` and `_WHATSAPP_`). **No secret is ever stored in the
  database.** A channel without a URL falls back to the FAKE provider.
- **`POST /api/notifications/process`** delivers the queue: QUEUED
  rows plus FAILED rows still under the retry budget, with
  **exponential back-off** (1 / 2 / 4 minutes between attempts, max 3
  attempts) and a **full audit trail** (`NOTIFICATION_SENT`,
  `NOTIFICATION_DELIVERY_FAILED` per attempt,
  `NOTIFICATION_QUEUE_PROCESSED` per run).
- **Permissions** `notifications.view` / `notifications.manage` +
  the seeded **NOTIFICATION_MANAGER** system role.
- **Seeded templates**: INVOICE_ISSUED, RECEIPT_RECORDED,
  PAYMENT_RECORDED, WORK_ORDER_SCHEDULED (create-only; owner edits are
  never overwritten). Channel settings seeded with EMAIL on, SMS /
  WhatsApp off (nothing real configured out of the box).

## Flow

1. A business module completes a posting (invoice issued, receipt
   posted, payment posted, work-order slot scheduled) and calls
   **`notifyEvent`** AFTER the transaction - best-effort by design: it
   renders the ACTIVE template per enabled channel and inserts QUEUED
   rows; any error is swallowed so notifications can never fail the
   business operation.
2. Rendering happens at enqueue (`renderTemplate`: every
   `{{placeholder}}` replaced from the payload, missing keys become
   empty strings), so the queue holds final text plus the raw payload.
3. Recipient resolution: the record's email (EMAIL) / phone
   (SMS, WhatsApp), else the channel's `defaultRecipient` setting.
4. `POST /process` (notifications.manage) walks the queue through the
   channel's provider; failures record `lastError` and stay FAILED
   until the back-off window passes and attempts remain under 3.

## API

`GET /api/notifications` (status / channel filters),
`GET /api/notifications/:id` (+ delivery logs),
`POST /api/notifications` (manual enqueue, renders an ACTIVE
template), `POST /api/notifications/:id/retry` (FAILED only, under the
attempt budget), `POST /api/notifications/process`,
`GET|POST|PATCH /api/notifications/templates`,
`GET|PUT /api/notifications/settings`.

## Files added / changed

- `backend/src/modules/notifications/{routes,queue,providers}.ts` (new)
- `backend/src/notifications-seed.ts` (new)
- `backend/src/app.ts`, `backend/src/seed.ts` (wiring)
- Business hooks: `modules/finance/invoices.ts`, `receipts.ts`,
  `payments.ts`, `modules/operations/scheduling.ts` (best-effort
  `notifyEvent` calls after the audit, outside the transaction)
- `backend/tests/notifications.test.ts` (new, 9 tests)
- docs: `CHANGELOG.md` 0.12.0, `IMPLEMENTATION_ROADMAP.md`, this report

## Tests

`tests/notifications.test.ts` (9): template + settings seeding,
placeholder rendering (missing keys -> empty, unknown template code ->
404 `TEMPLATE_NOT_FOUND`), delivery through the FAKE provider
(NotificationLog row + NOTIFICATION_SENT audit), failure ->
immediate re-process blocked by the back-off window -> retry after the
window -> exhaustion at 3 attempts (`RETRIES_EXHAUSTED`, every attempt
audited), recovery once the gateway works again, retry state rules,
the end-to-end INVOICE_ISSUED hook (invoice issued -> queued to the
customer's email with rendered subject/body), RBAC (viewer reads,
cannot write; finance-only users get 403) and cross-tenant isolation.

**Full suite: 49 files / 441 tests green** (was 48 / 432). Backend
`tsc --noEmit` clean. No frontend changes in this part (see
limitations).

## Known limitations

- No admin UI yet for the queue / templates - everything is manageable
  through the API (a small Notifications page can follow).
- `POST /process` is manual (or cron-driven from outside); there is no
  in-process scheduler.
- The real providers are generic HTTP gateways; vendor-specific
  integrations (SendGrid, Twilio, WhatsApp Business API) plug in by
  pointing `NOTIFY_<CHANNEL>_API_URL` at a bridge, or by extending
  `providerFor`.
- One template per (code, channel); no localization / AR variants yet.
- SMS / WhatsApp recipients use the raw phone fields; no E.164
  normalization is applied before delivery.
