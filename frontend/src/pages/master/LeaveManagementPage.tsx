import { useState, type FormEvent } from "react";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ConfirmDialog, ErrorBanner, Field, Modal, Pagination, Spinner, SuccessBanner } from "../../components/ui";
import { Chip, EmptyRow, PageHeader, fmtDate, humanize, useCatalog, useList } from "../../components/master";

interface TechnicianOption {
  id: string;
  code: string;
  fullName: string;
}

interface LeaveRow {
  id: string;
  technicianId: string;
  startDate: string;
  endDate: string;
  leaveType: string;
  reason: string | null;
  status: string;
  approvedBy: string | null;
  approvalDate: string | null;
  createdAt: string;
  technician: { id: string; code: string; fullName: string; status: string };
}

interface LeavePayload {
  technicianId: string;
  startDate: string;
  endDate: string;
  leaveType: string;
  reason: string;
}

const LEAVE_STATUSES: readonly string[] = ["PENDING", "APPROVED", "REJECTED", "CANCELLED"];
const LEAVE_TYPES: readonly string[] = [
  "REGULAR_DAY_OFF",
  "ANNUAL_LEAVE",
  "EMERGENCY_LEAVE",
  "SICK_LEAVE",
  "UNAVAILABLE",
];

const daysCount = (start: string, end: string): number =>
  Math.round((new Date(end).getTime() - new Date(start).getTime()) / 86400000) + 1;

function LeaveForm({
  technicians,
  initial,
  onSubmit,
  onClose,
  busy,
  error,
}: {
  technicians: TechnicianOption[];
  initial?: LeaveRow | null;
  onSubmit: (payload: LeavePayload, approveImmediately: boolean) => void;
  onClose: () => void;
  busy: boolean;
  error: string | null;
}) {
  const [technicianId, setTechnicianId] = useState(initial?.technicianId ?? "");
  const [startDate, setStartDate] = useState(initial?.startDate?.slice(0, 10) ?? "");
  const [endDate, setEndDate] = useState(initial?.endDate?.slice(0, 10) ?? "");
  const [leaveType, setLeaveType] = useState(initial?.leaveType ?? "ANNUAL_LEAVE");
  const [reason, setReason] = useState(initial?.reason ?? "");
  const [approveImmediately, setApproveImmediately] = useState(false);

  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onSubmit({ technicianId, startDate, endDate, leaveType, reason }, approveImmediately);
      }}
      className="space-y-4"
    >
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
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Start date">
          <input className="input" type="date" required value={startDate} onChange={(e) => setStartDate(e.target.value)} />
        </Field>
        <Field label="End date">
          <input className="input" type="date" required value={endDate} onChange={(e) => setEndDate(e.target.value)} />
        </Field>
      </div>
      <Field label="Leave type">
        <select className="input" required value={leaveType} onChange={(e) => setLeaveType(e.target.value)}>
          {LEAVE_TYPES.map((t) => (
            <option key={t} value={t}>
              {humanize(t)}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Reason">
        <textarea className="input" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
      {!initial ? (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={approveImmediately} onChange={(e) => setApproveImmediately(e.target.checked)} />
          Approve immediately
        </label>
      ) : null}
      <ErrorBanner error={error} />
      <div className="flex justify-end gap-2 pt-2">
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? "Saving…" : initial ? "Save changes" : "Create leave"}
        </button>
      </div>
    </form>
  );
}

export default function LeaveManagementPage() {
  const { hasPermission } = useAuth();
  const { data, error, setError, filters, setFilters, setPage, reload } = useList<LeaveRow>("/api/technicians/leaves");
  const technicians = useCatalog<TechnicianOption>("/api/technicians?limit=100");

  const [showNew, setShowNew] = useState(false);
  const [editTarget, setEditTarget] = useState<LeaveRow | null>(null);
  const [rejectTarget, setRejectTarget] = useState<LeaveRow | null>(null);
  const [cancelTarget, setCancelTarget] = useState<LeaveRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const canManage = hasPermission("technicians.leave.manage");
  const setFilter = (key: string, value: string) => setFilters({ ...filters, [key]: value });

  const createLeave = async (payload: LeavePayload, approveImmediately: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/technicians/${payload.technicianId}/leaves`, {
        method: "POST",
        body: JSON.stringify({
          startDate: payload.startDate,
          endDate: payload.endDate,
          leaveType: payload.leaveType,
          reason: payload.reason || undefined,
          status: approveImmediately ? "APPROVED" : "PENDING",
        }),
      });
      setShowNew(false);
      setNotice(approveImmediately ? "Leave created and approved." : "Leave created.");
      reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const saveEdit = async (payload: LeavePayload) => {
    if (!editTarget) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/technicians/leaves/${editTarget.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          startDate: payload.startDate,
          endDate: payload.endDate,
          leaveType: payload.leaveType,
          reason: payload.reason || undefined,
        }),
      });
      setEditTarget(null);
      setNotice("Leave updated.");
      reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const transition = async (leave: LeaveRow, action: "approve" | "reject" | "cancel") => {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/technicians/leaves/${leave.id}/${action}`, { method: "POST", body: JSON.stringify({}) });
      setRejectTarget(null);
      setCancelTarget(null);
      setNotice(`Leave ${action === "approve" ? "approved" : action === "reject" ? "rejected" : "cancelled"}.`);
      reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <PageHeader title="Leave management" subtitle="Track and approve technician leaves and days off.">
        {canManage ? (
          <button
            className="btn-primary"
            onClick={() => {
              setError(null);
              setShowNew(true);
            }}
          >
            + New leave
          </button>
        ) : null}
      </PageHeader>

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
            className="input max-w-[10rem]"
            value={filters.status ?? ""}
            onChange={(e) => setFilter("status", e.target.value)}
          >
            <option value="">All statuses</option>
            {LEAVE_STATUSES.map((s) => (
              <option key={s} value={s}>
                {humanize(s)}
              </option>
            ))}
          </select>
          <select
            className="input max-w-[12rem]"
            value={filters.leaveType ?? ""}
            onChange={(e) => setFilter("leaveType", e.target.value)}
          >
            <option value="">All types</option>
            {LEAVE_TYPES.map((t) => (
              <option key={t} value={t}>
                {humanize(t)}
              </option>
            ))}
          </select>
          <input
            className="input max-w-[10rem]"
            type="date"
            value={filters.from ?? ""}
            onChange={(e) => setFilter("from", e.target.value)}
            title="From date"
          />
          <input
            className="input max-w-[10rem]"
            type="date"
            value={filters.to ?? ""}
            onChange={(e) => setFilter("to", e.target.value)}
            title="To date"
          />
          <span className="text-xs text-slate-400">{data?.total ?? 0} leaves</span>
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
                    <th className="table-th">Start</th>
                    <th className="table-th">End</th>
                    <th className="table-th">Days</th>
                    <th className="table-th">Reason</th>
                    <th className="table-th">Status</th>
                    <th className="table-th">Approved by / date</th>
                    {canManage ? <th className="table-th text-right">Actions</th> : null}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.items.map((l) => (
                    <tr key={l.id} className="hover:bg-slate-50">
                      <td className="table-td font-medium text-slate-700">
                        {l.technician.fullName}
                        <span className="ml-1 text-xs text-slate-400">({l.technician.code})</span>
                      </td>
                      <td className="table-td whitespace-nowrap text-slate-500">{humanize(l.leaveType)}</td>
                      <td className="table-td whitespace-nowrap text-slate-500">{fmtDate(l.startDate)}</td>
                      <td className="table-td whitespace-nowrap text-slate-500">{fmtDate(l.endDate)}</td>
                      <td className="table-td text-slate-500">{daysCount(l.startDate, l.endDate)}</td>
                      <td className="table-td max-w-[16rem] truncate text-slate-500" title={l.reason ?? ""}>
                        {l.reason ?? "—"}
                      </td>
                      <td className="table-td">
                        <Chip value={l.status} />
                      </td>
                      <td className="table-td whitespace-nowrap text-slate-500">
                        {l.approvedBy ? (
                          <>
                            {l.approvedBy}
                            <span className="block text-xs text-slate-400">{fmtDate(l.approvalDate)}</span>
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                      {canManage ? (
                        <td className="table-td text-right">
                          <div className="flex justify-end gap-1">
                            {l.status === "PENDING" ? (
                              <>
                                <button
                                  className="btn-secondary !px-2.5 !py-1 text-xs"
                                  onClick={() => transition(l, "approve")}
                                  disabled={busy}
                                >
                                  Approve
                                </button>
                                <button
                                  className="btn-secondary !px-2.5 !py-1 text-xs"
                                  onClick={() => {
                                    setError(null);
                                    setRejectTarget(l);
                                  }}
                                >
                                  Reject
                                </button>
                                <button
                                  className="btn-secondary !px-2.5 !py-1 text-xs"
                                  onClick={() => {
                                    setError(null);
                                    setEditTarget(l);
                                  }}
                                >
                                  Edit
                                </button>
                              </>
                            ) : null}
                            {l.status === "PENDING" || l.status === "APPROVED" ? (
                              <button
                                className="btn-danger !px-2.5 !py-1 text-xs"
                                onClick={() => {
                                  setError(null);
                                  setCancelTarget(l);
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
                    <EmptyRow colSpan={canManage ? 9 : 8} label="No leaves found" />
                  ) : null}
                </tbody>
              </table>
            </div>
            <Pagination page={data.page} limit={data.limit} total={data.total} onPageChange={setPage} />
          </>
        )}
      </div>

      {showNew ? (
        <Modal title="New leave" onClose={() => setShowNew(false)} wide>
          <LeaveForm technicians={technicians} onSubmit={createLeave} onClose={() => setShowNew(false)} busy={busy} error={error} />
        </Modal>
      ) : null}

      {editTarget ? (
        <Modal title={`Edit leave — ${editTarget.technician.fullName}`} onClose={() => setEditTarget(null)} wide>
          <LeaveForm
            technicians={technicians}
            initial={editTarget}
            onSubmit={(payload) => saveEdit(payload)}
            onClose={() => setEditTarget(null)}
            busy={busy}
            error={error}
          />
        </Modal>
      ) : null}

      {rejectTarget ? (
        <ConfirmDialog
          title={`Reject leave for ${rejectTarget.technician.fullName}?`}
          message={`The leave from ${fmtDate(rejectTarget.startDate)} to ${fmtDate(rejectTarget.endDate)} will be rejected.`}
          confirmLabel="Reject leave"
          danger
          onConfirm={() => transition(rejectTarget, "reject")}
          onCancel={() => setRejectTarget(null)}
          busy={busy}
        />
      ) : null}

      {cancelTarget ? (
        <ConfirmDialog
          title={`Cancel leave for ${cancelTarget.technician.fullName}?`}
          message={`The leave from ${fmtDate(cancelTarget.startDate)} to ${fmtDate(cancelTarget.endDate)} will be cancelled.`}
          confirmLabel="Cancel leave"
          danger
          onConfirm={() => transition(cancelTarget, "cancel")}
          onCancel={() => setCancelTarget(null)}
          busy={busy}
        />
      ) : null}
    </div>
  );
}
