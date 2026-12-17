# LEDGERS AND AGING — OOS Maintenance ERP (PART 05)

## General ledger

`GET /api/accounting/ledger?accountId&from&to` (permission `accounting.ledger.view`) returns, for one account over `[from, to]`:

- `openingBalance` — signed net movement (base currency) of all POSTED entries strictly **before** `from`;
- `movements` — one row per journal line (POSTED entries only, DRAFT excluded), each carrying the journal entry number, posting date, debit/credit, and a **running balance** computed from the opening balance;
- `closingBalance` — the final running balance; `opening + Σ(debit − credit) = closing` (asserted by tests).

Every movement links to its journal entry (drill-down: the frontend navigates to the entry detail page; the API exposes the entry id).

## Subledgers (open items)

Three sub-ledger tables exist: `CustomerOpenItem` (AR), `SupplierOpenItem` (AP), `TechnicianOpenItem` (payables). Each row is document-linked: `originType` + `originId` (+ `originNumber`), `dueDate`, `originalAmount`, `openAmount`, `currency` (base-currency exposure), `status OPEN|SETTLED|CANCELLED`, and the journal entry that created it.

**In PART 05 only technician open items are created** — when an approved incentive posts (Q6). Due date = approval date (settlement terms arrive with PART 06 documents; documented assumption). Deductions do not create open items: they are **withheld recoveries** that reduce the payable at settlement.

Customer and supplier open items hold no rows until PART 06 documents exist; their aging endpoints and reconciliation invariants are live from day one (and assert to zero/empty now).

## Aging

`GET /api/accounting/aging/customers | suppliers | technicians?asOf=` returns the classic buckets by `dueDate` vs the as-of date:

| Bucket | Days overdue |
|---|---|
| 0–30 | ≤ 30 |
| 31–60 | 31–60 |
| 61–90 | 61–90 |
| 90+ | > 90 |

The response contains per-bucket totals with per-party subtotals and a full `detail` list (party, due date, days overdue, bucket, open amount, origin).

## Control-account reconciliation

`GET /api/accounting/reconciliation` asserts the subledger/control invariants (permission `accounting.ledger.view`):

- AR control `1200` balance = Σ customer open items — both zero in PART 05 (no AR documents yet);
- AP control `2110` balance = Σ supplier open items — likewise zero;
- **Technician payable `2120` (credit balance) = Σ technician open items − posted deductions not yet applied at settlement** (`subledgerFormula: "open items - unapplied deductions (credit balance)"`). This is the documented formula reconciling the control account to the sub-ledger while deductions exist.

All three are asserted in `tests/accounting-events.test.ts` and on the accounting dashboard.

**Opening balances caveat (Q7):** an opening-balance journal may post AR/AP control balances directly; those lines carry no party dimension, so they do not create open items. Until PART 06 replaces them with real opening documents, reconciliation shows the difference — the owner should open AR/AP balances per party when documents exist.
