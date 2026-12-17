# EXECUTION AND VERIFICATION RULES — PART 03 §9 + §10

## Execution tracking (Module F)

The operations coordinator records execution on behalf of the technician —
no separate mobile app in this phase.

### Execution record (`WorkExecution`, one per WO, updatable)

Actual arrival/start/end times, work performed, findings, notes,
recommendations, completion percentage (0–100), customer availability issues,
delay reason, on-hold reason. PATCHing start/end syncs the WO's
`actualStartDate`/`actualCompletionDate` columns in the same call.

### Execution events (`ExecutionEvent`, append-only)

`TECHNICIAN_ACCEPTED · TECHNICIAN_ARRIVED · WORK_STARTED · WORK_PAUSED ·
WORK_RESUMED · WORK_COMPLETED · CUSTOMER_NOT_AVAILABLE ·
ADDITIONAL_WORK_REQUIRED · CORRECTION`

Every event stores: type, timestamp (`occurredAt`), acting user, technician
(where applicable) and notes. Events drive the status machine:

| Event | Status effect | Extra validation |
|---|---|---|
| TECHNICIAN_ACCEPTED | → ACCEPTED_BY_TECHNICIAN | (accept endpoint) |
| TECHNICIAN_ARRIVED | records arrival | WO must be on site phase |
| WORK_STARTED | → IN_PROGRESS | records actual start |
| WORK_PAUSED | → ON_HOLD | **on-hold reason mandatory** |
| WORK_RESUMED | → IN_PROGRESS | clears on-hold reason |
| CUSTOMER_NOT_AVAILABLE | → PENDING_CUSTOMER | — |
| ADDITIONAL_WORK_REQUIRED | informational | — |
| WORK_COMPLETED | (completion endpoint) | — |

**Immutability**: no route updates or deletes events — the API simply does
not expose such operations (verified by test). **Corrections** are new
`CORRECTION` events that must reference the corrected event and carry a
mandatory `correctionReason`.

### Photos

Before/during/after photos attach through the operational attachment channel
with categories: `/api/attachments/EXECUTION/:woId?category=BEFORE|DURING|AFTER`
(write: `execution.update`).

## Completion (Module G)

A technician reporting completion does NOT mean the company accepted the job.

### Checklist

Configurable per service category (`CompletionChecklistItem`; seeded with 10
defaults per seeded category, managed via `/api/completion-checklists`,
permission `work_orders.checklist.manage`). The submission validates that
**every active item for the WO's category is checked** — otherwise
`400 CHECKLIST_INCOMPLETE` and the WO stays IN_PROGRESS.

### Completion report (`WorkCompletion`, one per WO)

Work performed, parts replaced (free text — no stock transactions),
outstanding issues, recommendations, test results, technician comments,
customer comments, checklist snapshot (JSON), completion timestamp,
submitter. Submitting:

- creates a `WORK_COMPLETED` execution event,
- sets execution completion to 100% and the actual end time,
- moves the WO to COMPLETED (transactional).

A rejected completion is marked `REJECTED` with the reason (history kept);
a corrected report can then be resubmitted.

## Verification

By an authorized supervisor on COMPLETED/PENDING_VERIFICATION with a
submitted completion record:

- **Approve** (`verification.approve`) → `VERIFIED` decision recorded, WO →
  VERIFIED, observations and corrective actions stored.
- **Reject** (`verification.reject`) → **reason mandatory**; `REJECTED`
  decision recorded, the completion marked rejected, WO returns to
  IN_PROGRESS for corrective work. The full decision history stays on the
  WO (`verifications` list).
- **Close** (`work_orders.close`) → VERIFIED → CLOSED only, and only with a
  completion record AND a VERIFIED decision on file. Any other exit from an
  unfinished job is the authorized cancellation path (mandatory reason).

Every decision, submission and event lands in the immutable audit trail.
