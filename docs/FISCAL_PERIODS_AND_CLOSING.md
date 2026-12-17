# FISCAL PERIODS AND CLOSING — OOS Maintenance ERP (PART 05)

## Fiscal years (Q1, confirmed: calendar year, monthly periods)

- A fiscal year is created via `POST /api/accounting/fiscal-years {year}` (permission `accounting.period.manage`). The label (e.g. "2026") is unique per tenant.
- **Creation is atomic and advisory-locked**: the year row and its **12 monthly periods** are written in one transaction; a DB trigger (`FiscalPeriod_no_overlap`) makes overlapping periods impossible for any tenant.
- Periods use **half-open ranges** `[startDate, endDate)` — January is `Jan 1 00:00 ≤ date < Feb 1 00:00` — so there are no gaps and no double-counted boundary days. The year's own range is `[start, start+12 months)`.
- The start month/day comes from Accounting Settings (`fiscalYearStart`, default `01-01` per Q1), so a later policy change shifts future years without touching existing ones.

## Period statuses and control

| Status | Meaning | Posting | Transitions |
|---|---|---|---|
| `OPEN` | normal | allowed | → `SOFT_CLOSED` |
| `SOFT_CLOSED` | soft close | requires `accounting.period.override` + a reason (stored on the entry as `overrideReason`, audited) | → `LOCKED` |
| `LOCKED` | locked | **rejected** (`PERIOD_LOCKED`) — the sole exception is the opening-balance journal (Q7) | → `OPEN` by unlock |

- **Soft close**: `POST /api/accounting/periods/:id/soft-close` (permission `accounting.period.manage`).
- **Lock**: `POST .../lock {reason}` (permission `accounting.period.lock`) — reason mandatory, recorded with `lockedBy/lockedAt/lockReason`.
- **Unlock / reopen** (Q8, default pending owner ratification): `POST .../unlock {reason}` — **only `accounting.period.override` holders** (SUPER_ADMIN); reason mandatory; increments `reopenCount`; audited as `PERIOD_REOPENED` with before/after. Re-locking re-validates by simply re-running the same guarded transitions.
- Every posting date resolves its containing period server-side; posting into a missing period fails with a clear `NO_FISCAL_PERIOD` error (create the year first).

## Year-end closing procedure

1. Soft-close the **last period (December)** of the year (`POST /api/accounting/periods/:id/soft-close`).
2. Preview: `GET /api/accounting/periods/:id/closing-preview` — the revenue/expense account balances of the whole year through that period and the net result that will carry to Retained Earnings.
3. Close: `POST /api/accounting/periods/:id/close {reason}` (permission `accounting.period.lock`):
   - posts ONE closing journal (idempotency key `YEAR_CLOSE:<label>`): every revenue account with a balance is debited to zero, every expense account is credited to zero, and the **net result** carries to Retained Earnings (3200) — a profit credits 3200, a loss debits it;
   - the entry posts at the last instant of the last period with an explicit override reason (the period is SOFT_CLOSED), the year flips to `CLOSED`, and the last period becomes `LOCKED` (reason: "Year closed: …");
   - audited as `FISCAL_YEAR_CLOSED` with the closing entry number and net result.
4. After closing, the income statement for the full year is zero and the balance sheet's equity carries the result through 3200 — both are asserted by `tests/accounting-periods.test.ts`.

The closing entry follows the same immutability rules as every posting: it can never be edited; a correction is a reversal + new posting.
