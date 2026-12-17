# COMMERCIAL APPROVAL WORKFLOW — PART 04 §10

## Why commercial approval exists

A work order commits company resources and creates a receivable. Before
execution, the company must know **whether the customer has approved the
price** (quotation decision) or the work is **explicitly authorized
without charge** (waiver / emergency). PART 04 enforces this at three
levels: quotation state, request state and the execution gate.

## The chain

```
ServiceRequest ── QUO created (optional link) ──► Quotation
      │                                                 │
      │ (on READY_FOR_OPERATIONAL_APPROVAL:              │ submit / send
      │  submit or send auto-hands the request to        ▼
      │  PENDING_COMMERCIAL_APPROVAL)          internal approval (optional)
      │                                                 │
      │                                    SENT ── human decision ──►
      │                                       APPROVED / REJECTED
      ▼                                                 ▼
PENDING_COMMERCIAL_APPROVAL ──(approved)──► APPROVED_FOR_EXECUTION
      │       │                                           │
      │       └──► UNDER_REVIEW (rejected/expired)        │ convert
      │                                                   ▼
      └──► APPROVED_FOR_EXECUTION (waiver, zero charge)  WorkOrder
                                                          (quotationId,
              approvalReference, approvedBy, approvalDate)
```

1. **Auto handoff** — submitting or sending a quotation whose linked
   request sits on the operational approval desk
   (`READY_FOR_OPERATIONAL_APPROVAL`) flips the request to
   `PENDING_COMMERCIAL_APPROVAL` in the same transaction. A reviewer can
   also hand off manually from the review desk (`REQUEST_COMMERCIAL_
   HANDOFF`, `service_requests.review`).
2. **Customer decision** — recording `CUSTOMER_APPROVED` flips a linked
   request in `PENDING_COMMERCIAL_APPROVAL` to `APPROVED_FOR_EXECUTION`.
   `CUSTOMER_REJECTED`/expiry returns it to `UNDER_REVIEW` (reason
   mandatory). Nothing is automatic — the decision is a human record
   with channel, contact, reason and evidence.
3. **Zero-charge waiver** — an authorized officer (needs both
   `quotations.waive` and `quotations.customer_decision.record`) may
   move `PENDING_COMMERCIAL_APPROVAL` → `APPROVED_FOR_EXECUTION`
   directly, bypassing the customer decision; the mandatory reason is
   stored in the audit trail.
4. **Conversion gate** — `quotations/:id/convert` requires the
   quotation `CUSTOMER_APPROVED` *and* the linked request
   `APPROVED_FOR_EXECUTION` (`409 REQUEST_NOT_APPROVED`). It creates or
   links the work order and flips the request to
   `CONVERTED_TO_WORK_ORDER`, exactly once (advisory lock).

## Internal approval & the four-eyes principle

Quotations under `settings.quotations.autoSendMaxAmount` require
internal approval (`DRAFT → PENDING_INTERNAL_APPROVAL`). With
`segregationOfDuties` enabled (Settings → Pricing), the internal
approver (`quotations.approve_internal`) must differ from the quotation
creator — the server rejects self-approval with `403
SOD_VIOLATION`. Both are configurable; the Gouna plan ships with
segregation ON and `autoSendMaxAmount = 0` (all quotations approved
internally).

## Execution gates on the work order

- `requireApprovalBeforeExecution` (default on): a work order without an
  approved quotation cannot start execution (`IN_PROGRESS` etc. blocked,
  `409 EXECUTION_NOT_APPROVED`).
- **Emergency exception**: `EMERGENCY` priority work orders may be
  created without prior approval when the coordinator holds
  `work_orders.execute_without_approval`; the flag
  `executedWithoutApproval` is stamped on the WO, the reason is
  mandatory, and the work order appears on the Commercial Dashboard's
  *"executed without approval"* list until a quotation is attached
  (retroactive commercial closure).
- **Supplemental work**: if the WO requires additional work
  (`supplementalRequired`), completion is blocked
  (`blockCompletionOnAdditionalWork`) until a quotation for the
  additional work is approved — the coordinator can close it with a
  documented waiver reason.
- The WO detail page shows the linked quotation (number, revision,
  totals, status) and the gate state; the request detail page shows the
  quotation panel and the `PENDING_COMMERCIAL_APPROVAL` actions.

## Commercial dashboard

`GET /api/commercial/dashboard` (`commercial_dashboard.view`) aggregates
the commercial KPIs: quotation counts by status, monthly quoted vs
converted value, pending decisions, overdue (`validUntil` passed but
still SENT), executed-without-approval work orders, inspection-fee
collection stats, and realized vs quoted margin per completed work
order (variance report `GET /api/commercial/dashboard/variance/:woId`).
