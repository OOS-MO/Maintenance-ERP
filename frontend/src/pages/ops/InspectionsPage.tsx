// PART 03 §17-4: Inspection workspace (Module B) — list + edit.
import { useEffect, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ErrorBanner, Field, Modal, Pagination, Spinner, SuccessBanner } from "../../components/ui";
import { EmptyRow, PageHeader, fmtDate, humanize, useList } from "../../components/master";
import { OpsChip } from "../../components/ops";

interface InspectionRow {
  id: string;
  inspectionNumber: string;
  inspectionType: string;
  inspectionDate: string;
  problemDescription: string | null;
  observedConditions: string | null;
  suspectedCause: string | null;
  recommendedAction: string | null;
  requiredDurationMinutes: number | null;
  requiredMaterials: string | null;
  customerRemarks: string | null;
  internalRemarks: string | null;
  result: string | null;
  serviceRequest: { id: string; requestNumber: string; status: string };
  inspector: { id: string; fullName: string };
  requiredCategory: { id: string; code: string; nameEn: string } | null;
  skills: { skill: { id: string; code: string; nameEn: string } }[];
}

const INSPECTION_RESULTS = [
  "NO_INSPECTION_REQUIRED",
  "INSPECTION_COMPLETED",
  "ADDITIONAL_INSPECTION_REQUIRED",
  "CUSTOMER_INFORMATION_REQUIRED",
  "REQUIRES_COMMERCIAL_REVIEW",
  "NOT_SERVICEABLE",
];

export default function InspectionsPage() {
  const [params] = useSearchParams();
  const requestFilter = params.get("request") ?? "";
  const { hasPermission } = useAuth();
  const { data, error, setError, filters, setFilters, setPage, q, setQ, reload } = useList<InspectionRow>("/api/inspections");
  const [editTarget, setEditTarget] = useState<InspectionRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  // deep-link support: /operations/inspections?request=<id>
  useEffect(() => {
    if (requestFilter) setFilters({ ...filters, serviceRequestId: requestFilter });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestFilter]);

  const canUpdate = hasPermission("inspections.update");
  const canApprove = hasPermission("inspections.approve");
  const setFilter = (key: string, value: string) => setFilters({ ...filters, [key]: value });

  const saveEdit = async (payload: Record<string, unknown>) => {
    if (!editTarget) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/inspections/${editTarget.id}`, { method: "PATCH", body: JSON.stringify(payload) });
      setEditTarget(null);
      setNotice("Inspection updated.");
      reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const approve = async (insp: InspectionRow) => {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/inspections/${insp.id}/approve`, { method: "POST", body: JSON.stringify({}) });
      setNotice(`Inspection ${insp.inspectionNumber} approved.`);
      reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <PageHeader title="Inspection workspace" subtitle="Triage assessments recorded against service requests." />
      {notice ? <SuccessBanner>{notice}</SuccessBanner> : null}

      <div className="card overflow-hidden">
        <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 px-4 py-3">
          <input className="input max-w-[16rem]" placeholder="Search inspections…" value={q} onChange={(e) => setQ(e.target.value)} />
          <select className="input max-w-[14rem]" value={filters.result ?? ""} onChange={(e) => setFilter("result", e.target.value)}>
            <option value="">All results</option>
            {INSPECTION_RESULTS.map((r) => (
              <option key={r} value={r}>
                {humanize(r)}
              </option>
            ))}
          </select>
          <select className="input max-w-[12rem]" value={filters.inspectionType ?? ""} onChange={(e) => setFilter("inspectionType", e.target.value)}>
            <option value="">All types</option>
            {["INITIAL", "FOLLOW_UP", "VERIFICATION", "OTHER"].map((t) => (
              <option key={t} value={t}>
                {humanize(t)}
              </option>
            ))}
          </select>
          {requestFilter ? (
            <button className="btn-secondary !px-2.5 !py-1 text-xs" onClick={() => setFilter("serviceRequestId", "")}>
              Clear request filter
            </button>
          ) : null}
          <span className="text-xs text-slate-400">{data?.total ?? 0} inspections</span>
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
                    <th className="table-th">Number</th>
                    <th className="table-th">Request</th>
                    <th className="table-th">Inspector</th>
                    <th className="table-th">Date</th>
                    <th className="table-th">Type</th>
                    <th className="table-th">Recommended action</th>
                    <th className="table-th">Result</th>
                    <th className="table-th text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.items.map((i) => (
                    <tr key={i.id} className="hover:bg-slate-50">
                      <td className="table-td whitespace-nowrap font-medium text-slate-700">{i.inspectionNumber}</td>
                      <td className="table-td">
                        <Link className="text-blue-700 hover:underline" to={`/operations/requests/${i.serviceRequest.id}`}>
                          {i.serviceRequest.requestNumber}
                        </Link>
                      </td>
                      <td className="table-td text-slate-500">{i.inspector.fullName}</td>
                      <td className="table-td whitespace-nowrap text-slate-500">{fmtDate(i.inspectionDate)}</td>
                      <td className="table-td text-slate-500">{humanize(i.inspectionType)}</td>
                      <td className="table-td max-w-[16rem] truncate text-slate-500" title={i.recommendedAction ?? ""}>
                        {i.recommendedAction ?? "—"}
                      </td>
                      <td className="table-td">{i.result ? <OpsChip value={i.result} /> : <span className="text-xs text-slate-400">Pending</span>}</td>
                      <td className="table-td text-right">
                        <div className="flex justify-end gap-1">
                          {canUpdate ? (
                            <button
                              className="btn-secondary !px-2.5 !py-1 text-xs"
                              onClick={() => {
                                setError(null);
                                setEditTarget(i);
                              }}
                            >
                              Edit
                            </button>
                          ) : null}
                          {canApprove && i.result ? (
                            <button className="btn-secondary !px-2.5 !py-1 text-xs" onClick={() => approve(i)} disabled={busy}>
                              Approve
                            </button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  ))}
                  {data.items.length === 0 ? <EmptyRow colSpan={8} label="No inspections found" /> : null}
                </tbody>
              </table>
            </div>
            <Pagination page={data.page} limit={data.limit} total={data.total} onPageChange={setPage} />
          </>
        )}
      </div>

      {editTarget ? (
        <Modal title={`Inspection ${editTarget.inspectionNumber}`} onClose={() => setEditTarget(null)} wide>
          <InspectionEditForm initial={editTarget} onSubmit={saveEdit} onClose={() => setEditTarget(null)} busy={busy} error={error} />
        </Modal>
      ) : null}
    </div>
  );
}

function InspectionEditForm({
  initial,
  onSubmit,
  onClose,
  busy,
  error,
}: {
  initial: InspectionRow;
  onSubmit: (payload: Record<string, unknown>) => void;
  onClose: () => void;
  busy: boolean;
  error: string | null;
}) {
  const [form, setForm] = useState({
    inspectionType: initial.inspectionType,
    result: initial.result ?? "",
    problemDescription: initial.problemDescription ?? "",
    observedConditions: initial.observedConditions ?? "",
    suspectedCause: initial.suspectedCause ?? "",
    recommendedAction: initial.recommendedAction ?? "",
    requiredDurationMinutes: initial.requiredDurationMinutes?.toString() ?? "",
    requiredMaterials: initial.requiredMaterials ?? "",
    customerRemarks: initial.customerRemarks ?? "",
    internalRemarks: initial.internalRemarks ?? "",
  });
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onSubmit({
          inspectionType: form.inspectionType,
          result: form.result || undefined,
          problemDescription: form.problemDescription || undefined,
          observedConditions: form.observedConditions || undefined,
          suspectedCause: form.suspectedCause || undefined,
          recommendedAction: form.recommendedAction || undefined,
          requiredDurationMinutes: form.requiredDurationMinutes ? Number(form.requiredDurationMinutes) : undefined,
          requiredMaterials: form.requiredMaterials || undefined,
          customerRemarks: form.customerRemarks || undefined,
          internalRemarks: form.internalRemarks || undefined,
        });
      }}
      className="space-y-4"
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Inspection type">
          <select className="input" value={form.inspectionType} onChange={set("inspectionType")}>
            {["INITIAL", "FOLLOW_UP", "VERIFICATION", "OTHER"].map((t) => (
              <option key={t} value={t}>
                {humanize(t)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Result" hint="Changing the result re-drives the request status while it is still on a review desk.">
          <select className="input" value={form.result} onChange={set("result")}>
            <option value="">— pending —</option>
            {INSPECTION_RESULTS.map((r) => (
              <option key={r} value={r}>
                {humanize(r)}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <Field label="Problem description">
        <textarea className="input" rows={2} value={form.problemDescription} onChange={set("problemDescription")} />
      </Field>
      <Field label="Observed conditions">
        <textarea className="input" rows={2} value={form.observedConditions} onChange={set("observedConditions")} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Suspected cause">
          <input className="input" value={form.suspectedCause} onChange={set("suspectedCause")} />
        </Field>
        <Field label="Recommended action">
          <input className="input" value={form.recommendedAction} onChange={set("recommendedAction")} />
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Estimated duration (minutes)">
          <input className="input" type="number" min={0} value={form.requiredDurationMinutes} onChange={set("requiredDurationMinutes")} />
        </Field>
        <Field label="Required materials (preliminary)">
          <input className="input" value={form.requiredMaterials} onChange={set("requiredMaterials")} />
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Customer remarks">
          <textarea className="input" rows={2} value={form.customerRemarks} onChange={set("customerRemarks")} />
        </Field>
        <Field label="Internal remarks">
          <textarea className="input" rows={2} value={form.internalRemarks} onChange={set("internalRemarks")} />
        </Field>
      </div>
      <ErrorBanner error={error} />
      <div className="flex justify-end gap-2 pt-2">
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? "Saving…" : "Save inspection"}
        </button>
      </div>
    </form>
  );
}

/** Photo panel for one inspection (used inside the work request flows). */
