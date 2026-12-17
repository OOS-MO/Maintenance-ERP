// PART 05 Module C: Fiscal years & periods board - 12 monthly periods per
// year with soft-close / lock / unlock / closing-preview / year-end close.
import { useEffect, useState } from "react";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ConfirmDialog, ErrorBanner, Field, Modal, Spinner, SuccessBanner } from "../../components/ui";
import { EmptyRow, PageHeader, fmtDate, fmtDateTime, humanize } from "../../components/master";
import { fmtAmount } from "../../components/commercial";
import { AccountingChip } from "../../components/accounting";

interface PeriodRow {
  id: string;
  sequence: number;
  startDate: string;
  endDate: string;
  status: "OPEN" | "SOFT_CLOSED" | "LOCKED";
  lockedBy: string | null;
  lockedAt: string | null;
  lockReason: string | null;
  reopenCount: number;
  postedEntries: number;
}

interface YearRow {
  id: string;
  label: string;
  startDate: string;
  endDate: string;
  status: "OPEN" | "CLOSED";
  periods: PeriodRow[];
}

interface ClosingPreview {
  yearLabel: string;
  through: string;
  lines: { accountCode: string; nameEn: string; type: string; balance: string }[];
  netResultToRetainedEarnings: string;
}

type ReasonTarget =
  | { kind: "lock" | "unlock"; period: PeriodRow; yearLabel: string }
  | { kind: "close"; period: PeriodRow; yearLabel: string };

export default function FiscalPeriodsPage() {
  const { hasPermission } = useAuth();
  const canManage = hasPermission("accounting.period.manage");
  const canLock = hasPermission("accounting.period.lock");
  const canOverride = hasPermission("accounting.period.override");

  const [years, setYears] = useState<YearRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [newYear, setNewYear] = useState(String(new Date().getFullYear() + 1));
  const [busy, setBusy] = useState(false);

  const [softCloseTarget, setSoftCloseTarget] = useState<PeriodRow | null>(null);
  const [reasonTarget, setReasonTarget] = useState<ReasonTarget | null>(null);
  const [reasonText, setReasonText] = useState("");
  const [closeConfirm, setCloseConfirm] = useState<{ period: PeriodRow; yearLabel: string; reason: string } | null>(null);
  const [preview, setPreview] = useState<ClosingPreview | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);

  const reload = () =>
    api<YearRow[]>("/api/accounting/fiscal-years")
      .then((rows) => (setYears(rows), setError(null)))
      .catch((e) => setError((e as Error).message));

  useEffect(() => {
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const createYear = async () => {
    const year = Number(newYear);
    if (!Number.isInteger(year) || year < 2000 || year > 2100) return;
    setBusy(true);
    setError(null);
    try {
      await api("/api/accounting/fiscal-years", { method: "POST", body: JSON.stringify({ year }) });
      setNotice(`Fiscal year ${year} created with 12 monthly periods.`);
      reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const softClose = async () => {
    if (!softCloseTarget) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/accounting/periods/${softCloseTarget.id}/soft-close`, { method: "POST", body: JSON.stringify({}) });
      setSoftCloseTarget(null);
      setNotice("Period soft-closed.");
      reload();
    } catch (err) {
      setError((err as Error).message);
      setSoftCloseTarget(null);
    } finally {
      setBusy(false);
    }
  };

  const submitReason = async () => {
    if (!reasonTarget) return;
    const reason = reasonText.trim();
    if (reason.length < 5) return;
    const { kind, period, yearLabel } = reasonTarget;
    if (kind === "close") {
      setReasonTarget(null);
      setCloseConfirm({ period, yearLabel, reason });
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api(`/api/accounting/periods/${period.id}/${kind}`, { method: "POST", body: JSON.stringify({ reason }) });
      setReasonTarget(null);
      setNotice(kind === "lock" ? "Period locked." : "Period reopened.");
      reload();
    } catch (err) {
      setError((err as Error).message);
      setReasonTarget(null);
    } finally {
      setBusy(false);
    }
  };

  const closeYear = async () => {
    if (!closeConfirm) return;
    setBusy(true);
    setError(null);
    try {
      const posted = await api<{ entryNumber: string }>("/api/accounting/periods/" + closeConfirm.period.id + "/close", {
        method: "POST",
        body: JSON.stringify({ reason: closeConfirm.reason }),
      });
      setCloseConfirm(null);
      setNotice(`Year-end closing entry ${posted.entryNumber} posted; the fiscal year is CLOSED.`);
      reload();
    } catch (err) {
      setError((err as Error).message);
      setCloseConfirm(null);
    } finally {
      setBusy(false);
    }
  };

  const openPreview = async (period: PeriodRow) => {
    setPreviewBusy(true);
    setError(null);
    try {
      const data = await api<ClosingPreview>(`/api/accounting/periods/${period.id}/closing-preview`);
      setPreview(data);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setPreviewBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader title="Fiscal Periods" subtitle="Monthly periods per fiscal year - soft close, lock, reopen and the year-end closing entry">
        {canManage ? (
          <div className="flex items-center gap-2">
            <input
              className="input max-w-28"
              type="number"
              min={2000}
              max={2100}
              value={newYear}
              onChange={(e) => setNewYear(e.target.value)}
            />
            <button className="btn-primary" disabled={busy} onClick={createYear}>
              {busy ? "Working…" : "Create fiscal year"}
            </button>
          </div>
        ) : null}
      </PageHeader>

      {notice ? <SuccessBanner>{notice}</SuccessBanner> : null}
      <ErrorBanner error={error} />

      {!years ? (
        <Spinner />
      ) : years.length === 0 ? (
        <div className="card p-8 text-center text-sm text-slate-400">No fiscal years yet - create the first one.</div>
      ) : (
        years.map((y) => (
          <section key={y.id} className="card overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-800">
                  Fiscal year {y.label} <span className="ml-1 font-normal text-xs text-slate-400">({fmtDate(y.startDate)} → {fmtDate(y.endDate)})</span>
                </h2>
                <p className="text-xs text-slate-400">{y.periods.length} periods</p>
              </div>
              <div className="flex items-center gap-2">
                <AccountingChip value={y.status} />
                {canLock && y.status === "OPEN" ? (
                  <button
                    className="btn-danger !px-2.5 !py-1 text-xs"
                    disabled={busy}
                    onClick={() => {
                      const last = y.periods.find((p) => p.status === "SOFT_CLOSED");
                      if (last) {
                        setReasonText("");
                        setReasonTarget({ kind: "close", period: last, yearLabel: y.label });
                      }
                    }}
                    title="Close the year through the last soft-closed period"
                  >
                    Close year
                  </button>
                ) : null}
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200">
                <thead className="bg-slate-50">
                  <tr>
                    <th className="table-th">#</th>
                    <th className="table-th">Range</th>
                    <th className="table-th">Status</th>
                    <th className="table-th text-right">Posted entries</th>
                    <th className="table-th text-right">Reopens</th>
                    <th className="table-th">Lock info</th>
                    <th className="table-th text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {y.periods.map((p) => (
                    <tr key={p.id}>
                      <td className="table-td text-xs font-medium text-slate-500">{p.sequence}</td>
                      <td className="table-td whitespace-nowrap text-xs">
                        {fmtDate(p.startDate)} → {fmtDate(p.endDate)}
                      </td>
                      <td className="table-td"><AccountingChip value={p.status} /></td>
                      <td className="table-td text-right text-xs text-slate-500">{p.postedEntries}</td>
                      <td className="table-td text-right text-xs text-slate-500">{p.reopenCount}</td>
                      <td className="table-td text-xs text-slate-400">
                        {p.lockedAt ? (
                          <span title={p.lockReason ?? ""}>
                            {fmtDateTime(p.lockedAt)}
                            {p.lockReason ? ` — “${p.lockReason}”` : ""}
                          </span>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="table-td text-right">
                        <div className="flex flex-wrap justify-end gap-1.5">
                          {canManage && p.status === "OPEN" ? (
                            <button className="btn-secondary !px-2.5 !py-1 text-xs" disabled={busy} onClick={() => setSoftCloseTarget(p)}>
                              Soft-close
                            </button>
                          ) : null}
                          {canLock && p.status !== "LOCKED" ? (
                            <button
                              className="btn-secondary !px-2.5 !py-1 text-xs"
                              disabled={busy}
                              onClick={() => {
                                setReasonText("");
                                setReasonTarget({ kind: "lock", period: p, yearLabel: y.label });
                              }}
                            >
                              Lock
                            </button>
                          ) : null}
                          {canOverride && p.status !== "OPEN" ? (
                            <button
                              className="btn-secondary !px-2.5 !py-1 text-xs"
                              disabled={busy}
                              onClick={() => {
                                setReasonText("");
                                setReasonTarget({ kind: "unlock", period: p, yearLabel: y.label });
                              }}
                            >
                              Unlock
                            </button>
                          ) : null}
                          <button className="btn-secondary !px-2.5 !py-1 text-xs" disabled={previewBusy} onClick={() => openPreview(p)}>
                            Closing preview
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {y.periods.length === 0 ? <EmptyRow colSpan={7} label="No periods" /> : null}
                </tbody>
              </table>
            </div>
          </section>
        ))
      )}

      {softCloseTarget ? (
        <ConfirmDialog
          title={`Soft-close period #${softCloseTarget.sequence}?`}
          message="The period becomes SOFT_CLOSED: posting requires the override permission and a reason."
          confirmLabel="Soft-close"
          onConfirm={softClose}
          onCancel={() => setSoftCloseTarget(null)}
          busy={busy}
        />
      ) : null}

      {reasonTarget ? (
        <Modal
          title={`${reasonTarget.kind === "lock" ? "Lock" : reasonTarget.kind === "unlock" ? "Reopen" : "Close year"} — period #${reasonTarget.period.sequence} of ${reasonTarget.yearLabel}`}
          onClose={() => setReasonTarget(null)}
        >
          <div className="text-sm text-slate-600">
            {reasonTarget.kind === "lock"
              ? "The period becomes LOCKED (no posting at all). A reason of at least 5 characters is mandatory and is stored with the audit trail."
              : reasonTarget.kind === "unlock"
                ? "The period is reopened to OPEN (reopenCount increases). A reason of at least 5 characters is mandatory."
                : "The year-end closing entry zeroes every revenue/expense balance into Retained Earnings (3200) and CLOSES the fiscal year. A reason of at least 5 characters is mandatory."}
          </div>
          <div className="mt-3">
            <Field label="Reason (min 5 characters)">
              <textarea
                className="input"
                rows={3}
                value={reasonText}
                onChange={(e) => setReasonText(e.target.value)}
              />
            </Field>
          </div>
          <div className="mt-5 flex justify-end gap-2">
            <button className="btn-secondary" onClick={() => setReasonTarget(null)} disabled={busy}>
              Cancel
            </button>
            <button
              className={reasonTarget.kind === "unlock" ? "btn-primary" : "btn-danger"}
              onClick={submitReason}
              disabled={busy || reasonText.trim().length < 5}
            >
              {busy ? "Working…" : reasonTarget.kind === "lock" ? "Lock period" : reasonTarget.kind === "unlock" ? "Reopen period" : "Continue"}
            </button>
          </div>
        </Modal>
      ) : null}

      {closeConfirm ? (
        <ConfirmDialog
          title={`Close fiscal year ${closeConfirm.yearLabel}?`}
          message={`The year-end closing entry is posted (revenue/expense balances close into Retained Earnings 3200) and the fiscal year becomes CLOSED. Reason: “${closeConfirm.reason}”. This cannot be undone.`}
          confirmLabel="Close year"
          danger
          onConfirm={closeYear}
          onCancel={() => setCloseConfirm(null)}
          busy={busy}
        />
      ) : null}

      {preview ? (
        <Modal title={`Closing preview — ${preview.yearLabel} through ${fmtDate(preview.through)}`} onClose={() => setPreview(null)} wide>
          {preview.lines.length === 0 ? (
            <p className="text-sm text-slate-400">No revenue/expense balances to close yet.</p>
          ) : (
            <table className="min-w-full divide-y divide-slate-200">
              <thead className="bg-slate-50">
                <tr>
                  <th className="table-th">Code</th>
                  <th className="table-th">Account</th>
                  <th className="table-th">Type</th>
                  <th className="table-th text-right">Balance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {preview.lines.map((l) => (
                  <tr key={l.accountCode}>
                    <td className="table-td font-mono text-xs">{l.accountCode}</td>
                    <td className="table-td">{l.nameEn}</td>
                    <td className="table-td text-xs text-slate-500">{humanize(l.type)}</td>
                    <td className="table-td text-right font-medium">{fmtAmount(l.balance, "EGP")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <div className="mt-4 flex items-center justify-between border-t border-slate-200 pt-3 text-sm">
            <span className="text-slate-500">Net result to retained earnings</span>
            <strong className="font-medium text-slate-700">{fmtAmount(preview.netResultToRetainedEarnings, "EGP")}</strong>
          </div>
          <div className="mt-4 flex justify-end">
            <button className="btn-secondary" onClick={() => setPreview(null)}>Close preview</button>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
