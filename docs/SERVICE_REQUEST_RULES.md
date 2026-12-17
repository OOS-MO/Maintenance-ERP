# SERVICE REQUEST RULES — PART 03 §4

## Document

- Numbers are allocated server-side from the `SERVICE_REQUEST` sequence
  (prefix `SR`, 5 digits) using the atomic allocator (unique under
  concurrency; not guaranteed gap-free).
- A request references a customer, one of the customer's properties
  (validated server-side: `PROPERTY_CUSTOMER_MISMATCH`), an optional unit, a
  service category and an optional service type belonging to that category.

## Sources

PHONE · WHATSAPP · FACEBOOK · EMAIL · WEBSITE · WALK_IN · OTHER.
WhatsApp/Facebook are manual registrations only; no API integration in this
phase.

## Priorities

LOW · NORMAL · HIGH · URGENT · EMERGENCY.

## Review workflow (server-enforced transitions)

| From | Allowed to | Permission | Reason |
|---|---|---|---|
| NEW | UNDER_REVIEW, AWAITING_CUSTOMER_INFORMATION, INSPECTION_REQUIRED, PENDING_COMMERCIAL_APPROVAL, CANCELLED | review | cancel: required |
| NEW | REJECTED | reject | required |
| UNDER_REVIEW | AWAITING_CUSTOMER_INFORMATION, INSPECTION_REQUIRED, READY_FOR_OPERATIONAL_APPROVAL, PENDING_COMMERCIAL_APPROVAL | review | — |
| UNDER_REVIEW | REJECTED, CANCELLED | reject / review | required |
| AWAITING_CUSTOMER_INFORMATION | UNDER_REVIEW, INSPECTION_REQUIRED, READY_FOR_OPERATIONAL_APPROVAL | review | — |
| INSPECTION_REQUIRED | UNDER_REVIEW, AWAITING_CUSTOMER_INFORMATION, READY_FOR_OPERATIONAL_APPROVAL, PENDING_COMMERCIAL_APPROVAL | review | — |
| READY_FOR_OPERATIONAL_APPROVAL | APPROVED_FOR_EXECUTION, PENDING_COMMERCIAL_APPROVAL, INSPECTION_REQUIRED | review | — |
| PENDING_COMMERCIAL_APPROVAL | UNDER_REVIEW, CANCELLED only | review | cancel: required |
| APPROVED_FOR_EXECUTION | CANCELLED (conversion endpoint owns CONVERTED_TO_WORK_ORDER) | review | required |

Anything not in the table → `409 INVALID_TRANSITION`. Terminal states
(CONVERTED_TO_WORK_ORDER, REJECTED, CANCELLED) accept no transitions and no
edits.

## Other rules

- **Every incoming request is reviewed by an authorized employee** before it
  becomes approved operational work — no request can reach a work order
  without passing `READY_FOR_OPERATIONAL_APPROVAL → APPROVED_FOR_EXECUTION`.
- **Rejection/cancellation reasons are mandatory** and stored on the request
  (`rejectionReason`, `cancellationReason`) plus in the audit trail.
- **Attachments** (`/api/attachments/SERVICE_REQUEST/:id`) require
  `service_requests.update` to write, `service_requests.view` to read.
- **PENDING_COMMERCIAL_APPROVAL** is a controlled handoff for PART 04
  (quotations/pricing). PART 03 cannot move it forward.
- **Activity history** is served from the immutable audit log
  (`GET /api/service-requests/:id/activity`).
- Inspection results auto-drive the request while it sits on a review desk:
  `NO_INSPECTION_REQUIRED`/`INSPECTION_COMPLETED` → READY_FOR_OPERATIONAL_APPROVAL,
  `ADDITIONAL_INSPECTION_REQUIRED` → INSPECTION_REQUIRED,
  `CUSTOMER_INFORMATION_REQUIRED` → AWAITING_CUSTOMER_INFORMATION,
  `REQUIRES_COMMERCIAL_REVIEW` → PENDING_COMMERCIAL_APPROVAL.
  `NOT_SERVICEABLE` never auto-rejects — only a reviewer with
  `service_requests.reject` may reject.
