# WORK ORDER RULES — PART 03 §6

## Creation paths

1. **Conversion** (the normal path): from a request in
   `APPROVED_FOR_EXECUTION`. Requires `work_orders.create` **and**
   `service_requests.convert`. The request flips to `CONVERTED_TO_WORK_ORDER`
   inside the same transaction that creates the WO. A second WO from the same
   request requires an explicit `additionalReason` (409 otherwise).
2. **Standalone**: allowed only with a mandatory `standaloneReason`
   justification (schema-validated) and `work_orders.create`. The reason is
   stored on the WO and audited.

Both paths validate: active customer, property belongs to that customer
(`PROPERTY_CUSTOMER_MISMATCH`), category in tenant, service in category.

## Numbers

Server-side from the `WORK_ORDER` sequence (`WO`, 5 digits), atomic
allocator — unique under concurrency, not guaranteed gap-free.

## Types

INSPECTION · CORRECTIVE_MAINTENANCE · PREVENTIVE_MAINTENANCE · EMERGENCY ·
FOLLOW_UP. (Preventive *scheduling/contract automation* is out of scope.)

## Status machine (server-enforced)

| From | To | Permission | Reason |
|---|---|---|---|
| DRAFT | PENDING_APPROVAL | work_orders.update | — |
| DRAFT / PENDING_APPROVAL / APPROVED / READY_FOR_ASSIGNMENT | CANCELLED | work_orders.cancel | required |
| PENDING_APPROVAL | APPROVED | work_orders.approve | — (approval reference optional, recorded) |
| PENDING_APPROVAL | DRAFT | work_orders.update | — |
| APPROVED | READY_FOR_ASSIGNMENT | work_orders.update | — |
| ASSIGNED | SCHEDULED | scheduling.create (slot endpoint) | — |
| ASSIGNED / SCHEDULED | READY_FOR_ASSIGNMENT | assignments.update | required (release) |
| ASSIGNED/SCHEDULED/ACCEPTED/IN_PROGRESS/ON_HOLD/PENDING_* | PENDING_CUSTOMER / PENDING_PARTS / ON_HOLD | work_orders.update | required |
| ON_HOLD / PENDING_CUSTOMER / PENDING_PARTS | IN_PROGRESS | work_orders.update | — |
| ASSIGNED/SCHEDULED | ACCEPTED_BY_TECHNICIAN | assignments.update (accept endpoint) | — |
| ACCEPTED/SCHEDULED/ASSIGNED/…/PENDING_* | IN_PROGRESS | execution.update (WORK_STARTED event) | — |
| IN_PROGRESS | COMPLETED | execution.complete (completion endpoint) | checklist required |
| COMPLETED | PENDING_VERIFICATION | execution.update | — |
| COMPLETED / PENDING_VERIFICATION | VERIFIED | verification.approve | — |
| COMPLETED / PENDING_VERIFICATION | IN_PROGRESS | verification.reject | required |
| VERIFIED | CLOSED | work_orders.close | — |

Anything else → `409 INVALID_TRANSITION`. Moves owned by the assignment /
scheduling / execution endpoints are not reachable through the generic
transition route — the map and the endpoints cannot contradict each other.

## Closure safeguard

`CLOSED` requires **both** a submitted completion record and a `VERIFIED`
decision (`409 CLOSURE_REQUIREMENTS_MISSING` otherwise). The only path out
of an unfinished job is the authorized cancellation (mandatory reason).

## Other rules

- WOs in CLOSED/CANCELLED accept no edits, events or assignments.
- `approvedBy`, `approvalDate`, `approvalReference` are recorded at approval.
- Required skills (join table `WorkOrderSkill`) feed the assignment
  eligibility check.
- Work-order documents/photos attach via `/api/attachments/WORK_ORDER/:id`
  (`work_orders.update` to write).
- Every significant action is audited (`GET /api/work-orders/:id/activity`).
