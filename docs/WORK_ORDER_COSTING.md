# PART 08 - Work-Order Costing (Labour, Parts, Margin)

Read-only costing layer on top of existing modules. PART 08 adds **no accounting posting for labour** (no payroll accrual yet - that belongs to the payroll part owned by another engineer); every figure below is derived from data other modules already own or from the new `WorkOrderLabour` table.

## 1. Labour entries (`WorkOrderLabour`)

One row = one technician's hours on one day of a work order.

| Field | Rules |
|---|---|
| `technicianId` | must exist in the tenant and be `ACTIVE` (`INVALID_REFERENCE` / `TECHNICIAN_INACTIVE`) |
| `workDate` | any date; filtered by the report range |
| `hours` | `> 0`, at most 2 decimals (`INVALID_HOURS`) |
| `hourlyRate` | explicit value, or the `labour.defaultHourlyRate` setting |
| `amount` | computed: `round(hours x hourlyRate, 2)`, never `<= 0` |
| `notes` | optional |

The setting `labour.defaultHourlyRate` (settings module `labour`, seeded `0.00`) means **not configured**: when no explicit rate is supplied the API rejects the entry with `HOURLY_RATE_REQUIRED`, so hours can never be costed at zero silently. Configure it under Settings (`PUT /api/settings/labour`).

Every create / update / delete is written to the audit log (`WO_LABOUR_CREATED` / `WO_LABOUR_UPDATED` / `WO_LABOUR_DELETED`, entity type `WorkOrderLabour`). Labour cannot be **created** on a `CANCELLED` work order (`INVALID_STATE`); edits and deletes are allowed so mistakes can be corrected with a full audit trail.

### Endpoints (all tenant-scoped)

| Endpoint | Permission | Notes |
|---|---|---|
| `GET /api/work-orders/:id/labour` | `work_orders.view` | `{items, total}` newest first, technician joined |
| `POST /api/work-orders/:id/labour` | `work_orders.update` | `{technicianId, date, hours, hourlyRate?, notes?}` |
| `PATCH /api/work-orders/:id/labour/:labourId` | `work_orders.update` | partial; amount recomputed |
| `DELETE /api/work-orders/:id/labour/:labourId` | `work_orders.update` | hard delete (audit keeps the values) |

## 2. Cost summary - `GET /api/work-orders/:id/cost` (`work_orders.view`)

| Figure | Definition |
|---|---|
| `partsCost` | sum of `StockIssue.costTotal` linked to the work order with status `POSTED` (posted, **non-reversed** issues; a reversal moves the issue to `REVERSED` and drops out of the total) |
| `labourCost` | sum of `WorkOrderLabour.amount` |
| `totalCost` | `partsCost + labourCost` |
| `revenue` | sum of `CustomerInvoiceLine.lineTotal` of invoices with `workOrderId` = this work order and status `ISSUED` / `PARTIALLY_PAID` / `PAID`; `isInformational` lines excluded; **null when no issued invoice is linked** |
| `margin` | `revenue - totalCost`; **null while revenue is null** |

Notes:

- Revenue is the **net line total** (VAT is excluded - the invoice tax is not earned margin).
- DRAFT / PENDING_APPROVAL / VOID invoices do not count; a work order with only an unissued invoice reports `revenue: null` and `margin: null`.
- The response also lists the posted stock issues (`partsIssues`) and the issued invoices (`invoices`) so the UI can show the breakdown.

## 3. Report - `GET /api/reports/work-order-costing?from&to&page&limit&format=json|csv` (`work_orders.view`)

Period report over the **activity dates**:

- A work order is included when it has any labour entry (`workDate` in range), any stock issue (`issueDate` in range) or any issued invoice (`issueDate` in range) inside `[from, to]`.
- Each row filters the same way: `partsCost` counts only posted issues dated in range, `labourCost` only labour entries dated in range, `revenue` only issued invoices dated in range.
- `marginPercent` = `margin / revenue x 100` (2 dp, null when revenue is null/zero).
- Response: `{items, total, page, limit, from, to, totals}` where `totals` sums the columns. `format=csv` returns `text/csv` (header row, one row per work order, TOTAL row) - same contract as the PART 05 report exports.
- `from <= to` is enforced (`INVALID_RANGE`).

## 4. Frontend

- **Costing tab** on the work-order detail page (Overview / Costing tabs): totals cards (parts, labour, total, revenue, margin), the posted stock issues behind the parts cost, the labour table with add / edit / delete for `work_orders.update` holders.
- **Work-Order Costing** report page (`/operations/costing`, sidebar group Operations, permission `work_orders.view`): date range, per-work-order table, grand totals, CSV export.

## 5. Permissions and multi-tenancy

- Reads (labour list, cost summary, report) need `work_orders.view`; writes (labour CRUD) need `work_orders.update`. No new permission codes - PART 08 reuses the PART 03 catalog.
- Every query filters `tenantId`; a work order of another tenant is invisible (404) and its labour rows never appear in another tenant's report.

## 6. Known limitations (PART 08 costing)

- Labour entries are costing data only - they do not post to the GL, accrue technician payables, or touch technician incentives.
- Parts cost is the moving weighted-average cost at issue time (PART 07 valuation); a later re-costing would not retro-fit closed periods.
- Revenue counts **issued invoice lines**; inspection-fee deductions, credit notes and unlinked (manually created) invoices are outside this calculation.
- No per-technician cost split inside a work order beyond the labour entry list.
