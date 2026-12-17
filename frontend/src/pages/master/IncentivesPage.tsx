import { useState, type FormEvent } from "react";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ConfirmDialog, ErrorBanner, Field, Modal, Pagination, Spinner, SuccessBanner } from "../../components/ui";
import { Chip, EmptyRow, PageHeader, fmtDate, fmtDateTime, fmtMoney, humanize, useCatalog, useList } from "../../components/master";
import { AccountingEventsPanel, type AccountingEventRef } from "../../components/accounting";

interface TechnicianOption {
  id: string;
  code: string;
  fullName: string;
  technicianType: string;
}

interface RewardRow {
  id: string;
  technicianId: string;
  recordType: string;
  amount: number;
  currency: string;
  direction: string | null;
  effectiveDirection: "INCREASE" | "DECREASE";
  reason: string | null;
  relatedWorkOrderRef: string | null;
  approvalStatus: string;
  approvedBy: string | null;
  approvalDate: string | null;
  notes: string | null;
  createdAt: string;
  technician: { id: string; code: string; fullName: string; technicianType: string };
}

interface RewardPayload {
  technicianId: string;
  recordType: string;
  amount: string;
  currency: string;
  direction: string;
  reason: string;
  relatedWorkOrderRef: string;
  notes: string;
  submit: boolean;
}

interface RewardDetail extends RewardRow {
  accounting: AccountingEventRef[];
}

const APPROVAL_STATUSES: readonly string[] = ["DRAFT", "PENDING_APPROVAL", "APPROVED", "REJECTED", "CANCELLED"];
const RECORD_TYPES: readonly string[] = [
  "PERFORMANCE_BONUS",
  "EMERGENCY_JOB_BONUS",
  "CUSTOMER_RATING_BONUS",
  "QUALITY_BONUS",
  "SPECIAL_INCENTIVE",
  "APPROVED_DEDUCTION",
  "OTHER_ADJUSTMENT",
];

function DirectionBadge({ value }: { value: "INCREASE" | "DECREASE" }) {
  return value === "INCREASE" ? (
    <span className="badge bg-emerald-100 text-emerald-700">Increase</span>
  ) : (
    <span className="badge bg-red-100 text-red-700">Decrease</span>
  );
}

function RewardForm({
  technicians,
  initial,
  onSubmit,
  onClose,
  busy,
  error,
}: {
  technicians: TechnicianOption[];
  initial?: RewardRow | null;
  onSubmit: (payload: RewardPayload) => void;
  onClose: () => void;
  busy: boolean;
  error: string | null;
}) {
  const [technicianId, setTechnicianId] = useState(initial?.technicianId ?? "");
  const [recordType, setRecordType] = useState(initial?.recordType ?? "PERFORMANCE_BONUS");
  const [amount, setAmount] = useState(initial ? String(initial.amount) : "");
  const [currency, setCurrency] = useState(initial?.currency ?? "EGP");
  const [direction, setDirection] = useState(initial?.direction ?? "");
  const [reason, setReason] = useState(initial?.reason ?? "");
  const [relatedWorkOrderRef, setRelatedWorkOrderRef] = useState(initial?.relatedWorkOrderRef ?? "");
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [submit, setSubmit] = useState(true);

  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onSubmit({ technicianId, recordType, amount, currency, direction, reason, relatedWorkOrderRef, notes, submit });
      }}
      className="space-y-4"
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Technician">
          <select className="input" required value={technicianId} onChange={(e) => setTechnicianId(e.target.value)}>
            <option value="">— select technician —</option>
            {technicians.map((t) => (
              <option key={t.id} value={t.id}>
                {t.fullName} ({t.code})
              </option>
            ))}
          </select>
        </Field>
        <Field label="Record type">
          <select className="input" required value={recordType} onChange={(e) => setRecordType(e.target.value)}>
            {RECORD_TYPES.map((t) => (
              <option key={t} value={t}>
                {humanize(t)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Amount">
          <input
            className="input"
            type="number"
            min="0"
            step="0.01"
            required
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </Field>
        <Field label="Currency">
          <input
            className="input"
            maxLength={3}
            required
            value={currency}
            onChange={(e) => setCurrency(e.target.value.toUpperCase())}
          />
        </Field>
        {recordType === "OTHER_ADJUSTMENT" ? (
          <Field label="Direction" hint="Required for other adjustments.">
            <select className="input" required value={direction} onChange={(e) => setDirection(e.target.value)}>
              <option value="">— select direction —</option>
              <option value="INCREASE">Increase</option>
              <option value="DECREASE">Decrease</option>
            </select>
          </Field>
        ) : null}
        <Field label="Work order reference">
          <input className="input" value={relatedWorkOrderRef} onChange={(e) => setRelatedWorkOrderRef(e.target.value)} />
        </Field>
      </div>
      <Field label="Reason">
        <textarea className="input" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
      <Field label="Notes">
        <textarea className="input" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
      {!initial ? (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={submit} onChange={(e) => setSubmit(e.target.checked)} />
          Submit for approval
        </label>
      ) : null}
      <ErrorBanner error={error} />
      <div className="flex justify-end gap-2 pt-2">
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? "Saving…" : initial ? "Save changes" : "Create record"}
        </button>
      </div>
    </form>
  );
}

export default function IncentivesPage() {
  const { hasPermission } = useAuth();
  const { data, error, setError, filters, setFilters, setPage, reload } = useList<RewardRow>("/api/rewards");
  const technicians = useCatalog<TechnicianOption>("/api/technicians?limit=100");

  const [showNew, setShowNew] = useState(false);
  const [editTarget, setEditTarget] = useState<RewardRow | null>(null);
  const [rejectTarget, setRejectTarget] = useState<RewardRow | null>(null);
  const [cancelTarget, setCancelTarget] = useState<RewardRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // PART 05: reward detail panel (summary + accounting events)
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detail, setDetail] = useState<RewardDetail | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailBusy, setDetailBusy] = useState(false);

  const openDetail = async (id: string) => {
    setDetailId(id);
    setDetail(null);
    setDetailError(null);
    setDetailBusy(true);
    try {
      const reward = await api<RewardDetail>(`/api/rewards/${id}`);
      setDetail(reward);
    } catch (err) {
      setDetailError((err as Error).message);
    } finally {
      setDetailBusy(false);
    }
  };

  const closeDetail = () => {
    setDetailId(null);
    setDetail(null);
    setDetailError(null);
  };

  const canCreate = hasPermission("technicians.rewards.create");
  const canApprove = hasPermission("technicians.rewards.approve");

  const setFilter = (key: string, value: string) => setFilters({ ...filters, [key]: value });

  const items = data?.items ?? [];
  const totalApprovedIncentives = items
    .filter((i) => i.effectiveDirection === "INCREASE" && i.approvalStatus === "APPROVED")
    .reduce((sum, i) => sum + i.amount, 0);
  const totalApprovedDeductions = items
    .filter((i) => i.effectiveDirection === "DECREASE" && i.approvalStatus === "APPROVED")
    .reduce((sum, i) => sum + i.amount, 0);

  const createReward = async (p: RewardPayload) => {
    setBusy(true);
    setError(null);
    try {
      await api("/api/rewards", {
        method: "POST",
        body: JSON.stringify({
          technicianId: p.technicianId,
          recordType: p.recordType,
          amount: Number(p.amount),
          currency: p.currency,
          direction: p.recordType === "OTHER_ADJUSTMENT" ? p.direction : undefined,
          reason: p.reason || undefined,
          relatedWorkOrderRef: p.relatedWorkOrderRef || undefined,
          notes: p.notes || undefined,
          submit: p.submit,
        }),
      });
      setShowNew(false);
      setNotice("Record created.");
      reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const saveEdit = async (p: RewardPayload) => {
    if (!editTarget) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/rewards/${editTarget.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          recordType: p.recordType,
          amount: Number(p.amount),
          currency: p.currency,
          direction: p.recordType === "OTHER_ADJUSTMENT" ? p.direction : undefined,
          reason: p.reason || undefined,
          relatedWorkOrderRef: p.relatedWorkOrderRef || undefined,
          notes: p.notes || undefined,
        }),
      });
      setEditTarget(null);
      setNotice("Record updated.");
      reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const transition = async (row: RewardRow, action: "submit" | "approve" | "reject" | "cancel") => {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/rewards/${row.id}/${action}`, { method: "POST", body: JSON.stringify({}) });
      setRejectTarget(null);
      setCancelTarget(null);
      setNotice(`Record ${action === "submit" ? "submitted for approval" : `${action}d`}.`);
      reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <PageHeader title="Incentives &amp; deductions" subtitle="Rewards, bonuses and approved deductions for technicians.">
        {canCreate ? (
          <button
            className="btn-primary"
            onClick={() => {
              setError(null);
              setShowNew(true);
            }}
          >
            + New record
          </button>
        ) : null}
      </PageHeader>

      <div className="mb-4 flex flex-wrap gap-3">
        <span className="badge bg-emerald-50 px-3 py-1.5 text-emerald-800">
          Approved incentives (on current page): {fmtMoney(totalApprovedIncentives, "EGP")}
        </span>
        <span className="badge bg-red-50 px-3 py-1.5 text-red-800">
          Approved deductions (on current page): {fmtMoney(totalApprovedDeductions, "EGP")}
        </span>
      </div>

      {notice ? <SuccessBanner>{notice}</SuccessBanner> : null}

      <div className="card overflow-hidden">
        <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 px-4 py-3">
          <select
            className="input max-w-[12rem]"
            value={filters.technicianId ?? ""}
            onChange={(e) => setFilter("technicianId", e.target.value)}
          >
            <option value="">All technicians</option>
            {technicians.map((t) => (
              <option key={t.id} value={t.id}>
                {t.fullName}
              </option>
            ))}
          </select>
          <select
            className="input max-w-[12rem]"
            value={filters.approvalStatus ?? ""}
            onChange={(e) => setFilter("approvalStatus", e.target.value)}
          >
            <option value="">All statuses</option>
            {APPROVAL_STATUSES.map((s) => (
              <option key={s} value={s}>
                {humanize(s)}
              </option>
            ))}
          </select>
          <select
            className="input max-w-[14rem]"
            value={filters.recordType ?? ""}
            onChange={(e) => setFilter("recordType", e.target.value)}
          >
            <option value="">All record types</option>
            {RECORD_TYPES.map((t) => (
              <option key={t} value={t}>
                {humanize(t)}
              </option>
            ))}
          </select>
          <span className="text-xs text-slate-400">{data?.total ?? 0} records</span>
        </div>

        {!data ? (
          error ? <ErrorBanner error={error} /> : <Spinner />
        ) : (
          <>
            {error ? <div className="px-4 pt-3"><ErrorBanner error={error} /></div> : null}
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-slate-50">
                  <tr>
                    <th className="table-th">Technician</th>
                    <th className="table-th">Type</th>
                    <th className="table-th">Direction</th>
                    <th className="table-th">Amount</th>
                    <th className="table-th">Currency</th>
                    <th className="table-th">Reason</th>
                    <th className="table-th">Work order</th>
                    <th className="table-th">Status</th>
                    <th className="table-th">Approved by / date</th>
                    {canCreate || canApprove ? <th className="table-th text-right">Actions</th> : null}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.items.map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50">
                      <td className="table-td font-medium text-slate-700">
                        <button className="text-blue-700 hover:underline" onClick={() => openDetail(r.id)} title="View record + accounting">
                          {r.technician.fullName}
                        </button>
                        <span className="ml-1 text-xs text-slate-400">({r.technician.code})</span>
                      </td>
                      <td className="table-td whitespace-nowrap text-slate-500">{humanize(r.recordType)}</td>
                      <td className="table-td">
                        <DirectionBadge value={r.effectiveDirection} />
                      </td>
                      <td className="table-td whitespace-nowrap font-medium text-slate-700">{fmtMoney(r.amount, r.currency)}</td>
                      <td className="table-td text-slate-500">{r.currency}</td>
                      <td className="table-td max-w-[14rem] truncate text-slate-500" title={r.reason ?? ""}>
                        {r.reason ?? "—"}
                      </td>
                      <td className="table-td whitespace-nowrap text-slate-500">{r.relatedWorkOrderRef ?? "—"}</td>
                      <td className="table-td">
                        <Chip value={r.approvalStatus} />
                      </td>
                      <td className="table-td whitespace-nowrap text-slate-500">
                        {r.approvedBy ? (
                          <>
                            {r.approvedBy}
                            <span className="block text-xs text-slate-400">{fmtDate(r.approvalDate)}</span>
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                      {canCreate || canApprove ? (
                        <td className="table-td text-right">
                          <div className="flex justify-end gap-1">
                            {r.approvalStatus === "DRAFT" && canCreate ? (
                              <>
                                <button
                                  className="btn-secondary !px-2.5 !py-1 text-xs"
                                  onClick={() => {
                                    setError(null);
                                    setEditTarget(r);
                                  }}
                                >
                                  Edit
                                </button>
                                <button
                                  className="btn-secondary !px-2.5 !py-1 text-xs"
                                  onClick={() => transition(r, "submit")}
                                  disabled={busy}
                                >
                                  Submit
                                </button>
                              </>
                            ) : null}
                            {r.approvalStatus === "PENDING_APPROVAL" && canApprove ? (
                              <>
                                <button
                                  className="btn-secondary !px-2.5 !py-1 text-xs"
                                  onClick={() => transition(r, "approve")}
                                  disabled={busy}
                                >
                                  Approve
                                </button>
                                <button
                                  className="btn-secondary !px-2.5 !py-1 text-xs"
                                  onClick={() => {
                                    setError(null);
                                    setRejectTarget(r);
                                  }}
                                >
                                  Reject
                                </button>
                              </>
                            ) : null}
                            {(r.approvalStatus === "DRAFT" || r.approvalStatus === "PENDING_APPROVAL") && canCreate ? (
                              <button
                                className="btn-danger !px-2.5 !py-1 text-xs"
                                onClick={() => {
                                  setError(null);
                                  setCancelTarget(r);
                                }}
                              >
                                Cancel
                              </button>
                            ) : null}
                          </div>
                        </td>
                      ) : null}
                    </tr>
                  ))}
                  {data.items.length === 0 ? (
                    <EmptyRow colSpan={canCreate || canApprove ? 10 : 9} label="No records found" />
                  ) : null}
                </tbody>
              </table>
            </div>
            <Pagination page={data.page} limit={data.limit} total={data.total} onPageChange={setPage} />
          </>
        )}
      </div>

      {showNew ? (
        <Modal title="New record" onClose={() => setShowNew(false)} wide>
          <RewardForm technicians={technicians} onSubmit={createReward} onClose={() => setShowNew(false)} busy={busy} error={error} />
        </Modal>
      ) : null}

      {editTarget ? (
        <Modal title={`Edit record — ${editTarget.technician.fullName}`} onClose={() => setEditTarget(null)} wide>
          <RewardForm
            technicians={technicians}
            initial={editTarget}
            onSubmit={saveEdit}
            onClose={() => setEditTarget(null)}
            busy={busy}
            error={error}
          />
        </Modal>
      ) : null}

      {rejectTarget ? (
        <ConfirmDialog
          title={`Reject record for ${rejectTarget.technician.fullName}?`}
          message={`${humanize(rejectTarget.recordType)} of ${fmtMoney(rejectTarget.amount, rejectTarget.currency)} will be rejected.`}
          confirmLabel="Reject record"
          danger
          onConfirm={() => transition(rejectTarget, "reject")}
          onCancel={() => setRejectTarget(null)}
          busy={busy}
        />
      ) : null}

      {cancelTarget ? (
        <ConfirmDialog
          title={`Cancel record for ${cancelTarget.technician.fullName}?`}
          message={`${humanize(cancelTarget.recordType)} of ${fmtMoney(cancelTarget.amount, cancelTarget.currency)} will be cancelled.`}
          confirmLabel="Cancel record"
          danger
          onConfirm={() => transition(cancelTarget, "cancel")}
          onCancel={() => setCancelTarget(null)}
          busy={busy}
        />
      ) : null}

      {detailId ? (
        <Modal title={`Reward record — ${detail?.technician.fullName ?? "…"}`} onClose={closeDetail} wide>
          <ErrorBanner error={detailError} />
          {detailBusy || !detail ? (
            <Spinner />
          ) : (
            <>
              <div className="grid gap-3 text-sm sm:grid-cols-2">
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Technician</div>
                  <div className="text-slate-700">
                    {detail.technician.fullName} <span className="text-xs text-slate-400">({detail.technician.code})</span>
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Type</div>
                  <div className="text-slate-700">{humanize(detail.recordType)}</div>
                </div>
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Amount</div>
                  <div className="font-medium text-slate-700">{fmtMoney(detail.amount, detail.currency)}</div>
                </div>
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Direction</div>
                  <div><DirectionBadge value={detail.effectiveDirection} /></div>
                </div>
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Status</div>
                  <div><Chip value={detail.approvalStatus} /></div>
                </div>
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Approved by / date</div>
                  <div className="text-slate-700">
                    {detail.approvedBy ? `${detail.approvedBy}${detail.approvalDate ? ` — ${fmtDate(detail.approvalDate)}` : ""}` : "—"}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Work order ref</div>
                  <div className="text-slate-700">{detail.relatedWorkOrderRef ?? "—"}</div>
                </div>
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Created</div>
                  <div className="text-slate-700">{fmtDateTime(detail.createdAt)}</div>
                </div>
              </div>
              {detail.reason || detail.notes ? (
                <div className="mt-3 space-y-2 text-sm">
                  {detail.reason ? (
                    <div>
                      <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Reason</div>
                      <div className="whitespace-pre-wrap text-slate-600">{detail.reason}</div>
                    </div>
                  ) : null}
                  {detail.notes ? (
                    <div>
                      <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Notes</div>
                      <div className="whitespace-pre-wrap text-slate-600">{detail.notes}</div>
                    </div>
                  ) : null}
                </div>
              ) : null}
              <div className="mt-5 border-t border-slate-200 pt-4">
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">Accounting</h3>
                <AccountingEventsPanel events={detail.accounting} />
              </div>
              <div className="mt-5 flex justify-end">
                <button className="btn-secondary" onClick={closeDetail}>Close</button>
              </div>
            </>
          )}
        </Modal>
      ) : null}
    </div>
  );
}
