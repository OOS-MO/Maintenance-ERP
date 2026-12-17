// PART 05 Module B: Journal entry detail - header info, lines with base
// amounts, reversals, source link; post/delete for DRAFTs, reverse for
// POSTED entries (mandatory reason).
import { useState, type FormEvent } from "react";
import { Link, useParams } from "react-router";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ConfirmDialog, ErrorBanner, Field, Modal, Spinner } from "../../components/ui";
import { PageHeader, EmptyRow, fmtDate, fmtDateTime, humanize } from "../../components/master";
import { fmtAmount } from "../../components/commercial";
import { Detail, SectionCard, useDetail } from "../../components/ops";
import { AccountingChip, sourceLabel } from "../../components/accounting";

interface JournalLine {
  id: string;
  lineNo: number;
  account: { id: string; code: string; nameEn: string } | null;
  debit: string;
  credit: string;
  currency: string;
  fxRate: string;
  baseDebit: string;
  baseCredit: string;
  description: string | null;
  costCenter: { id: string; code: string; nameEn: string } | null;
}

interface JournalEntryDetail {
  id: string;
  entryNumber: string;
  entryDate: string;
  status: string;
  sourceType: string;
  sourceId: string | null;
  sourceNumber: string | null;
  description: string;
  currency: string;
  exchangeRate: string;
  totalDebit: string;
  totalCredit: string;
  baseTotalDebit: string;
  baseTotalCredit: string;
  reversalReason: string | null;
  overrideReason: string | null;
  postedBy: string | null;
  postedAt: string | null;
  createdAt: string;
  period: { id: string; sequence: number; startDate: string; endDate: string; status: string } | null;
  reversalOf: { id: string; entryNumber: string; description: string } | null;
  reversals: { id: string; entryNumber: string; reversalReason: string | null }[];
  lines: JournalLine[];
}

export default function JournalEntryDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { hasPermission } = useAuth();
  const { data, error, reload } = useDetail<JournalEntryDetail>(`/api/accounting/journal-entries/${id}`);

  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [postConfirm, setPostConfirm] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const [reverseModal, setReverseModal] = useState(false);
  const [reverseReason, setReverseReason] = useState("");
  const [reverseDate, setReverseDate] = useState("");

  const canPost = hasPermission("accounting.journal.post");
  const canDelete = hasPermission("accounting.journal.create");
  const canReverse = hasPermission("accounting.journal.reverse");

  const postEntry = async () => {
    setBusy(true);
    setActionError(null);
    try {
      await api(`/api/accounting/journal-entries/${id}/post`, { method: "POST", body: JSON.stringify({}) });
      setPostConfirm(false);
      reload();
    } catch (err) {
      setActionError((err as Error).message);
      setPostConfirm(false);
    } finally {
      setBusy(false);
    }
  };

  const deleteEntry = async () => {
    setBusy(true);
    setActionError(null);
    try {
      await api(`/api/accounting/journal-entries/${id}`, { method: "DELETE" });
      setDeleteConfirm(false);
      reload();
    } catch (err) {
      setActionError((err as Error).message);
      setDeleteConfirm(false);
    } finally {
      setBusy(false);
    }
  };

  const reverseEntry = async (e: FormEvent) => {
    e.preventDefault();
    if (reverseReason.trim().length < 5) return;
    setBusy(true);
    setActionError(null);
    try {
      const payload: Record<string, unknown> = { reason: reverseReason.trim() };
      if (reverseDate) payload.entryDate = new Date(reverseDate).toISOString();
      await api(`/api/accounting/journal-entries/${id}/reverse`, { method: "POST", body: JSON.stringify(payload) });
      setReverseModal(false);
      setReverseReason("");
      setReverseDate("");
      reload();
    } catch (err) {
      setActionError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!data) {
    return (
      <div>
        <PageHeader title="Journal entry" subtitle="Loading…" />
        {error ? <ErrorBanner error={error} /> : <Spinner />}
      </div>
    );
  }

  const isInspectionFee = data.sourceType.startsWith("INSPECTION_FEE");

  return (
    <div className="space-y-6">
      <PageHeader title={`Journal ${data.entryNumber}`} subtitle={data.description || "—"}>
        <div className="flex flex-wrap gap-2">
          {data.status === "DRAFT" && canPost ? (
            <button className="btn-primary" disabled={busy} onClick={() => setPostConfirm(true)}>
              Post entry
            </button>
          ) : null}
          {data.status === "DRAFT" && canDelete ? (
            <button className="btn-danger" disabled={busy} onClick={() => setDeleteConfirm(true)}>
              Delete draft
            </button>
          ) : null}
          {data.status === "POSTED" && canReverse ? (
            <button className="btn-secondary" disabled={busy} onClick={() => setReverseModal(true)}>
              Reverse entry
            </button>
          ) : null}
        </div>
      </PageHeader>

      {error ? <ErrorBanner error={error} /> : null}
      {actionError ? <ErrorBanner error={actionError} /> : null}

      <SectionCard title="Entry information">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Detail label="Status"><AccountingChip value={data.status} /></Detail>
          <Detail label="Entry date">{fmtDate(data.entryDate)}</Detail>
          <Detail label="Source">
            {isInspectionFee && data.sourceNumber ? (
              <span>
                Inspection fee <span className="font-mono text-xs">{data.sourceNumber}</span>
              </span>
            ) : (
              <span>
                {sourceLabel(data.sourceType)}
                {data.sourceNumber ? <span className="ml-1 font-mono text-xs">{data.sourceNumber}</span> : null}
              </span>
            )}
          </Detail>
          <Detail label="Period">
            {data.period ? (
              <span>
                #{data.period.sequence} ({fmtDate(data.period.startDate)} → {fmtDate(data.period.endDate)}){" "}
                <AccountingChip value={data.period.status} />
              </span>
            ) : (
              "—"
            )}
          </Detail>
          <Detail label="Currency">{data.currency}</Detail>
          <Detail label="Exchange rate">{fmtAmount(data.exchangeRate, `${data.currency}/EGP`)}</Detail>
          <Detail label="Total debit">{fmtAmount(data.totalDebit, data.currency)}</Detail>
          <Detail label="Total credit">{fmtAmount(data.totalCredit, data.currency)}</Detail>
          <Detail label="Base total debit">{fmtAmount(data.baseTotalDebit, "EGP")}</Detail>
          <Detail label="Base total credit">{fmtAmount(data.baseTotalCredit, "EGP")}</Detail>
          <Detail label="Posted at">{data.postedAt ? fmtDateTime(data.postedAt) : "—"}</Detail>
          <Detail label="Created">{fmtDateTime(data.createdAt)}</Detail>
        </div>
        {data.reversalOf ? (
          <div className="mt-4 border-t border-slate-100 pt-3 text-sm">
            <span className="text-slate-500">Reversal of </span>
            <Link className="font-mono text-xs font-medium text-blue-700 hover:underline" to={`/accounting/journal-entries/${data.reversalOf.id}`}>
              {data.reversalOf.entryNumber}
            </Link>
            {data.reversalReason ? <span className="ml-2 text-slate-500">— “{data.reversalReason}”</span> : null}
          </div>
        ) : null}
        {data.overrideReason ? (
          <div className="mt-2 text-sm text-amber-700">Period override reason: “{data.overrideReason}”</div>
        ) : null}
        {data.reversalReason && !data.reversalOf ? (
          <div className="mt-2 text-sm text-slate-500">Reversal reason: “{data.reversalReason}”</div>
        ) : null}
      </SectionCard>

      <SectionCard title="Lines" subtitle={`${data.lines.length} line${data.lines.length === 1 ? "" : "s"}`}>
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200">
            <thead className="bg-slate-50">
              <tr>
                <th className="table-th">#</th>
                <th className="table-th">Account</th>
                <th className="table-th">Description</th>
                <th className="table-th">Cost center</th>
                <th className="table-th text-right">Debit ({data.currency})</th>
                <th className="table-th text-right">Credit ({data.currency})</th>
                <th className="table-th text-right">Base debit</th>
                <th className="table-th text-right">Base credit</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.lines.map((l) => (
                <tr key={l.id}>
                  <td className="table-td text-xs text-slate-400">{l.lineNo}</td>
                  <td className="table-td">
                    {l.account ? (
                      <span className="font-mono text-xs font-medium text-slate-700">{l.account.code}</span>
                    ) : null}
                    {l.account ? <span className="ml-1 text-xs text-slate-500">{l.account.nameEn}</span> : "—"}
                  </td>
                  <td className="table-td max-w-56 truncate text-xs text-slate-500" title={l.description ?? ""}>
                    {l.description ?? "—"}
                  </td>
                  <td className="table-td text-xs text-slate-500">
                    {l.costCenter ? `${l.costCenter.code} ${l.costCenter.nameEn}` : "—"}
                  </td>
                  <td className="table-td whitespace-nowrap text-right font-medium text-slate-700">
                    {Number(l.debit) !== 0 ? fmtAmount(l.debit, "") : "—"}
                  </td>
                  <td className="table-td whitespace-nowrap text-right font-medium text-slate-700">
                    {Number(l.credit) !== 0 ? fmtAmount(l.credit, "") : "—"}
                  </td>
                  <td className="table-td whitespace-nowrap text-right text-xs text-slate-500">
                    {Number(l.baseDebit) !== 0 ? fmtAmount(l.baseDebit, "") : "—"}
                  </td>
                  <td className="table-td whitespace-nowrap text-right text-xs text-slate-500">
                    {Number(l.baseCredit) !== 0 ? fmtAmount(l.baseCredit, "") : "—"}
                  </td>
                </tr>
              ))}
              {data.lines.length === 0 ? <EmptyRow colSpan={8} label="No lines" /> : null}
            </tbody>
            <tfoot className="border-t border-slate-200 bg-slate-50">
              <tr>
                <td className="table-td text-xs font-semibold uppercase tracking-wider text-slate-400" colSpan={4}>
                  Totals
                </td>
                <td className="table-td whitespace-nowrap text-right font-semibold text-slate-700">{fmtAmount(data.totalDebit, "")}</td>
                <td className="table-td whitespace-nowrap text-right font-semibold text-slate-700">{fmtAmount(data.totalCredit, "")}</td>
                <td className="table-td whitespace-nowrap text-right text-xs font-semibold text-slate-500">{fmtAmount(data.baseTotalDebit, "")}</td>
                <td className="table-td whitespace-nowrap text-right text-xs font-semibold text-slate-500">{fmtAmount(data.baseTotalCredit, "")}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </SectionCard>

      <SectionCard title="Reversals" subtitle="Entries posted to cancel this one">
        {data.reversals.length === 0 ? (
          <p className="text-sm text-slate-400">No reversals recorded.</p>
        ) : (
          <ul className="space-y-2">
            {data.reversals.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-100 px-3 py-2 text-sm">
                <Link className="font-mono text-xs font-medium text-blue-700 hover:underline" to={`/accounting/journal-entries/${r.id}`}>
                  {r.entryNumber}
                </Link>
                <span className="text-xs text-slate-500">{r.reversalReason ?? humanize(data.status)}</span>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>

      {postConfirm ? (
        <ConfirmDialog
          title={`Post journal ${data.entryNumber}?`}
          message="The entry is validated and posted permanently - posted entries are immutable (reverse instead of editing)."
          confirmLabel="Post entry"
          onConfirm={postEntry}
          onCancel={() => setPostConfirm(false)}
          busy={busy}
        />
      ) : null}

      {deleteConfirm ? (
        <ConfirmDialog
          title={`Delete draft ${data.entryNumber}?`}
          message="Only DRAFT entries can be deleted. This cannot be undone."
          confirmLabel="Delete draft"
          danger
          onConfirm={deleteEntry}
          onCancel={() => setDeleteConfirm(false)}
          busy={busy}
        />
      ) : null}

      {reverseModal ? (
        <Modal title={`Reverse journal ${data.entryNumber}`} onClose={() => setReverseModal(false)}>
          <form onSubmit={reverseEntry}>
            <ErrorBanner error={actionError} />
            <p className="mb-3 text-sm text-slate-600">
              A mirrored entry is posted (debits become credits). A reason of at least 5 characters is mandatory and is
              stored in the audit trail.
            </p>
            <Field label="Reason (required, min 5 characters)">
              <textarea
                className="input"
                rows={3}
                required
                minLength={5}
                value={reverseReason}
                onChange={(e) => setReverseReason(e.target.value)}
              />
            </Field>
            <div className="mt-3">
              <Field label="Reversal date (optional, default today)">
                <input className="input" type="date" value={reverseDate} onChange={(e) => setReverseDate(e.target.value)} />
              </Field>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" className="btn-secondary" onClick={() => setReverseModal(false)} disabled={busy}>
                Cancel
              </button>
              <button type="submit" className="btn-primary" disabled={busy || reverseReason.trim().length < 5}>
                {busy ? "Working…" : "Reverse entry"}
              </button>
            </div>
          </form>
        </Modal>
      ) : null}
    </div>
  );
}
