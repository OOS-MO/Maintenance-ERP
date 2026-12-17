// Shared building blocks for PART 05 accounting pages. Follows the
// PART 01-04 visual identity (same badge/table/button classes).
import { Link } from "react-router";
import { humanize } from "./master";

// ------------------------- Status chips -------------------------

const ACCOUNTING_TONES: Record<string, string> = {
  // journal entry statuses
  DRAFT: "bg-slate-100 text-slate-600",
  POSTED: "bg-emerald-100 text-emerald-700",
  REVERSED: "bg-purple-50 text-purple-700",
  // event queue statuses
  PENDING: "bg-amber-100 text-amber-700",
  PENDING_POLICY: "bg-purple-50 text-purple-700",
  FAILED: "bg-red-100 text-red-700",
  SKIPPED_BY_RULE: "bg-slate-200 text-slate-600",
  // period / year statuses
  OPEN: "bg-emerald-100 text-emerald-700",
  SOFT_CLOSED: "bg-amber-100 text-amber-700",
  LOCKED: "bg-red-100 text-red-700",
  CLOSED: "bg-slate-200 text-slate-600",
  // posting-rule / account statuses
  ACTIVE: "bg-emerald-100 text-emerald-700",
  DISABLED: "bg-slate-200 text-slate-600",
  INACTIVE: "bg-slate-200 text-slate-600",
  // remittance statuses
  RECEIVED: "bg-emerald-100 text-emerald-700",
  CANCELLED: "bg-slate-200 text-slate-600",
};

export function AccountingChip({ value }: { value: string | null | undefined }) {
  if (!value) return <span className="badge bg-slate-100 text-slate-400">—</span>;
  return <span className={`badge ${ACCOUNTING_TONES[value] ?? "bg-slate-100 text-slate-600"}`}>{humanize(value)}</span>;
}

// ------------------------- Source labels -------------------------

/** Human label for a journal entry source type (PART 05 §7). */
export function sourceLabel(sourceType: string): string {
  switch (sourceType) {
    case "INSPECTION_FEE_COLLECTION":
      return "Inspection fee";
    case "INSPECTION_FEE_WAIVER_REVERSAL":
      return "Inspection fee waiver reversal";
    case "INSPECTION_FEE_CANCEL_REVERSAL":
      return "Inspection fee cancel reversal";
    case "TECHNICIAN_REWARD":
      return "Technician incentive";
    case "TECHNICIAN_CASH_REMITTANCE":
      return "Technician cash remittance";
    case "MANUAL":
      return "Manual";
    case "OPENING_BALANCE":
      return "Opening balance";
    default:
      return humanize(sourceType);
  }
}

// ------------------------- Accounting events panel -------------------------

/** One row of the `accounting` array returned by the fee/reward detail
 * endpoints (GET /api/inspection-fees/:id, GET /api/rewards/:id). */
export interface AccountingEventRef {
  id: string;
  eventType: string;
  status: string;
  journalEntry: { id: string; entryNumber: string; status: string } | null;
  lastError: string | null;
}

/** Shared "Accounting" section for the inspection-fee / reward detail
 * panels: per-event status badge, journal entry link, lastError in red. */
export function AccountingEventsPanel({ events }: { events: AccountingEventRef[] }) {
  if (events.length === 0) {
    return <p className="text-sm text-slate-400">No accounting events recorded for this document yet.</p>;
  }
  return (
    <ul className="space-y-2">
      {events.map((e) => (
        <li key={e.id} className="rounded border border-slate-100 px-3 py-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-sm text-slate-700">{sourceLabel(e.eventType)}</div>
            <AccountingChip value={e.status} />
          </div>
          <div className="mt-1 text-xs text-slate-500">
            {e.journalEntry ? (
              <>
                Journal entry{" "}
                <Link className="font-mono text-blue-700 hover:underline" to={`/accounting/journal-entries/${e.journalEntry.id}`}>
                  {e.journalEntry.entryNumber}
                </Link>{" "}
                (<span className="text-slate-400">{humanize(e.journalEntry.status)}</span>)
              </>
            ) : (
              "No journal entry yet"
            )}
          </div>
          {e.lastError ? <div className="mt-1 text-xs text-red-700">{e.lastError}</div> : null}
        </li>
      ))}
    </ul>
  );
}
