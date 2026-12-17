// PART 05 Module B: Journal entries list - status/sourceType/date filters
// server-side; free-text search is client-side (the list endpoint has no q).
import { useMemo } from "react";
import { useNavigate } from "react-router";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ErrorBanner, Pagination, Spinner } from "../../components/ui";
import { EmptyRow, PageHeader, fmtDate, humanize, useList } from "../../components/master";
import { fmtAmount } from "../../components/commercial";
import { AccountingChip, sourceLabel } from "../../components/accounting";

interface JournalListRow {
  id: string;
  entryNumber: string;
  entryDate: string;
  status: string;
  sourceType: string;
  sourceNumber: string | null;
  description: string;
  currency: string;
  totalDebit: string;
  baseTotalDebit: string;
  reversalOfEntryNumber: string | null;
  lineCount: number;
  accounts: string;
  createdAt: string;
}

const STATUSES = ["DRAFT", "POSTED", "REVERSED"] as const;
const SOURCE_TYPES = [
  "INSPECTION_FEE_COLLECTION",
  "INSPECTION_FEE_WAIVER_REVERSAL",
  "INSPECTION_FEE_CANCEL_REVERSAL",
  "TECHNICIAN_REWARD",
  "TECHNICIAN_CASH_REMITTANCE",
  "MANUAL",
  "OPENING_BALANCE",
  "INVOICE",
  "RECEIPT",
  "PAYMENT",
  "SUPPLIER_BILL",
  "EXPENSE",
] as const;

export default function JournalEntriesPage() {
  const navigate = useNavigate();
  const { hasPermission } = useAuth();
  const canCreate = hasPermission("accounting.journal.create");
  const list = useList<JournalListRow>("/api/accounting/journal-entries", 20);
  const { data, error, filters, setFilters, q, setQ, setPage } = list;

  // the list endpoint has no free-text q: search the loaded page client-side
  const items = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!data) return [];
    if (!needle) return data.items;
    return data.items.filter(
      (i) =>
        i.entryNumber.toLowerCase().includes(needle) ||
        (i.description ?? "").toLowerCase().includes(needle) ||
        (i.sourceNumber ?? "").toLowerCase().includes(needle)
    );
  }, [data, q]);

  const setFilter = (key: string, value: string) => setFilters({ ...filters, [key]: value });

  return (
    <div>
      <PageHeader title="Journal Entries" subtitle="Every posted debit has a credit - drafts, postings, sources and reversals">
        {canCreate ? (
          <button className="btn-primary" onClick={() => navigate("/accounting/journal-entries/new")}>
            + New journal entry
          </button>
        ) : null}
      </PageHeader>

      <ErrorBanner error={error} />

      <div className="mb-4 flex flex-wrap gap-2">
        <input
          className="input max-w-56"
          placeholder="Search number / description (current page)…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <select className="input max-w-40" value={filters.status ?? ""} onChange={(e) => setFilter("status", e.target.value)}>
          <option value="">All statuses</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>{humanize(s)}</option>
          ))}
        </select>
        <select className="input max-w-56" value={filters.sourceType ?? ""} onChange={(e) => setFilter("sourceType", e.target.value)}>
          <option value="">All sources</option>
          {SOURCE_TYPES.map((s) => (
            <option key={s} value={s}>{sourceLabel(s)}</option>
          ))}
        </select>
        <input
          className="input max-w-40"
          type="date"
          title="From date"
          value={filters.from ?? ""}
          onChange={(e) => setFilter("from", e.target.value)}
        />
        <input
          className="input max-w-40"
          type="date"
          title="To date"
          value={filters.to ?? ""}
          onChange={(e) => setFilter("to", e.target.value)}
        />
      </div>

      {!data ? (
        error ? null : <Spinner />
      ) : (
        <div className="card overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200">
            <thead className="bg-slate-50">
              <tr>
                <th className="table-th">Entry</th>
                <th className="table-th">Date</th>
                <th className="table-th">Status</th>
                <th className="table-th">Source</th>
                <th className="table-th">Description</th>
                <th className="table-th">Accounts</th>
                <th className="table-th text-right">Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((e) => (
                <tr key={e.id} className="cursor-pointer hover:bg-slate-50" onClick={() => navigate(`/accounting/journal-entries/${e.id}`)}>
                  <td className="table-td font-mono text-xs font-medium text-blue-700">{e.entryNumber}</td>
                  <td className="table-td whitespace-nowrap text-xs">{fmtDate(e.entryDate)}</td>
                  <td className="table-td"><AccountingChip value={e.status} /></td>
                  <td className="table-td text-xs text-slate-500">
                    {sourceLabel(e.sourceType)}
                    {e.sourceNumber ? <span className="ml-1 font-mono">{e.sourceNumber}</span> : null}
                    {e.reversalOfEntryNumber ? <div className="text-[11px] text-purple-600">reversal of {e.reversalOfEntryNumber}</div> : null}
                  </td>
                  <td className="table-td max-w-72 truncate text-slate-600" title={e.description}>{e.description || "—"}</td>
                  <td className="table-td max-w-48 truncate font-mono text-xs text-slate-500" title={e.accounts}>{e.accounts || "—"}</td>
                  <td className="table-td whitespace-nowrap text-right font-medium text-slate-700">
                    {fmtAmount(e.totalDebit, e.currency)}
                    {e.currency !== "EGP" ? (
                      <div className="text-[11px] font-normal text-slate-400">base {fmtAmount(e.baseTotalDebit, "EGP")}</div>
                    ) : null}
                  </td>
                </tr>
              ))}
              {items.length === 0 ? <EmptyRow colSpan={7} label="No journal entries match the filters" /> : null}
            </tbody>
          </table>
          <Pagination page={list.page} limit={data.limit} total={data.total} onPageChange={setPage} />
        </div>
      )}
    </div>
  );
}
