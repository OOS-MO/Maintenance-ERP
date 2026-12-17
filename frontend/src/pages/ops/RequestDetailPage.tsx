// PART 03 §17-2/3: Service Request details + review workflow actions,
// inspections, linked work orders, attachments and activity history.
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ErrorBanner, Field, Modal, Spinner, SuccessBanner } from "../../components/ui";
import { PageHeader, fmtDate, fmtDateTime, humanize, useCatalog } from "../../components/master";
import { AttachmentPanel, Detail, OpsChip, PriorityChip, ReasonDialog, SectionCard, Timeline, useDetail } from "../../components/ops";
import { CommercialChip, fmtAmount } from "../../components/commercial";

interface RequestDetail {
  id: string;
  requestNumber: string;
  status: string;
  statusReason: string | null;
  rejectionReason: string | null;
  cancellationReason: string | null;
  priority: string;
  source: string;
  requestDate: string;
  preferredVisitDate: string | null;
  unit: string | null;
  contactPerson: string | null;
  contactPhone: string | null;
  serviceDescription: string | null;
  reportedProblem: string | null;
  internalNotes: string | null;
  customer: { id: string; code: string; firstName: string | null; lastName: string | null; companyName: string | null; primaryPhone: string; whatsapp: string | null };
  property: { id: string; code: string; name: string; compound: string | null; zone: string | null; unitNumber: string | null; address: string | null };
  category: { id: string; code: string; nameEn: string };
  service: { id: string; code: string; nameEn: string } | null;
  coordinator: { id: string; fullName: string } | null;
  inspections: {
    id: string;
    inspectionNumber: string;
    inspectionType: string;
    inspectionDate: string;
    result: string | null;
    recommendedAction: string | null;
    inspector: { id: string; fullName: string };
  }[];
  workOrders: { id: string; workOrderNumber: string; status: string; workOrderType: string; priority: string; plannedStartDate: string | null }[];
}

interface AuditRow {
  id: string;
  action: string;
  createdAt: string;
  user: { id: string; fullName: string } | null;
  before: unknown;
  after: unknown;
}

// Review-workflow targets offered in the UI; the backend map remains
// the single source of truth - anything invalid is rejected there.
const NEXT_STATUS_OPTIONS: Record<string, { to: string; needsReason: boolean }[]> = {
  NEW: [
    { to: "UNDER_REVIEW", needsReason: false },
    { to: "INSPECTION_REQUIRED", needsReason: false },
    { to: "AWAITING_CUSTOMER_INFORMATION", needsReason: false },
    { to: "PENDING_COMMERCIAL_APPROVAL", needsReason: false },
    { to: "REJECTED", needsReason: true },
    { to: "CANCELLED", needsReason: true },
  ],
  UNDER_REVIEW: [
    { to: "INSPECTION_REQUIRED", needsReason: false },
    { to: "READY_FOR_OPERATIONAL_APPROVAL", needsReason: false },
    { to: "AWAITING_CUSTOMER_INFORMATION", needsReason: false },
    { to: "PENDING_COMMERCIAL_APPROVAL", needsReason: false },
    { to: "REJECTED", needsReason: true },
    { to: "CANCELLED", needsReason: true },
  ],
  AWAITING_CUSTOMER_INFORMATION: [
    { to: "UNDER_REVIEW", needsReason: false },
    { to: "INSPECTION_REQUIRED", needsReason: false },
    { to: "READY_FOR_OPERATIONAL_APPROVAL", needsReason: false },
    { to: "CANCELLED", needsReason: true },
  ],
  INSPECTION_REQUIRED: [
    { to: "UNDER_REVIEW", needsReason: false },
    { to: "READY_FOR_OPERATIONAL_APPROVAL", needsReason: false },
    { to: "PENDING_COMMERCIAL_APPROVAL", needsReason: false },
    { to: "REJECTED", needsReason: true },
    { to: "CANCELLED", needsReason: true },
  ],
  READY_FOR_OPERATIONAL_APPROVAL: [
    { to: "APPROVED_FOR_EXECUTION", needsReason: false },
    { to: "PENDING_COMMERCIAL_APPROVAL", needsReason: false },
    { to: "REJECTED", needsReason: true },
    { to: "CANCELLED", needsReason: true },
  ],
  PENDING_COMMERCIAL_APPROVAL: [
    { to: "UNDER_REVIEW", needsReason: false },
    { to: "CANCELLED", needsReason: true },
  ],
  APPROVED_FOR_EXECUTION: [{ to: "CANCELLED", needsReason: true }],
  CONVERTED_TO_WORK_ORDER: [],
  REJECTED: [],
  CANCELLED: [],
};

const INSPECTION_RESULTS = [
  "NO_INSPECTION_REQUIRED",
  "INSPECTION_COMPLETED",
  "ADDITIONAL_INSPECTION_REQUIRED",
  "CUSTOMER_INFORMATION_REQUIRED",
  "REQUIRES_COMMERCIAL_REVIEW",
  "NOT_SERVICEABLE",
];

export default function RequestDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { hasPermission } = useAuth();
  const { data, error, setError, reload } = useDetail<RequestDetail>(`/api/service-requests/${id}`);
  const activity = useDetail<{ items: AuditRow[] }>(`/api/service-requests/${id}/activity`);
  const users = useCatalog<{ id: string; fullName: string }>("/api/users?limit=100");

  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [reasonTarget, setReasonTarget] = useState<{ to: string } | null>(null);
  const [showInspection, setShowInspection] = useState(false);

  const canReview = hasPermission("service_requests.review");
  const canReject = hasPermission("service_requests.reject");
  const canUpdate = hasPermission("service_requests.update");
  const canConvert = hasPermission("service_requests.convert") && hasPermission("work_orders.create");
  const canCreateInspection = hasPermission("inspections.create");
  const canViewQuotations = hasPermission("quotations.view");

  const transition = async (to: string, reason?: string) => {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/service-requests/${id}/transition`, { method: "POST", body: JSON.stringify({ status: to, reason: reason || undefined }) });
      setReasonTarget(null);
      setNotice(`Request moved to ${humanize(to)}.`);
      reload();
      activity.reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const assignCoordinator = async (coordinatorId: string) => {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/service-requests/${id}/assign`, { method: "POST", body: JSON.stringify({ coordinatorId }) });
      setNotice("Coordinator assigned.");
      reload();
      activity.reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const createInspection = async (payload: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await api("/api/inspections", { method: "POST", body: JSON.stringify({ serviceRequestId: id, ...payload }) });
      setShowInspection(false);
      setNotice("Inspection recorded.");
      reload();
      activity.reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const convert = async () => {
    setBusy(true);
    setError(null);
    try {
      const wo = await api<{ id: string; workOrderNumber: string }>("/api/work-orders", {
        method: "POST",
        body: JSON.stringify({
          serviceRequestId: id,
          customerId: data!.customer.id,
          propertyId: data!.property.id,
          unit: data!.unit ?? undefined,
          categoryId: data!.category.id,
          workOrderType: "CORRECTIVE_MAINTENANCE",
          jobDescription: data!.reportedProblem ?? data!.serviceDescription ?? data!.requestNumber,
          priority: data!.priority,
          preferredVisitNote: undefined,
        }),
      });
      setNotice(`Work order ${wo.workOrderNumber} created.`);
      navigate(`/operations/work-orders/${wo.id}`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  if (!data) return error ? <ErrorBanner error={error} /> : <Spinner label="Loading request…" />;

  const options = NEXT_STATUS_OPTIONS[data.status] ?? [];
  const customerName = data.customer.companyName ?? `${data.customer.firstName ?? ""} ${data.customer.lastName ?? ""}`.trim();

  return (
    <div className="space-y-6">
      <PageHeader title={`Request ${data.requestNumber}`} subtitle={`${customerName} · ${data.property.name}`}>
        <div className="flex flex-wrap items-center gap-2">
          <OpsChip value={data.status} />
          <PriorityChip value={data.priority} />
          {data.status === "APPROVED_FOR_EXECUTION" && canConvert ? (
            <button className="btn-primary" onClick={convert} disabled={busy}>
              {busy ? "Converting…" : "Convert to work order"}
            </button>
          ) : null}
          <Link className="btn-secondary" to="/operations/requests">
            Back
          </Link>
        </div>
      </PageHeader>

      {notice ? <SuccessBanner>{notice}</SuccessBanner> : null}
      {error ? <ErrorBanner error={error} /> : null}

      {data.rejectionReason ? (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          <strong>Rejection reason:</strong> {data.rejectionReason}
        </div>
      ) : null}
      {data.cancellationReason ? (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <strong>Cancellation reason:</strong> {data.cancellationReason}
        </div>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <SectionCard title="Request information">
            <div className="grid gap-4 sm:grid-cols-3">
              <Detail label="Customer">
                <Link className="text-blue-700 hover:underline" to={`/customers/${data.customer.id}`}>
                  {customerName} ({data.customer.code})
                </Link>
              </Detail>
              <Detail label="Phone">{data.customer.primaryPhone}</Detail>
              <Detail label="Source">{humanize(data.source)}</Detail>
              <Detail label="Property">
                <Link className="text-blue-700 hover:underline" to={`/properties/${data.property.id}`}>
                  {data.property.name}
                </Link>
                {data.property.compound ? ` · ${data.property.compound}` : ""}
                {data.unit ? ` · ${data.unit}` : ""}
              </Detail>
              <Detail label="Requested on">{fmtDateTime(data.requestDate)}</Detail>
              <Detail label="Preferred visit">{fmtDate(data.preferredVisitDate)}</Detail>
              <Detail label="Contact person">{data.contactPerson ?? "—"}</Detail>
              <Detail label="Contact phone">{data.contactPhone ?? "—"}</Detail>
              <Detail label="Category">{data.category.nameEn}</Detail>
              <Detail label="Service type">{data.service?.nameEn ?? "—"}</Detail>
              <Detail label="Coordinator">{data.coordinator?.fullName ?? "—"}</Detail>
              <Detail label="Status reason">{data.statusReason ?? "—"}</Detail>
            </div>
            <div className="mt-4 space-y-3">
              {data.serviceDescription ? (
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Service description</div>
                  <p className="text-sm text-slate-700">{data.serviceDescription}</p>
                </div>
              ) : null}
              {data.reportedProblem ? (
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Reported problem</div>
                  <p className="whitespace-pre-wrap text-sm text-slate-700">{data.reportedProblem}</p>
                </div>
              ) : null}
              {data.internalNotes ? (
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Internal notes</div>
                  <p className="whitespace-pre-wrap text-sm text-slate-700">{data.internalNotes}</p>
                </div>
              ) : null}
            </div>
          </SectionCard>

          <SectionCard
            title="Inspections"
            subtitle={`${data.inspections.length} record(s)`}
            actions={
              canCreateInspection && !["CONVERTED_TO_WORK_ORDER", "REJECTED", "CANCELLED"].includes(data.status) ? (
                <button className="btn-secondary" onClick={() => setShowInspection(true)} disabled={busy}>
                  + Record inspection
                </button>
              ) : null
            }
          >
            {data.inspections.length === 0 ? (
              <p className="text-sm text-slate-400">No inspections recorded.</p>
            ) : (
              <ul className="space-y-3">
                {data.inspections.map((insp) => (
                  <li key={insp.id} className="rounded border border-slate-100 px-3 py-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <Link className="text-sm font-medium text-blue-700 hover:underline" to={`/operations/inspections?request=${data.id}`}>
                          {insp.inspectionNumber}
                        </Link>
                        <span className="ml-2 text-xs text-slate-400">
                          {humanize(insp.inspectionType)} · {fmtDate(insp.inspectionDate)} · by {insp.inspector.fullName}
                        </span>
                      </div>
                      {insp.result ? <OpsChip value={insp.result} /> : <span className="text-xs text-slate-400">Result pending</span>}
                    </div>
                    {insp.recommendedAction ? <p className="mt-1 text-sm text-slate-500">{insp.recommendedAction}</p> : null}
                  </li>
                ))}
              </ul>
            )}
          </SectionCard>

          <SectionCard title="Linked work orders" subtitle={`${data.workOrders.length} work order(s)`}>
            {data.workOrders.length === 0 ? (
              <p className="text-sm text-slate-400">No work orders created from this request yet.</p>
            ) : (
              <ul className="space-y-2">
                {data.workOrders.map((wo) => (
                  <li key={wo.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-100 px-3 py-2">
                    <div>
                      <Link className="text-sm font-medium text-blue-700 hover:underline" to={`/operations/work-orders/${wo.id}`}>
                        {wo.workOrderNumber}
                      </Link>
                      <span className="ml-2 text-xs text-slate-400">
                        {humanize(wo.workOrderType)} · {humanize(wo.priority)}
                        {wo.plannedStartDate ? ` · planned ${fmtDate(wo.plannedStartDate)}` : ""}
                      </span>
                    </div>
                    <OpsChip value={wo.status} />
                  </li>
                ))}
              </ul>
            )}
          </SectionCard>

          {/* PART 04 §9: the request's quotations (commercial desk) */}
          {canViewQuotations ? <RequestQuotationsPanel requestId={data.id} requestStatus={data.status} onChanged={reload} /> : null}

          <SectionCard title="Activity history" subtitle="Immutable audit trail">
            <Timeline
              items={(activity.data?.items ?? []).map((a) => ({
                id: a.id,
                at: a.createdAt,
                title: `${humanize(a.action)}${a.user ? ` — ${a.user.fullName}` : ""}`,
                body: describeAudit(a),
              }))}
            />
          </SectionCard>
        </div>

        <div className="space-y-6">
          <SectionCard title="Review workflow">
            {options.length === 0 ? (
              <p className="text-sm text-slate-400">This request is in a terminal status.</p>
            ) : canReview ? (
              <div className="flex flex-wrap gap-2">
                {options
                  .filter((o) => o.to !== "REJECTED" || canReject)
                  .map((o) => (
                    <button
                      key={o.to}
                      className={o.to === "REJECTED" || o.to === "CANCELLED" ? "btn-danger !px-3 !py-1.5 text-xs" : "btn-secondary !px-3 !py-1.5 text-xs"}
                      disabled={busy}
                      onClick={() => (o.needsReason ? setReasonTarget({ to: o.to }) : transition(o.to))}
                    >
                      {humanize(o.to)}
                    </button>
                  ))}
              </div>
            ) : (
              <p className="text-sm text-slate-400">You do not have permission to move this request.</p>
            )}
          </SectionCard>

          <SectionCard title="Coordinator">
            {hasPermission("service_requests.assign") ? (
              <select
                className="input"
                value={data.coordinator?.id ?? ""}
                disabled={busy}
                onChange={(e) => e.target.value && assignCoordinator(e.target.value)}
              >
                <option value="">— unassigned —</option>
                {users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.fullName}
                  </option>
                ))}
              </select>
            ) : (
              <p className="text-sm text-slate-600">{data.coordinator?.fullName ?? "—"}</p>
            )}
          </SectionCard>

          <SectionCard title="Attachments" subtitle="Request photos and documents">
            <AttachmentPanel entityType="SERVICE_REQUEST" entityId={data.id} canWrite={canUpdate} onChanged={reload} />
          </SectionCard>
        </div>
      </div>

      {reasonTarget ? (
        <ReasonDialog
          title={`Move request to ${humanize(reasonTarget.to)}`}
          message="A reason is required for this transition and will be stored in the audit trail."
          confirmLabel="Confirm"
          reasonLabel="Reason"
          danger={reasonTarget.to === "REJECTED" || reasonTarget.to === "CANCELLED"}
          onConfirm={(reason) => transition(reasonTarget.to, reason)}
          onCancel={() => setReasonTarget(null)}
          busy={busy}
        />
      ) : null}

      {showInspection ? (
        <Modal title="Record inspection" onClose={() => setShowInspection(false)} wide>
          <InspectionForm users={users} onSubmit={createInspection} onClose={() => setShowInspection(false)} busy={busy} error={error} />
        </Modal>
      ) : null}
    </div>
  );
}

function describeAudit(row: AuditRow): string {
  const after = row.after as Record<string, unknown> | null;
  const before = row.before as Record<string, unknown> | null;
  const parts: string[] = [];
  if (before?.status) parts.push(`from ${humanize(String(before.status))}`);
  if (after?.status) parts.push(`to ${humanize(String(after.status))}`);
  if (after?.reason) parts.push(`reason: ${String(after.reason)}`);
  if (after?.requestNumber) parts.push(String(after.requestNumber));
  if (after?.coordinatorName) parts.push(`coordinator: ${String(after.coordinatorName)}`);
  return parts.join(" · ");
}

function InspectionForm({
  users,
  onSubmit,
  onClose,
  busy,
  error,
}: {
  users: { id: string; fullName: string }[];
  onSubmit: (payload: Record<string, unknown>) => void;
  onClose: () => void;
  busy: boolean;
  error: string | null;
}) {
  const [form, setForm] = useState({
    inspectorId: "",
    inspectionType: "INITIAL",
    result: "",
    problemDescription: "",
    observedConditions: "",
    suspectedCause: "",
    recommendedAction: "",
    requiredDurationMinutes: "",
    requiredMaterials: "",
    customerRemarks: "",
    internalRemarks: "",
  });
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit({
          inspectorId: form.inspectorId,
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
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Inspector">
          <select className="input" required value={form.inspectorId} onChange={set("inspectorId")}>
            <option value="">— select inspector —</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.fullName}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Inspection type">
          <select className="input" required value={form.inspectionType} onChange={set("inspectionType")}>
            {["INITIAL", "FOLLOW_UP", "VERIFICATION", "OTHER"].map((t) => (
              <option key={t} value={t}>
                {humanize(t)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Result (optional now)">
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
          {busy ? "Saving…" : "Record inspection"}
        </button>
      </div>
    </form>
  );
}

// ---------------- PART 04: request quotations panel ----------------
interface RequestQuotationRow {
  id: string;
  quotationNumber: string;
  revision: number;
  status: string;
  currency: string;
  grandTotal: string;
  validUntil: string;
  isExpired: boolean;
  createdAt: string;
}

function RequestQuotationsPanel({
  requestId,
  requestStatus,
  onChanged,
}: {
  requestId: string;
  requestStatus: string;
  onChanged: () => void;
}) {
  const { hasPermission } = useAuth();
  const { data, error, reload } = useDetail<{ items: RequestQuotationRow[] }>(`/api/quotations?serviceRequestId=${requestId}&limit=50`);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [target, setTarget] = useState<"APPROVED_FOR_EXECUTION" | "UNDER_REVIEW" | null>(null);

  const runTransition = async (status: "APPROVED_FOR_EXECUTION" | "UNDER_REVIEW", reason: string) => {
    setBusy(true);
    setActionError(null);
    try {
      await api(`/api/service-requests/${requestId}/transition`, {
        method: "POST",
        body: JSON.stringify({ status, reason }),
      });
      setTarget(null);
      reload();
      onChanged();
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const items = data?.items ?? [];

  return (
    <SectionCard
      title="Quotations"
      subtitle={`${items.length} quotation(s) linked to this request`}
    >
      {requestStatus === "PENDING_COMMERCIAL_APPROVAL" ? (
        <div className="mb-3 rounded-md border border-purple-200 bg-purple-50 px-3 py-2 text-sm text-purple-800">
          Waiting for the customer's decision on the quotation.
          {hasPermission("quotations.waive") && hasPermission("quotations.customer_decision.record") ? (
            <button
              className="btn-secondary ml-3 !px-2.5 !py-1 text-xs"
              disabled={busy}
              onClick={() => setTarget("APPROVED_FOR_EXECUTION")}
            >
              Approve without charge (waiver)
            </button>
          ) : null}
          {hasPermission("service_requests.review") ? (
            <button
              className="btn-secondary ml-2 !px-2.5 !py-1 text-xs"
              disabled={busy}
              onClick={() => setTarget("UNDER_REVIEW")}
            >
              Return to review desk
            </button>
          ) : null}
        </div>
      ) : null}
      <ErrorBanner error={actionError} />
      {error ? <ErrorBanner error={error} /> : null}
      {!data && !error ? (
        <p className="text-sm text-slate-400">Loading quotations…</p>
      ) : items.length === 0 ? (
        <p className="text-sm text-slate-400">No quotations created for this request yet.</p>
      ) : (
        <ul className="space-y-2">
          {items.map((q) => (
            <li key={q.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-100 px-3 py-2">
              <div className="text-sm">
                <Link className="font-mono text-xs font-medium text-blue-700 hover:underline" to={`/commercial/quotations/${q.id}`}>
                  {q.quotationNumber}
                </Link>
                <span className="ml-1 text-xs text-slate-400">rev {q.revision}</span>
                <span className="ml-3 text-xs text-slate-500">{fmtAmount(q.grandTotal, q.currency)}</span>
                <span className="ml-3 text-xs text-slate-400">valid until {fmtDate(q.validUntil)}</span>
              </div>
              <div className="flex items-center gap-1">
                <CommercialChip value={q.status} />
                {q.isExpired ? <span className="badge bg-amber-100 text-amber-700">Expired</span> : null}
              </div>
            </li>
          ))}
        </ul>
      )}

      {target ? (
        <ReasonDialog
          title={target === "APPROVED_FOR_EXECUTION" ? "Approve without charge (waiver)" : "Return to review desk"}
          message={
            target === "APPROVED_FOR_EXECUTION"
              ? "This bypasses the customer's quotation decision. The mandatory reason is stored in the audit trail."
              : "The request returns to the review desk (UNDER_REVIEW). A reason is mandatory."
          }
          confirmLabel={target === "APPROVED_FOR_EXECUTION" ? "Approve without charge" : "Return to review"}
          reasonLabel="Reason"
          danger={target === "APPROVED_FOR_EXECUTION"}
          onConfirm={(reason) => runTransition(target, reason)}
          onCancel={() => setTarget(null)}
          busy={busy}
        />
      ) : null}
    </SectionCard>
  );
}
