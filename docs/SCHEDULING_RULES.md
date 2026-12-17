# SCHEDULING RULES — PART 03 §8

## Model

A **slot** (`WorkOrderSchedule`) is one appointment: technician, start, end,
notes. Rescheduling does not edit rows — it supersedes the previous slot
(`supersededAt`) and appends a new one carrying a mandatory
`rescheduleReason`. The full slot history stays queryable
(`GET /api/scheduling/work-orders/:woId/slots`). Only one ACTIVE slot may
exist per work order (`409 ALREADY_SCHEDULED` — use reschedule).

## Who can be scheduled

The slot owner must be the WO's assigned primary technician with an active
assignment (`409 NO_ASSIGNED_TECHNICIAN`), and the WO must be in ASSIGNED,
SCHEDULED or ACCEPTED_BY_TECHNICIAN (`409 WO_NOT_SCHEDULABLE`). Creating the
first slot moves the WO to SCHEDULED in the same transaction.

## Validation per slot

1. **Availability in the company timezone** — the local calendar day of the
   slot start is computed from `localization.timezone` (default
   `Africa/Cairo`, configurable in Settings). PART 02 availability logic
   (technician status + weekly schedule + leave) is evaluated for that day.
2. **Overlap detection** — any other active slot for the same technician
   intersecting `[start, end)` is a conflict (open intervals: back-to-back
   slots are allowed).

Conflicts → `409 SCHEDULING_CONFLICT` with both reasons listed.

## Overrides

`scheduling.override` + a mandatory reason bypass conflicts, recorded on the
slot (`overrideReason`) and in the audit trail. Without the permission the
override attempt is 403.

## Rescheduling

`scheduling.update`, mandatory reason, full validation again (override
possible). Both rows remain: the old one with `supersededAt`, the new one
active.

## Views

- `GET /api/scheduling/calendar?from&to&technicianId` — active slots with
  WO, customer, property, planned vs. actual dates.
- `GET /api/scheduling/unassigned` — WOs without a technician.
- `GET /api/scheduling/overdue` — WOs past planned completion, still open.
- The UI adds a day/week calendar, technician filter, priority badges and
  scheduled-vs-actual dates on the WO detail page.

## Multi-branch readiness

Nothing in the rules hardcodes El Gouna or any location: the timezone comes
from tenant settings and all data is tenant-scoped, so additional branches
only need their own configuration.
