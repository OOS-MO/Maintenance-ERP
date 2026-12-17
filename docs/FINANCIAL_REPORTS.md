# FINANCIAL REPORTS — OOS Maintenance ERP (PART 05)

All reports are computed **server-side from POSTED journal lines only** (DRAFT entries excluded), in **base currency (EGP)**, with Decimal arithmetic. Date filters are inclusive/exclusive as documented; `?format=csv` streams a CSV download (authenticated fetch; the frontend downloads via an object URL).

## Trial balance — `GET /api/accounting/reports/trial-balance?asOf=`

Per account: debit, credit, net and balance side, over all posted entries with `entryDate < asOf + 1 day`. The report returns `totalDebit`, `totalCredit` and a `balanced` flag — **Σ debits = Σ credits must always hold** (tested after a randomized sequence of postings). "As of date" (default view) and period windows (use `from`/`to` on the journal-entry filters) are both supported.

## Income statement — `GET /api/accounting/reports/income-statement?from&to&costCenterId?`

Revenue accounts (credit balances) and expense accounts (debit balances) with `entryDate ∈ [from, to)`, optional cost-center filter (Q9: service-category dimension), totals and `netIncome = totalRevenue − totalExpenses`. Net income flows into the balance sheet's current result (tested) and into Retained Earnings at year-end closing.

## Balance sheet — `GET /api/accounting/reports/balance-sheet?asOf=`

Assets, liabilities, and equity account balances plus **"Retained earnings — current result"**: the net income accumulated to the as-of date (closed into 3200 only at year end). The report asserts **assets = liabilities + equity** and returns `balanced` (tested, including after mixed postings). As-of filters are exact: an earlier date sees strictly the postings before it.

## Cash flow statement — `GET /api/accounting/reports/cash-flow?from&to`

**Direct method, derived from cash/bank GL movements** (`isCash`/`isBank` accounts): opening cash before `from`, per-flow inflows/outflows grouped by the offset account of each cash line (labeled by account code/type), net movement, and closing cash — reconciled to the cash/bank GL balances (`reconciled` flag, tested).

**Documented limitation (PART 05 scope):** operating/investing/financing classification and the indirect method arrive with PART 06 documents (payment references); the direct method is computed from what exists today — pure cash/bank postings — and nothing is invented. FX revaluation of cash balances is likewise deferred (accounts 4900/5450 exist for PART 06 settlement differences).

## Reconciliation invariants surfaced with the reports

- trial balance `balanced` (always true),
- balance sheet `balanced` (assets = liabilities + equity),
- cash flow `reconciled` (opening + movement = closing cash),
- clearing `reconciled` (see CLEARING_ACCOUNT.md),
- control accounts = subledger (see LEDGERS_AND_AGING.md).
