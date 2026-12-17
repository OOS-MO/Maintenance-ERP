# TECHNICIAN ASSIGNMENT RULES — PART 03 §7

## Entity

Technicians are the PART 02 `Technician` records — there is no second
technician entity. Assignment history is a row set (`WorkOrderAssignment`):
reassignment ENDS the previous row (`REASSIGNED`, `endedAt`) and appends a
new one. Rows are never deleted; `GET /api/work-orders/:id/assignments`
returns the full history.

## Assignment record

Technician (primary or helper), assigning user, assignment date/time,
expected duration (minutes), notes, acceptance (`PENDING_ACCEPTANCE` →
`ACCEPTED` via the accept endpoint, which also appends a
`TECHNICIAN_ACCEPTED` execution event and moves the WO to
`ACCEPTED_BY_TECHNICIAN`), end state, and `overrideReason` when conflicts
were bypassed.

## Eligibility validation (all six §7 checks, server-side)

1. **Technician is ACTIVE** — any other status (INACTIVE, SUSPENDED,
   ON_LEAVE, UNAVAILABLE) is a violation.
2. **Required skills** — every skill on the WO must be covered by the
   technician's specialization or secondary skills. Skipped only when the WO
   declares no skills ("where skill data exists").
3. **Weekly availability** — the planned start day must be an active day in
   the technician's PART 02 work schedule (no schedule = available).
4. **Leave records** — pending/approved leave overlapping the planned window
   is a violation.
5. **Overlapping assignments** — active assignments on other work orders
   whose windows overlap the planned window are violations.
6. **Employment type** — EMPLOYEE and INDEPENDENT_CONTRACTOR are both
   allowed; the type is recorded on the assignment for the record.

Violations → `409 ASSIGNMENT_CONFLICT` listing every failed check.

## Overrides

Bypassing conflicts requires **all** of: `assignments.override` permission, a
mandatory reason, the acting user identity, a timestamp, and an audit record
(stored on the row as `overrideReason` and in the audit log with the exact
conflict codes that were bypassed). Without the permission, an override
attempt is `403 FORBIDDEN` even with a reason.

## Reassignment

Replacing an active assignment requires a mandatory
`reassignmentReason` (400 otherwise). The previous row becomes `REASSIGNED`
in the same transaction that creates the new one.

## Concurrency

Two racing assignment calls for the same technician serialize on a
transaction-scoped PostgreSQL advisory lock keyed by the technician id
(`pg_advisory_xact_lock`), so the overlap check-then-insert sequence cannot
admit both. Verified by a test that fires two parallel assignments — exactly
one succeeds.

## State gating

Assignments are only accepted for WOs in READY_FOR_ASSIGNMENT, ASSIGNED,
SCHEDULED or ACCEPTED_BY_TECHNICIAN (`409 WO_NOT_ASSIGNABLE` otherwise).
A first primary assignment moves the WO READY_FOR_ASSIGNMENT → ASSIGNED.

## Out of scope

No payroll, no payment calculation, no settlement (PART 03 §7 explicit).
