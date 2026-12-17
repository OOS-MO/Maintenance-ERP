// PART 05 Module G: accounting event queue - every automatic posting goes
// through it (PENDING / PENDING_POLICY / FAILED / POSTED / SKIPPED_BY_RULE)
// with a retry action for FAILED / PENDING_POLICY events.
import { useState } from "react";
import { Link } from "react-router";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ErrorBanner, Pagination, Spinner } from "../../components/ui";
import { EmptyRow, PageHeader, fmtDateTime, humanize, useList } from "../../components/master";
import { AccountingChip, sourceLabel } from "../../components/accounting";

interface EventRow {
  id: string;
  eventType: string;
  sourceType: string;
  sourceId: string | null;
  sourceNumber: string | null;
  status: string;
  attempts: number;
  lastError: string | null;
  journalEntry: { id: string; entryNumber: string; status: string } | null;
  createdAt: string;
}

/** the events endpoint also returns per-status counts alongside the page */
type EventsData = PagedShape<EventRow> & { counts?: Record<string, number> };

interface PagedShape<T> {
  items: T[];
  total: number;
  page: number;
  limit: number;
}

const STATUS_FILTERS = ["", "PENDING", "PENDING_POLICY", "FAILED", "POSTED", "SKIPPED_BY_RULE"] as const;

export default function EventsPage() {
  const { hasPermission } = useAuth();
  const canRetry = hasPermission("accounting.journal.post");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const list = useList<EventRow>("/api/accounting/events", 20);
  const { data, error, filters, setFilters, setPage } = list;
  const eventsData = (data as EventsData | null) ?? null;

  // retry a FAILED / PENDING_POLICY event inline
  const retry = async (id: string) => {
    setBusy(true);
    setActionError(null);
    try {
      await api(`/api/accounting/events/${id}/retry`, { method: "POST", body: JSON.stringify({}) });
      list.reload();
    } catch (err) {
      setActionError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <PageHeader title="Events Queue" subtitle="Automatic posting queue - failures are visible and retryable" />

      {error ? <ErrorBanner error={error} /> : null}
      {actionError ? <ErrorBanner error={actionError} /> : null}

      <div className="mb-4 flex flex-wrap gap-2">
        {STATUS_FILTERS.map((s) => {
          const active = (filters.status ?? "") === s;
          const count = s && eventsData ? (eventsData.counts?.[s] ?? 0) : null;
          return (
            <button
              key={s || "ALL"}
              className={`rounded-full px-3 py-1.5 text-xs font-medium transition ${
                active ? "bg-blue-700 text-white" : "border border-slate-300 bg-white text-slate-600 hover:bg-slate-50"
              }`}
              onClick={() => setFilters({ ...filters, status: s })}
            >
              {s ? humanize(s) : "All"}
              {count !== null ? ` (${count})` : ""}
            </button>
          );
        })}
      </div>

      {!eventsData ? (
        error ? null : <Spinner />
      ) : (
        <div className="card overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200">
            <thead className="bg-slate-50">
              <tr>
                <th className="table-th">Event type</th>
                <th className="table-th">Source</th>
                <th className="table-th">Status</th>
                <th className="table-th text-right">Attempts</th>
                <th className="table-th">Last error</th>
                <th className="table-th">Journal entry</th>
                <th className="table-th">Created</th>
                {canRetry ? <th className="table-th text-right">Actions</th> : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {eventsData.items.map((e) => (
                <tr key={e.id}>
                  <td className="table-td text-xs font-medium text-slate-700">{humanize(e.eventType)}</td>
                  <td className="table-td text-xs text-slate-500">
                    {sourceLabel(e.sourceType)}
                    {e.sourceNumber ? <span className="ml-1 font-mono">{e.sourceNumber}</span> : null}
                  </td>
                  <td className="table-td"><AccountingChip value={e.status} /></td>
                  <td className="table-td text-right text-xs text-slate-500">{e.attempts}</td>
                  <td className="table-td max-w-64 truncate text-xs text-red-700" title={e.lastError ?? ""}>
                    {e.lastError ?? "—"}
                  </td>
                  <td className="table-td text-xs">
                    {e.journalEntry ? (
                      <Link className="font-mono font-medium text-blue-700 hover:underline" to={`/accounting/journal-entries/${e.journalEntry.id}`}>
                        {e.journalEntry.entryNumber}
                      </Link>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="table-td whitespace-nowrap text-xs text-slate-400">{fmtDateTime(e.createdAt)}</td>
                  {canRetry ? (
                    <td className="table-td text-right">
                      {e.status === "FAILED" || e.status === "PENDING_POLICY" ? (
                        <button
                          className="btn-secondary !px-2.5 !py-1 text-xs"
                          disabled={busy}
                          onClick={() => retry(e.id)}
                        >
                          Retry
                        </button>
                      ) : (
                        "—"
                      )}
                    </td>
                  ) : null}
                </tr>
              ))}
              {eventsData.items.length === 0 ? <EmptyRow colSpan={canRetry ? 8 : 7} label="No events in the queue" /> : null}
            </tbody>
          </table>
          <Pagination page={list.page} limit={eventsData.limit} total={eventsData.total} onPageChange={setPage} />
        </div>
      )}
    </div>
  );
}
