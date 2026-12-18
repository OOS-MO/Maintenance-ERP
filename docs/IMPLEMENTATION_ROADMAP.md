# IMPLEMENTATION ROADMAP — OOS Maintenance ERP

Status legend: ✔ delivered and regression-tested · ▶ next · ○ planned (not started)

| PART | Title | Status | Notes |
|---|---|---|---|
| PART 01 | Foundation (auth, RBAC, audit, settings, numbering, storage) | ✔ v0.1.0 | baseline |
| PART 02 | Master Data (customers, technicians, suppliers, inventory master, incentives) | ✔ v0.2.0 | technician payables groundwork |
| PART 03 | Operations (requests, inspections, work orders, execution, completion) | ✔ v0.3.0 | |
| PART 04 | Services Pricing & Quotations (prices, rules, inspection fees, quotations) | ✔ v0.4.0 | 31 test files / 243 tests |
| PART 05 | **Accounting Engine** (CoA, journals, periods, ledgers, clearing, reports) | ✔ v0.5.0 | 36 files / 316 tests; policy Q4 PENDING_POLICY |
| PART 06 | Finance Documents (customer invoices, receipts, payments, supplier bills, expenses) | ✔ v0.6.0 | 40 files / 361 tests; posting rules INVOICE ... EXPENSE |
| PART 07 | Inventory Transactions (receipts, issues, valuation, COGS) | ✔ v0.7.0 | 42 files / 383 tests; moving weighted average; INVENTORY_RECEIPT / COGS / ISSUE ACTIVE |
| PART 08 | Supplier-bill parts capitalisation + Work-order costing (labour, parts, margin) | ✔ v0.8.0 | 44 files / 400 tests; PARTS bill lines Dr Inventory 1400; WorkOrderLabour + costing report |
| PART 09 | Stock transfers, stock counts and adjustments | ✔ v0.9.0 | 46 files / 418 tests; TRF/CNT docs; transfers move stock with no journal; count net diff vs stockAdjust account |
| PART 10 | FIFO valuation (StockLayer, method setting, method lock) | ✔ v0.10.0 | 47 files / 425 tests; issueCost dispatches WA/FIFO; switch blocked while stock exists |
| PART 11 | BI dashboards + CSV exports (bi.view / BI_VIEWER) | ✔ v0.11.0 | 48 files / 432 tests; /api/bi operations / finance / inventory / technicians + /bi page |
| PART 12 | Notifications engine (templates, queue, retry, FAKE provider) | ✔ v0.12.0 | 49 files / 441 tests; email/SMS/WhatsApp via env-configured gateways; invoice/receipt/payment/schedule hooks |
| PART 13 | Hardening: backup/restore-test scripts, security review, user guide, Docker + compose, secret scan | ✔ v0.13.0 | no feature changes; flat production build fixed (tsconfig.build.json); repo + history secret scan clean |
| PART 13+ | Contracts, warranty, communications integrations, AI Engine & MCP | ○ planned | owned by other engineers |

**Open policy items waiting for the owner:**

- **Q4** — technician job share of collected money (rule `TECHNICIAN_JOB_SHARE`, status `PENDING_POLICY`, events queued; enabling = documented reversal + repost procedure in `docs/POSTING_RULES.md`).
- **Q8** — period override restricted to SUPER_ADMIN shipped as the proposed default; ratification requested in review.
- VAT treatment on inspection-fee postings carries no tax lines in PART 05 (fee documents have no tax fields); PART 06 documents bring VAT lines on accounts 2200/1300.
