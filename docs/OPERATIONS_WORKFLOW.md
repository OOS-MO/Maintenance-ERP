# OPERATIONS WORKFLOW — PART 03

The operational lifecycle from the moment a customer contacts the company to
the moment the job is closed. Every step is backend-validated; arrows that do
not appear here are rejected by the server.

```
Customer contact (7 sources)
        │
        ▼
  SERVICE REQUEST (NEW)                                  ── Module A
        │ review desk (service_requests.review)
        ├──────────────► UNDER_REVIEW
        │                     │
        │      ┌──────────────┼───────────────┬─────────────────┐
        │      ▼              ▼               ▼                 ▼
        │  AWAITING_CUST   INSPECTION_REQ   READY_FOR_OPER_APPROVAL   PENDING_COMMERCIAL_APPROVAL
        │  INFO            │     │               │                        (handoff → PART 04)
        │      │           │     │ inspections (Module B)                   only cancel/return
        │      └───────────┘     │ results auto-drive status                to review possible
        │                        ▼
        │                 APPROVED_FOR_EXECUTION (review)
        │                        │
        │                        │ convert (service_requests.convert
        │                        │ + work_orders.create)
        ▼                        ▼
     REJECTED / CANCELLED   WORK ORDER (DRAFT)             ── Module C
                                │
                                ▼ submit (work_orders.update)
                          PENDING_APPROVAL
                                │ approve (work_orders.approve, ref recorded)
                                ▼
                            APPROVED → READY_FOR_ASSIGNMENT (release)
                                │
                                │ assign technician (Module D)
                                ▼
                            ASSIGNED ── schedule slot (Module E) ──► SCHEDULED
                                │                                      │
                                │        acceptance (assignments.update)
                                ▼                                      ▼
                                └────────► ACCEPTED_BY_TECHNICIAN ◄──────┘
                                               │
                                               │ WORK_STARTED event (Module F)
                                               ▼
                                          IN_PROGRESS ◄──► ON_HOLD / PENDING_CUSTOMER / PENDING_PARTS
                                               │
                                               │ completion report (execution.complete,
                                               │ category checklist must be complete)
                                               ▼
                                           COMPLETED
                                               │ submit for verification (execution.update)
                                               ▼
                                       PENDING_VERIFICATION
                                          │            │                     ── Module G
                            verify      │            │ reject (mandatory reason)
                     (verification.approve)          (verification.reject)
                                         ▼            ▼
                                      VERIFIED     back to IN_PROGRESS
                                         │
                                         │ close (work_orders.close)
                                         ▼
                                       CLOSED
```

## Principles enforced everywhere

1. **Every status move is validated server-side** against a transition map;
   each map entry names the permission and whether a reason is mandatory.
2. **Atomicity**: request→WO conversion, assignment reassignment, event
   creation with status moves, completion + status change, verification +
   rejection bookkeeping all run inside database transactions.
3. **History is never rewritten**: assignments end (never deleted), slots are
   superseded (never edited), execution events are append-only (corrections
   are new `CORRECTION` events referencing the original), and every
   significant action lands in the immutable audit trail.
4. **Reasons where they matter**: rejection, cancellation, hold, override,
   reassignment, rescheduling and corrections all require a documented
   reason.
5. **Commercial handoff**: `PENDING_COMMERCIAL_APPROVAL` exists purely as the
   entry point for PART 04; PART 03 cannot approve pricing (there is none).
