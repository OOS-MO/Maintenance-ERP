// PART 03 §17-6/8/10/11: Work Order details — the operations cockpit:
// controlled transitions, technician assignment, scheduling, execution
// tracking, completion & verification, attachments and history.
import { useState } from "react";
import { Link, useParams } from "react-router";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ErrorBanner, Field, Modal, Spinner, SuccessBanner } from "../../components/ui";
import { PageHeader, fmtDate, fmtDateTime, humanize, useCatalog } from "../../components/master";
import { AttachmentPanel, Detail, OpsChip, PriorityChip, ReasonDialog, SectionCard, Timeline, useDetail } from "../../components/ops";
import { CommercialChip, fmtAmount } from "../../components/commercial";
import { money, useAction } from "../../components/finance";

interface WorkOrderDetail {
  id: string;
  workOrderNumber: string;
  status: string;
  priority: string;
  workOrderType: string;
  jobDescription: string;
  jobScope: string | null;
  unit: string | null;
  plannedStartDate: string | null;
  plannedCompletionDate: string | null;
  actualStartDate: string | null;
  actualCompletionDate: string | null;
  safetyInstructions: string | null;
  customerAccessInstructions: string | null;
  internalNotes: string | null;
  approvalReference: string | null;
  approvedBy: string | null;
  cancellationReason: string | null;
  conversionReason: string | null;
  customer: { id: string; code: string; firstName: string | null; lastName: string | null; companyName: string | null; primaryPhone: string; whatsapp: string | null };
  property: { id: string; code: string; name: string; compound: string | null; zone: string | null; address: string | null; accessInstructions: string | null };
  category: { id: string; code: string; nameEn: string };
  service: { id: string; code: string; nameEn: string } | null;
  serviceRequest: { id: string; requestNumber: string; status: string; reportedProblem: string | null } | null;
  primaryTechnician: { id: string; code: string; fullName: string; mobile: string; status: string } | null;
  coordinator: { id: string; fullName: string } | null;
  approver: { id: string; fullName: string } | null;
  skills: { skill: { id: string; code: string; nameEn: string } }[];
  assignments: {
    id: string;
    technicianId: string;
    isPrimary: boolean;
    status: string;
    assignedAt: string;
    acceptedAt: string | null;
    endedAt: string | null;
    notes: string | null;
    overrideReason: string | null;
    technician: { id: string; code: string; fullName: string; status: string; technicianType: string };
  }[];
  scheduleSlots: {
    id: string;
    technicianId: string;
    scheduledStart: string;
    scheduledEnd: string;
    notes: string | null;
    overrideReason: string | null;
    rescheduleReason: string | null;
    supersededAt: string | null;
    technician: { id: string; code: string; fullName: string };
  }[];
  execution: {
    actualArrivalAt: string | null;
    actualStartAt: string | null;
    actualEndAt: string | null;
    workPerformed: string | null;
    findings: string | null;
    workNotes: string | null;
    additionalRecommendations: string | null;
    completionPercentage: number;
    customerAvailabilityIssues: string | null;
    delayReason: string | null;
    onHoldReason: string | null;
  } | null;
  events: {
    id: string;
    eventType: string;
    occurredAt: string;
    notes: string | null;
    correctionReason: string | null;
    correctsEventId: string | null;
    user: { id: string; fullName: string } | null;
    technician: { id: string; fullName: string } | null;
  }[];
  completion: {
    id: string;
    workPerformed: string | null;
    partsReplaced: string | null;
    outstandingIssues: string | null;
    recommendations: string | null;
    testResults: string | null;
    technicianComments: string | null;
    customerComments: string | null;
    checklist: { id: string; label: string; checked: boolean; note: string }[] | null;
    completionTimestamp: string;
    status: string;
    rejectionReason: string | null;
  } | null;
  verifications: {
    id: string;
    decision: string;
    observations: string | null;
    correctiveActions: string | null;
    reason: string | null;
    verifiedAt: string;
  }[];
  // PART 04 - commercial panel (§9)
  executedWithoutApproval: boolean;
  executedWithoutApprovalReason: string | null;
  supplementalRequired: boolean;
  quotation: {
    id: string;
    quotationNumber: string;
    revision: number;
    status: string;
    currency: string;
    grandTotal: string;
    validUntil: string;
    decisionChannel: string | null;
    decisionContactName: string | null;
    customerDecisionAt: string | null;
    decisionEvidenceFileId: string | null;
    warrantyDays: number | null;
    internalApprovalRequired: boolean;
  } | null;
  quotations: { id: string; revision: number; status: string; grandTotal: string; currency: string; createdAt: string }[];
  addendumQuotations: { id: string; quotationNumber: string; revision: number; status: string; grandTotal: string; currency: string; customerDecisionAt: string | null }[];
}

// Transition targets offered in the UI per status (the backend map stays
// the authority - invalid picks are rejected server-side).
const NEXT_STATUS: Record<string, { to: string; needsReason: boolean; needsApprovalRef?: boolean }[]> = {
  DRAFT: [
    { to: "PENDING_APPROVAL", needsReason: false },
    { to: "CANCELLED", needsReason: true },
  ],
  PENDING_APPROVAL: [
    { to: "APPROVED", needsReason: false, needsApprovalRef: true },
    { to: "CANCELLED", needsReason: true },
  ],
  APPROVED: [
    { to: "READY_FOR_ASSIGNMENT", needsReason: false },
    { to: "CANCELLED", needsReason: true },
  ],
  READY_FOR_ASSIGNMENT: [{ to: "CANCELLED", needsReason: true }],
  ASSIGNED: [
    { to: "PENDING_CUSTOMER", needsReason: true },
    { to: "PENDING_PARTS", needsReason: true },
    { to: "CANCELLED", needsReason: true },
  ],
  SCHEDULED: [
    { to: "PENDING_CUSTOMER", needsReason: true },
    { to: "PENDING_PARTS", needsReason: true },
    { to: "CANCELLED", needsReason: true },
  ],
  ACCEPTED_BY_TECHNICIAN: [
    { to: "PENDING_CUSTOMER", needsReason: true },
    { to: "PENDING_PARTS", needsReason: true },
    { to: "CANCELLED", needsReason: true },
  ],
  IN_PROGRESS: [
    { to: "ON_HOLD", needsReason: true },
    { to: "PENDING_CUSTOMER", needsReason: true },
    { to: "PENDING_PARTS", needsReason: true },
    { to: "CANCELLED", needsReason: true },
  ],
  ON_HOLD: [
    { to: "IN_PROGRESS", needsReason: false },
    { to: "PENDING_CUSTOMER", needsReason: true },
    { to: "PENDING_PARTS", needsReason: true },
    { to: "CANCELLED", needsReason: true },
  ],
  PENDING_CUSTOMER: [
    { to: "IN_PROGRESS", needsReason: false },
    { to: "ON_HOLD", needsReason: true },
    { to: "CANCELLED", needsReason: true },
  ],
  PENDING_PARTS: [
    { to: "IN_PROGRESS", needsReason: false },
    { to: "ON_HOLD", needsReason: true },
    { to: "CANCELLED", needsReason: true },
  ],
  COMPLETED: [
    { to: "PENDING_VERIFICATION", needsReason: false },
    { to: "CANCELLED", needsReason: true },
  ],
  PENDING_VERIFICATION: [{ to: "CANCELLED", needsReason: true }],
  VERIFIED: [{ to: "CLOSED", needsReason: false }],
  CLOSED: [],
  CANCELLED: [],
};

const EVENT_TYPES = [
  "TECHNICIAN_ARRIVED",
  "WORK_STARTED",
  "WORK_PAUSED",
  "WORK_RESUMED",
  "CUSTOMER_NOT_AVAILABLE",
  "ADDITIONAL_WORK_REQUIRED",
  "CORRECTION",
];

export default function WorkOrderDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { hasPermission } = useAuth();
  const { data, error, setError, reload } = useDetail<WorkOrderDetail>(`/api/work-orders/${id}`);
  const activity = useDetail<{ items: { id: string; action: string; createdAt: string; user: { fullName: string } | null; before: unknown; after: unknown }[] }>(
    `/api/work-orders/${id}/activity`
  );
  const technicians = useCatalog<{ id: string; code: string; fullName: string; status: string }>("/api/technicians?limit=100");
  const checklistItems = useCatalog<{ id: string; label: string; isActive: boolean; category: { id: string; code: string; nameEn: string } }>("/api/completion-checklists");

  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [reasonTarget, setReasonTarget] = useState<{ to: string } | null>(null);
  const [showAssign, setShowAssign] = useState(false);
  const [showSchedule, setShowSchedule] = useState(false);
  const [showEvent, setShowEvent] = useState<string | null>(null);
  const [showCompletion, setShowCompletion] = useState(false);
  const [showVerify, setShowVerify] = useState(false);
  const [showReject, setShowReject] = useState(false);
  // PART 08 - costing tab
  const [tab, setTab] = useState<"overview" | "costing">("overview");

  const canUpdate = hasPermission("work_orders.update");
  const canApprove = hasPermission("work_orders.approve");
  const canAssign = hasPermission("assignments.create");
  const canSchedule = hasPermission("scheduling.create");
  const canExecute = hasPermission("execution.update");
  const canComplete = hasPermission("execution.complete");
  const canVerify = hasPermission("verification.approve");
  const canRejectCompletion = hasPermission("verification.reject");

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const transition = (to: string, reason?: string, approvalReference?: string) =>
    run(async () => {
      await api(`/api/work-orders/${id}/transition`, {
        method: "POST",
        body: JSON.stringify({ status: to, reason: reason || undefined, approvalReference: approvalReference || undefined }),
      });
      setReasonTarget(null);
      setNotice(`Work order moved to ${humanize(to)}.`);
      reload();
      activity.reload();
    });

  if (!data) return error ? <ErrorBanner error={error} /> : <Spinner label="Loading work order…" />;

  const options = (NEXT_STATUS[data.status] ?? []).filter((o) =>
    o.to === "APPROVED" ? canApprove : o.to === "CLOSED" ? hasPermission("work_orders.close") : o.to === "CANCELLED" ? hasPermission("work_orders.cancel") : canUpdate
  );
  const customerName = data.customer.companyName ?? `${data.customer.firstName ?? ""} ${data.customer.lastName ?? ""}`.trim();
  const activeSlot = data.scheduleSlots.find((s) => !s.supersededAt);
  const activeAssignment = data.assignments.find((a) => a.status === "PENDING_ACCEPTANCE" || a.status === "ACCEPTED");
  const executionEvents = data.events;
  const categoryChecklistItems = checklistItems.filter((c) => c.category?.id === data.category.id && c.isActive);

  const isTerminal = data.status === "CLOSED" || data.status === "CANCELLED";
  const canRecordEvent =
    canExecute &&
    !isTerminal &&
    ["ACCEPTED_BY_TECHNICIAN", "SCHEDULED", "ASSIGNED", "IN_PROGRESS", "ON_HOLD", "PENDING_CUSTOMER", "PENDING_PARTS", "COMPLETED", "PENDING_VERIFICATION", "VERIFIED"].includes(data.status);

  return (
    <div className="space-y-6">
      <PageHeader title={`Work order ${data.workOrderNumber}`} subtitle={`${customerName} · ${data.property.name}`}>
        <div className="flex flex-wrap items-center gap-2">
          <OpsChip value={data.status} />
          <PriorityChip value={data.priority} />
          <Link className="btn-secondary" to="/operations/work-orders">
            Back
          </Link>
        </div>
      </PageHeader>

      {notice ? <SuccessBanner>{notice}</SuccessBanner> : null}
      {error ? <ErrorBanner error={error} /> : null}
      {data.cancellationReason ? (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          <strong>Cancelled:</strong> {data.cancellationReason}
        </div>
      ) : null}

      {/* PART 08 - detail tabs */}
      <div className="mb-2 flex gap-1 border-b border-slate-200">
        {(["overview", "costing"] as const).map((t) => (
          <button
            key={t}
            className={`-mb-px border-b-2 px-4 py-2 text-sm font-medium transition ${
              tab === t ? "border-blue-700 text-blue-700" : "border-transparent text-slate-500 hover:text-slate-700"
            }`}
            onClick={() => setTab(t)}
          >
            {t === "overview" ? "Overview" : "Costing"}
          </button>
        ))}
      </div>

      {tab === "costing" ? (
        <WorkOrderCostingTab workOrderId={data.id} technicians={technicians} canUpdate={hasPermission("work_orders.update")} />
      ) : (
      <div className="grid gap-6 lg:grid-cols-3">
        {/* left column: information + execution + completion */}
        <div className="space-y-6 lg:col-span-2">
          <SectionCard title="Work order information">
            <div className="grid gap-4 sm:grid-cols-3">
              <Detail label="Customer">
                <Link className="text-blue-700 hover:underline" to={`/customers/${data.customer.id}`}>
                  {customerName}
                </Link>
              </Detail>
              <Detail label="Property">
                <Link className="text-blue-700 hover:underline" to={`/properties/${data.property.id}`}>
                  {data.property.name}
                </Link>
                {data.unit ? ` · ${data.unit}` : ""}
              </Detail>
              <Detail label="Category / service">
                {data.category.nameEn}
                {data.service ? ` · ${data.service.nameEn}` : ""}
              </Detail>
              <Detail label="Type">{humanize(data.workOrderType)}</Detail>
              <Detail label="Coordinator">{data.coordinator?.fullName ?? "—"}</Detail>
              <Detail label="Approval reference">{data.approvalReference ?? "—"}</Detail>
              <Detail label="Approved by">{data.approver?.fullName ?? "—"}</Detail>
              <Detail label="Planned start">{fmtDateTime(data.plannedStartDate)}</Detail>
              <Detail label="Planned completion">{fmtDateTime(data.plannedCompletionDate)}</Detail>
              <Detail label="Actual start">{fmtDateTime(data.actualStartDate)}</Detail>
              <Detail label="Actual completion">{fmtDateTime(data.actualCompletionDate)}</Detail>
              <Detail label="Required skills">
                {data.skills.length > 0 ? data.skills.map((s) => s.skill.nameEn).join(", ") : "—"}
              </Detail>
            </div>
            {data.serviceRequest ? (
              <p className="mt-4 text-sm text-slate-500">
                Converted from request{" "}
                <Link className="text-blue-700 hover:underline" to={`/operations/requests/${data.serviceRequest.id}`}>
                  {data.serviceRequest.requestNumber}
                </Link>
                {data.conversionReason ? ` — ${data.conversionReason}` : ""}
              </p>
            ) : null}
            <div className="mt-4 space-y-3">
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Job description</div>
                <p className="whitespace-pre-wrap text-sm text-slate-700">{data.jobDescription}</p>
              </div>
              {data.jobScope ? (
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Job scope</div>
                  <p className="whitespace-pre-wrap text-sm text-slate-700">{data.jobScope}</p>
                </div>
              ) : null}
              {data.safetyInstructions ? (
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Safety instructions</div>
                  <p className="whitespace-pre-wrap text-sm text-slate-700">{data.safetyInstructions}</p>
                </div>
              ) : null}
              {data.customerAccessInstructions || data.property.accessInstructions ? (
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Customer access</div>
                  <p className="whitespace-pre-wrap text-sm text-slate-700">{data.customerAccessInstructions ?? data.property.accessInstructions}</p>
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

          {/* ---------------- Execution workspace (Module F) ---------------- */}
          <SectionCard
            title="Execution tracking"
            subtitle={data.execution ? `${data.execution.completionPercentage}% reported complete` : "Not started"}
            actions={
              canRecordEvent ? (
                <select
                  className="input max-w-[13rem]"
                  value=""
                  disabled={busy}
                  onChange={(e) => {
                    if (e.target.value) setShowEvent(e.target.value);
                  }}
                >
                  <option value="">+ Record event…</option>
                  {EVENT_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {humanize(t)}
                    </option>
                  ))}
                </select>
              ) : null
            }
          >
            {data.execution ? (
              <div className="grid gap-4 sm:grid-cols-3">
                <Detail label="Arrival">{fmtDateTime(data.execution.actualArrivalAt)}</Detail>
                <Detail label="Work started">{fmtDateTime(data.execution.actualStartAt)}</Detail>
                <Detail label="Work ended">{fmtDateTime(data.execution.actualEndAt)}</Detail>
                <Detail label="Completion">{data.execution.completionPercentage}%</Detail>
                <Detail label="On-hold reason">{data.execution.onHoldReason ?? "—"}</Detail>
                <Detail label="Delay reason">{data.execution.delayReason ?? "—"}</Detail>
                {data.execution.workPerformed ? (
                  <div className="sm:col-span-3">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Work performed</div>
                    <p className="whitespace-pre-wrap text-sm text-slate-700">{data.execution.workPerformed}</p>
                  </div>
                ) : null}
                {data.execution.findings ? (
                  <div className="sm:col-span-3">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Findings</div>
                    <p className="whitespace-pre-wrap text-sm text-slate-700">{data.execution.findings}</p>
                  </div>
                ) : null}
              </div>
            ) : (
              <p className="text-sm text-slate-400">No execution record yet — record an event to start tracking.</p>
            )}

            <div className="mt-4">
              <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">Execution photos (before / during / after)</div>
              <AttachmentPanel entityType="EXECUTION" entityId={data.id} canWrite={canExecute} onChanged={reload} />
            </div>

            <div className="mt-4">
              <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">Event timeline (immutable)</div>
              <Timeline
                items={executionEvents.map((ev) => ({
                  id: ev.id,
                  at: ev.occurredAt,
                  title: `${humanize(ev.eventType)}${ev.technician ? ` — ${ev.technician.fullName}` : ""}${ev.user ? ` (by ${ev.user.fullName})` : ""}`,
                  body: [ev.notes, ev.correctionReason ? `Correction reason: ${ev.correctionReason}` : null].filter(Boolean).join("\n"),
                }))}
                emptyLabel="No execution events recorded yet."
              />
            </div>
          </SectionCard>

          {/* ---------------- Completion & verification (Module G) ---------------- */}
          <SectionCard
            title="Completion & verification"
            subtitle={data.completion ? `${humanize(data.completion.status)} · ${fmtDateTime(data.completion.completionTimestamp)}` : "No completion submitted"}
            actions={
              <div className="flex gap-2">
                {canComplete && data.status === "IN_PROGRESS" ? (
                  <button className="btn-secondary !px-3 !py-1.5 text-xs" onClick={() => setShowCompletion(true)} disabled={busy}>
                    Submit completion
                  </button>
                ) : null}
                {canVerify && ["COMPLETED", "PENDING_VERIFICATION"].includes(data.status) ? (
                  <button className="btn-secondary !px-3 !py-1.5 text-xs" onClick={() => setShowVerify(true)} disabled={busy}>
                    Verify
                  </button>
                ) : null}
                {canRejectCompletion && ["COMPLETED", "PENDING_VERIFICATION"].includes(data.status) ? (
                  <button className="btn-danger !px-3 !py-1.5 text-xs" onClick={() => setShowReject(true)} disabled={busy}>
                    Reject completion
                  </button>
                ) : null}
              </div>
            }
          >
            {data.completion ? (
              <div className="space-y-3">
                {data.completion.status === "REJECTED" ? (
                  <div className="rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
                    Completion rejected: {data.completion.rejectionReason}
                  </div>
                ) : null}
                <div className="grid gap-4 sm:grid-cols-2">
                  <Detail label="Work performed">
                    <p className="whitespace-pre-wrap">{data.completion.workPerformed ?? "—"}</p>
                  </Detail>
                  <Detail label="Parts replaced (description)">
                    <p className="whitespace-pre-wrap">{data.completion.partsReplaced ?? "—"}</p>
                  </Detail>
                  <Detail label="Outstanding issues">
                    <p className="whitespace-pre-wrap">{data.completion.outstandingIssues ?? "—"}</p>
                  </Detail>
                  <Detail label="Test results">
                    <p className="whitespace-pre-wrap">{data.completion.testResults ?? "—"}</p>
                  </Detail>
                  <Detail label="Technician comments">
                    <p className="whitespace-pre-wrap">{data.completion.technicianComments ?? "—"}</p>
                  </Detail>
                  <Detail label="Customer comments">
                    <p className="whitespace-pre-wrap">{data.completion.customerComments ?? "—"}</p>
                  </Detail>
                </div>
                {data.completion.checklist ? (
                  <div>
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Checklist</div>
                    <ul className="mt-1 space-y-1">
                      {data.completion.checklist.map((c) => (
                        <li key={c.id} className={`text-sm ${c.checked ? "text-emerald-700" : "text-slate-400"}`}>
                          {c.checked ? "✓" : "○"} {c.label}
                          {c.note ? ` — ${c.note}` : ""}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
            ) : (
              <p className="text-sm text-slate-400">The completion report appears here once the technician/coordinator submits it.</p>
            )}

            {data.verifications.length > 0 ? (
              <div className="mt-4">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Verification decisions</div>
                <ul className="mt-2 space-y-2">
                  {data.verifications.map((v) => (
                    <li key={v.id} className="rounded border border-slate-100 px-3 py-2 text-sm">
                      <div className="flex items-center gap-2">
                        <OpsChip value={v.decision === "VERIFIED" ? "VERIFIED" : "REJECTED"} />
                        <span className="text-xs text-slate-400">{fmtDateTime(v.verifiedAt)}</span>
                      </div>
                      {v.reason ? <p className="mt-1 text-slate-600">Reason: {v.reason}</p> : null}
                      {v.observations ? <p className="text-slate-600">Observations: {v.observations}</p> : null}
                      {v.correctiveActions ? <p className="text-slate-600">Corrective actions: {v.correctiveActions}</p> : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </SectionCard>

          <SectionCard title="Activity history" subtitle="Immutable audit trail">
            <Timeline
              items={(activity.data?.items ?? []).map((a) => ({
                id: a.id,
                at: a.createdAt,
                title: `${humanize(a.action)}${a.user ? ` — ${a.user.fullName}` : ""}`,
                body: describeAudit(a.before, a.after),
              }))}
            />
          </SectionCard>
        </div>

        {/* right column: workflow + assignment + schedule + attachments */}
        <div className="space-y-6">
          <SectionCard title="Workflow actions">
            {options.length === 0 ? (
              <p className="text-sm text-slate-400">No further transitions available.</p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {options.map((o) => (
                  <button
                    key={o.to}
                    className={o.to === "CANCELLED" ? "btn-danger !px-3 !py-1.5 text-xs" : "btn-secondary !px-3 !py-1.5 text-xs"}
                    disabled={busy}
                    onClick={() => (o.needsReason ? setReasonTarget({ to: o.to }) : transition(o.to))}
                  >
                    {humanize(o.to)}
                  </button>
                ))}
              </div>
            )}
          </SectionCard>

          <SectionCard
            title="Technician assignment"
            subtitle={data.primaryTechnician ? data.primaryTechnician.fullName : "Unassigned"}
            actions={
              canAssign && !isTerminal && ["READY_FOR_ASSIGNMENT", "ASSIGNED", "SCHEDULED", "ACCEPTED_BY_TECHNICIAN"].includes(data.status) ? (
                <button className="btn-secondary !px-3 !py-1.5 text-xs" onClick={() => setShowAssign(true)} disabled={busy}>
                  {activeAssignment ? "Reassign" : "Assign"}
                </button>
              ) : null
            }
          >
            {data.assignments.length === 0 ? (
              <p className="text-sm text-slate-400">No assignments recorded.</p>
            ) : (
              <ul className="space-y-2">
                {data.assignments.map((a) => (
                  <li key={a.id} className="rounded border border-slate-100 px-3 py-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-sm font-medium text-slate-700">
                        {a.technician.fullName} <span className="text-xs text-slate-400">({a.technician.code} · {humanize(a.technician.technicianType)})</span>
                      </div>
                      <OpsChip value={a.status} />
                    </div>
                    <div className="text-xs text-slate-400">
                      Assigned {fmtDateTime(a.assignedAt)}
                      {a.acceptedAt ? ` · accepted ${fmtDateTime(a.acceptedAt)}` : ""}
                      {a.isPrimary ? " · primary" : " · helper"}
                    </div>
                    {a.overrideReason ? <div className="mt-1 text-xs text-amber-700">Override: {a.overrideReason}</div> : null}
                    {a.status === "PENDING_ACCEPTANCE" && hasPermission("assignments.update") && !isTerminal ? (
                      <button
                        className="btn-secondary mt-2 !px-2.5 !py-1 text-xs"
                        disabled={busy}
                        onClick={() =>
                          run(async () => {
                            await api(`/api/work-orders/${id}/assignments/${a.id}/accept`, { method: "POST", body: JSON.stringify({}) });
                            setNotice("Assignment acceptance recorded.");
                            reload();
                            activity.reload();
                          })
                        }
                      >
                        Record acceptance
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </SectionCard>

          <SectionCard
            title="Schedule"
            subtitle={activeSlot ? `${fmtDateTime(activeSlot.scheduledStart)} – ${fmtDateTime(activeSlot.scheduledEnd)}` : "Not scheduled"}
            actions={
              canSchedule && !isTerminal && ["ASSIGNED", "SCHEDULED", "ACCEPTED_BY_TECHNICIAN"].includes(data.status) && !activeSlot ? (
                <button className="btn-secondary !px-3 !py-1.5 text-xs" onClick={() => setShowSchedule(true)} disabled={busy}>
                  Schedule
                </button>
              ) : null
            }
          >
            {data.scheduleSlots.length === 0 ? (
              <p className="text-sm text-slate-400">No scheduling history.</p>
            ) : (
              <ul className="space-y-2">
                {data.scheduleSlots.map((s) => (
                  <li key={s.id} className={`rounded border px-3 py-2 text-sm ${s.supersededAt ? "border-slate-100 text-slate-400" : "border-slate-200 text-slate-700"}`}>
                    <div>
                      {fmtDateTime(s.scheduledStart)} → {fmtDateTime(s.scheduledEnd)}
                    </div>
                    <div className="text-xs text-slate-400">
                      {s.technician.fullName}
                      {s.supersededAt ? ` · superseded ${fmtDateTime(s.supersededAt)}` : " · active"}
                    </div>
                    {s.rescheduleReason ? <div className="text-xs text-amber-700">Reschedule reason: {s.rescheduleReason}</div> : null}
                    {s.overrideReason ? <div className="text-xs text-amber-700">Override: {s.overrideReason}</div> : null}
                    {canSchedule && hasPermission("scheduling.update") && !s.supersededAt && !isTerminal ? (
                      <button
                        className="btn-secondary mt-2 !px-2.5 !py-1 text-xs"
                        disabled={busy}
                        onClick={() => {
                          const start = s.scheduledStart.slice(0, 16);
                          const end = s.scheduledEnd.slice(0, 16);
                          const newStart = window.prompt("New start (YYYY-MM-DDTHH:mm)", start);
                          if (!newStart) return;
                          const newEnd = window.prompt("New end (YYYY-MM-DDTHH:mm)", end);
                          if (!newEnd) return;
                          const reason = window.prompt("Reason for rescheduling (required)");
                          if (!reason) return;
                          run(async () => {
                            await api(`/api/scheduling/slots/${s.id}/reschedule`, {
                              method: "POST",
                              body: JSON.stringify({ scheduledStart: newStart, scheduledEnd: newEnd, reason }),
                            });
                            setNotice("Slot rescheduled.");
                            reload();
                            activity.reload();
                          });
                        }}
                      >
                        Reschedule
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </SectionCard>

          <SectionCard title="Commercial" subtitle="Quotation approval status / حالة عرض السعر">
            {data.executedWithoutApproval ? (
              <div className="mb-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
                <strong>Executed without quotation approval.</strong>
                {data.executedWithoutApprovalReason ? ` ${data.executedWithoutApprovalReason}` : ""}
              </div>
            ) : null}
            {data.supplementalRequired ? (
              <div className="mb-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
                <strong>Supplemental quotation required before completion.</strong> Additional work was discovered on site.
              </div>
            ) : null}
            {data.quotation ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-medium text-slate-800">{data.quotation.quotationNumber}</span>
                    <span className="text-xs text-slate-400">rev {data.quotation.revision}</span>
                    <CommercialChip value={data.quotation.status} />
                  </div>
                  {hasPermission("quotations.view") ? (
                    <Link className="btn-secondary !px-2.5 !py-1 text-xs" to={`/commercial/quotations/${data.quotation.id}`}>
                      Open quotation
                    </Link>
                  ) : null}
                </div>
                <div className="grid gap-3 text-sm sm:grid-cols-2">
                  <Detail label="Grand total">{fmtAmount(data.quotation.grandTotal, data.quotation.currency)}</Detail>
                  <Detail label="Valid until">{fmtDateTime(data.quotation.validUntil)}</Detail>
                  <Detail label="Decision channel">{data.quotation.decisionChannel ? humanize(data.quotation.decisionChannel) : "—"}</Detail>
                  <Detail label="Decision contact">{data.quotation.decisionContactName ?? "—"}</Detail>
                  <Detail label="Customer decision at">{fmtDateTime(data.quotation.customerDecisionAt)}</Detail>
                  <Detail label="Warranty">{data.quotation.warrantyDays !== null ? `${data.quotation.warrantyDays} days` : "—"}</Detail>
                </div>
              </div>
            ) : (
              <p className="text-sm text-slate-400">No linked quotation.</p>
            )}
            {data.addendumQuotations.length > 0 ? (
              <div className="mt-3 border-t border-slate-100 pt-3">
                <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">Supplemental quotations</div>
                <ul className="space-y-2">
                  {data.addendumQuotations.map((q) => (
                    <li key={q.id} className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-sm">
                        {hasPermission("quotations.view") ? (
                          <Link className="font-mono text-xs font-medium text-blue-700 hover:underline" to={`/commercial/quotations/${q.id}`}>
                            {q.quotationNumber}
                          </Link>
                        ) : (
                          <span className="font-mono text-xs font-medium">{q.quotationNumber}</span>
                        )}
                        <span className="ml-1 text-xs text-slate-400">rev {q.revision}</span>
                        <span className="ml-2 text-xs text-slate-500">{fmtAmount(q.grandTotal, q.currency)}</span>
                      </span>
                      <CommercialChip value={q.status} />
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </SectionCard>

          <SectionCard title="Attachments" subtitle="WO documents and photos">
            <AttachmentPanel entityType="WORK_ORDER" entityId={data.id} canWrite={canUpdate} onChanged={reload} />
          </SectionCard>
        </div>
      </div>
      )}

      {/* ---------------- dialogs ---------------- */}
      {reasonTarget ? (
        <ReasonDialog
          title={`Move to ${humanize(reasonTarget.to)}`}
          message="A reason is required and will be stored in the audit trail."
          confirmLabel="Confirm"
          reasonLabel="Reason"
          danger={reasonTarget.to === "CANCELLED"}
          onConfirm={(reason) => transition(reasonTarget.to, reason)}
          onCancel={() => setReasonTarget(null)}
          busy={busy}
        />
      ) : null}

      {showAssign ? (
        <AssignDialog
          workOrderId={data.id}
          technicians={technicians}
          isReassignment={Boolean(activeAssignment)}
          hasOverride={hasPermission("assignments.override")}
          busy={busy}
          error={error}
          onSubmit={(payload) =>
            run(async () => {
              await api(`/api/work-orders/${id}/assignments`, { method: "POST", body: JSON.stringify(payload) });
              setShowAssign(false);
              setNotice("Assignment saved.");
              reload();
              activity.reload();
            })
          }
          onClose={() => setShowAssign(false)}
        />
      ) : null}

      {showSchedule ? (
        <Modal title="Schedule work order" onClose={() => setShowSchedule(false)}>
          <SlotDialog
            technicianId={data.primaryTechnician?.id ?? ""}
            onSubmit={(payload) =>
              run(async () => {
                await api(`/api/scheduling/work-orders/${id}/slots`, { method: "POST", body: JSON.stringify(payload) });
                setShowSchedule(false);
                setNotice("Work order scheduled.");
                reload();
                activity.reload();
              })
            }
            onClose={() => setShowSchedule(false)}
            busy={busy}
            error={error}
          />
        </Modal>
      ) : null}

      {showEvent ? (
        <Modal title={`Record event: ${humanize(showEvent)}`} onClose={() => setShowEvent(null)}>
          <EventDialog
            eventType={showEvent}
            events={data.events}
            onSubmit={(payload) =>
              run(async () => {
                await api(`/api/work-orders/${id}/events`, { method: "POST", body: JSON.stringify(payload) });
                setShowEvent(null);
                setNotice("Event recorded.");
                reload();
                activity.reload();
              })
            }
            onClose={() => setShowEvent(null)}
            busy={busy}
            error={error}
          />
        </Modal>
      ) : null}

      {showCompletion ? (
        <Modal title="Submit completion report" onClose={() => setShowCompletion(false)} wide>
          <CompletionDialog
            checklistItems={categoryChecklistItems}
            onSubmit={(payload) =>
              run(async () => {
                await api(`/api/work-orders/${id}/completion`, { method: "POST", body: JSON.stringify(payload) });
                setShowCompletion(false);
                setNotice("Completion submitted.");
                reload();
                activity.reload();
              })
            }
            onClose={() => setShowCompletion(false)}
            busy={busy}
            error={error}
          />
        </Modal>
      ) : null}

      {showVerify ? (
        <ReasonDialog
          title="Verify completed work"
          message="Approving records a VERIFIED decision and moves the work order to VERIFIED. Add any observations."
          confirmLabel="Verify"
          reasonLabel="Observations (optional)"
          reasonRequired={false}
          onConfirm={(obs) =>
            run(async () => {
              await api(`/api/work-orders/${id}/verify`, { method: "POST", body: JSON.stringify({ observations: obs || undefined }) });
              setShowVerify(false);
              setNotice("Work verified.");
              reload();
              activity.reload();
            })
          }
          onCancel={() => setShowVerify(false)}
          busy={busy}
        />
      ) : null}

      {showReject ? (
        <ReasonDialog
          title="Reject completion"
          message="A mandatory reason is required. The work order returns to IN_PROGRESS and the completion report is marked rejected."
          confirmLabel="Reject completion"
          reasonLabel="Reason"
          danger
          onConfirm={(reason) =>
            run(async () => {
              await api(`/api/work-orders/${id}/reject-completion`, { method: "POST", body: JSON.stringify({ reason }) });
              setShowReject(false);
              setNotice("Completion rejected — work order returned to IN_PROGRESS.");
              reload();
              activity.reload();
            })
          }
          onCancel={() => setShowReject(false)}
          busy={busy}
        />
      ) : null}
    </div>
  );
}

function describeAudit(before: unknown, after: unknown): string {
  const b = before as Record<string, unknown> | null;
  const a = after as Record<string, unknown> | null;
  const parts: string[] = [];
  if (b?.status) parts.push(`from ${humanize(String(b.status))}`);
  if (a?.status) parts.push(`to ${humanize(String(a.status))}`);
  if (a?.reason) parts.push(`reason: ${String(a.reason)}`);
  if (a?.workOrderNumber) parts.push(String(a.workOrderNumber));
  if (a?.technicianId) parts.push(`technician: ${String(a.technicianId).slice(0, 8)}…`);
  return parts.join(" · ");
}

function AssignDialog({
  workOrderId,
  technicians,
  isReassignment,
  hasOverride,
  onSubmit,
  onClose,
  busy,
  error,
}: {
  workOrderId: string;
  technicians: { id: string; code: string; fullName: string; status: string }[];
  isReassignment: boolean;
  hasOverride: boolean;
  onSubmit: (payload: Record<string, unknown>) => void;
  onClose: () => void;
  busy: boolean;
  error: string | null;
}) {
  const [technicianId, setTechnicianId] = useState("");
  const [expectedDuration, setExpectedDuration] = useState("");
  const [notes, setNotes] = useState("");
  const [reassignmentReason, setReassignmentReason] = useState("");
  const [overrideReason, setOverrideReason] = useState("");
  void workOrderId;

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit({
          technicianId,
          isPrimary: true,
          expectedDurationMinutes: expectedDuration ? Number(expectedDuration) : undefined,
          notes: notes || undefined,
          reassignmentReason: isReassignment ? reassignmentReason || undefined : undefined,
          overrideReason: overrideReason || undefined,
        });
      }}
      className="space-y-4"
    >
      <Field label="Technician" hint="Validation (status, skills, availability, leave, overlaps) runs server-side.">
        <select className="input" required value={technicianId} onChange={(e) => setTechnicianId(e.target.value)}>
          <option value="">— select technician —</option>
          {technicians.map((t) => (
            <option key={t.id} value={t.id}>
              {t.fullName} ({t.code})
            </option>
          ))}
        </select>
      </Field>
      <Field label="Expected duration (minutes)">
        <input className="input" type="number" min={0} value={expectedDuration} onChange={(e) => setExpectedDuration(e.target.value)} />
      </Field>
      <Field label="Assignment notes">
        <textarea className="input" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
      {isReassignment ? (
        <Field label="Reassignment reason (required)">
          <textarea className="input" rows={2} required value={reassignmentReason} onChange={(e) => setReassignmentReason(e.target.value)} />
        </Field>
      ) : null}
      {hasOverride ? (
        <Field label="Override reason (only if you intend to bypass validation conflicts)">
          <textarea className="input" rows={2} value={overrideReason} onChange={(e) => setOverrideReason(e.target.value)} />
        </Field>
      ) : null}
      <ErrorBanner error={error} />
      <div className="flex justify-end gap-2">
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? "Saving…" : isReassignment ? "Reassign" : "Assign"}
        </button>
      </div>
    </form>
  );
}

function SlotDialog({
  technicianId,
  onSubmit,
  onClose,
  busy,
  error,
}: {
  technicianId: string;
  onSubmit: (payload: Record<string, unknown>) => void;
  onClose: () => void;
  busy: boolean;
  error: string | null;
}) {
  const [scheduledStart, setStart] = useState("");
  const [scheduledEnd, setEnd] = useState("");
  const [notes, setNotes] = useState("");
  void technicianId;

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit({ scheduledStart, scheduledEnd, notes: notes || undefined });
      }}
      className="space-y-4"
    >
      <Field label="Start (date & time)">
        <input className="input" type="datetime-local" required value={scheduledStart} onChange={(e) => setStart(e.target.value)} />
      </Field>
      <Field label="End (date & time)">
        <input className="input" type="datetime-local" required value={scheduledEnd} onChange={(e) => setEnd(e.target.value)} />
      </Field>
      <Field label="Notes">
        <textarea className="input" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
      <ErrorBanner error={error} />
      <div className="flex justify-end gap-2">
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? "Scheduling…" : "Schedule"}
        </button>
      </div>
    </form>
  );
}

function EventDialog({
  eventType,
  events,
  onSubmit,
  onClose,
  busy,
  error,
}: {
  eventType: string;
  events: { id: string; eventType: string; occurredAt: string }[];
  onSubmit: (payload: Record<string, unknown>) => void;
  onClose: () => void;
  busy: boolean;
  error: string | null;
}) {
  const [notes, setNotes] = useState("");
  const [onHoldReason, setOnHoldReason] = useState("");
  const [correctsEventId, setCorrectsEventId] = useState("");
  const [correctionReason, setCorrectionReason] = useState("");

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit({
          eventType,
          notes: notes || undefined,
          onHoldReason: eventType === "WORK_PAUSED" ? onHoldReason : undefined,
          correctsEventId: eventType === "CORRECTION" ? correctsEventId : undefined,
          correctionReason: eventType === "CORRECTION" ? correctionReason : undefined,
        });
      }}
      className="space-y-4"
    >
      <Field label="Notes">
        <textarea className="input" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
      {eventType === "WORK_PAUSED" ? (
        <Field label="On-hold reason (required)">
          <textarea className="input" rows={2} required value={onHoldReason} onChange={(e) => setOnHoldReason(e.target.value)} />
        </Field>
      ) : null}
      {eventType === "CORRECTION" ? (
        <>
          <Field label="Corrected event">
            <select className="input" required value={correctsEventId} onChange={(e) => setCorrectsEventId(e.target.value)}>
              <option value="">— select event —</option>
              {events.map((ev) => (
                <option key={ev.id} value={ev.id}>
                  {humanize(ev.eventType)} · {fmtDateTime(ev.occurredAt)}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Correction reason (required)">
            <textarea className="input" rows={2} required value={correctionReason} onChange={(e) => setCorrectionReason(e.target.value)} />
          </Field>
        </>
      ) : null}
      <ErrorBanner error={error} />
      <div className="flex justify-end gap-2">
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? "Saving…" : "Record event"}
        </button>
      </div>
    </form>
  );
}

function CompletionDialog({
  checklistItems,
  onSubmit,
  onClose,
  busy,
  error,
}: {
  checklistItems: { id: string; label: string }[];
  onSubmit: (payload: Record<string, unknown>) => void;
  onClose: () => void;
  busy: boolean;
  error: string | null;
}) {
  const [form, setForm] = useState({
    workPerformed: "",
    partsReplaced: "",
    outstandingIssues: "",
    recommendations: "",
    testResults: "",
    technicianComments: "",
    customerComments: "",
  });
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit({
          ...form,
          checklist: checklistItems.map((i) => ({ id: i.id, checked: Boolean(checked[i.id]), note: "" })),
        });
      }}
      className="space-y-4"
    >
      <div>
        <div className="label">Completion checklist (all active items must be checked)</div>
        <ul className="mt-1 space-y-1">
          {checklistItems.map((i) => (
            <li key={i.id}>
              <label className="flex items-center gap-2 text-sm text-slate-600">
                <input type="checkbox" checked={Boolean(checked[i.id])} onChange={(e) => setChecked((c) => ({ ...c, [i.id]: e.target.checked }))} />
                {i.label}
              </label>
            </li>
          ))}
        </ul>
      </div>
      <Field label="Work performed">
        <textarea className="input" rows={2} value={form.workPerformed} onChange={set("workPerformed")} />
      </Field>
      <Field label="Parts replaced (description only)">
        <textarea className="input" rows={2} value={form.partsReplaced} onChange={set("partsReplaced")} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Outstanding issues">
          <textarea className="input" rows={2} value={form.outstandingIssues} onChange={set("outstandingIssues")} />
        </Field>
        <Field label="Test results">
          <textarea className="input" rows={2} value={form.testResults} onChange={set("testResults")} />
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Recommendations">
          <textarea className="input" rows={2} value={form.recommendations} onChange={set("recommendations")} />
        </Field>
        <Field label="Technician comments">
          <textarea className="input" rows={2} value={form.technicianComments} onChange={set("technicianComments")} />
        </Field>
      </div>
      <Field label="Customer comments">
        <textarea className="input" rows={2} value={form.customerComments} onChange={set("customerComments")} />
      </Field>
      <ErrorBanner error={error} />
      <div className="flex justify-end gap-2">
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? "Submitting…" : "Submit completion"}
        </button>
      </div>
    </form>
  );
}

// ============================================================
// PART 08 - Costing tab: labour entries + parts / labour / total /
// revenue / margin summary. Read-only totals come from
// GET /api/work-orders/:id/cost; writes go through the labour CRUD
// endpoints (permission work_orders.update).
// ============================================================
interface LabourEntryRow {
  id: string;
  technicianId: string;
  workDate: string;
  hours: string;
  hourlyRate: string;
  amount: string;
  notes: string | null;
  technician: { id: string; code: string; fullName: string } | null;
}

interface CostSummary {
  workOrder: { id: string; workOrderNumber: string; status: string };
  partsCost: string;
  labourCost: string;
  totalCost: string;
  revenue: string | null;
  margin: string | null;
  partsIssues: { id: string; issueNumber: string; issueDate: string; costTotal: string }[];
  invoices: { invoiceId: string; invoiceNumber: string; lineTotal: string }[];
}

const isoToday = () => new Date().toISOString().slice(0, 10);

function WorkOrderCostingTab({
  workOrderId,
  technicians,
  canUpdate,
}: {
  workOrderId: string;
  technicians: { id: string; code: string; fullName: string; status: string }[];
  canUpdate: boolean;
}) {
  const labour = useDetail<{ items: LabourEntryRow[]; total: number }>(`/api/work-orders/${workOrderId}/labour`);
  const cost = useDetail<CostSummary>(`/api/work-orders/${workOrderId}/cost`);
  const { busy, error, run } = useAction();
  const [form, setForm] = useState({ technicianId: "", date: isoToday(), hours: "", hourlyRate: "", notes: "" });
  const [edit, setEdit] = useState<LabourEntryRow | null>(null);

  const reloadAll = () => {
    labour.reload();
    cost.reload();
  };

  const create = () =>
    run(async () => {
      await api(`/api/work-orders/${workOrderId}/labour`, {
        method: "POST",
        body: JSON.stringify({
          technicianId: form.technicianId,
          date: form.date,
          hours: form.hours,
          ...(form.hourlyRate ? { hourlyRate: form.hourlyRate } : {}),
          ...(form.notes ? { notes: form.notes } : {}),
        }),
      });
      setForm({ technicianId: form.technicianId, date: form.date, hours: "", hourlyRate: form.hourlyRate, notes: "" });
      reloadAll();
    });

  const saveEdit = () =>
    run(async () => {
      if (!edit) return;
      await api(`/api/work-orders/${workOrderId}/labour/${edit.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          technicianId: edit.technicianId,
          date: edit.workDate.slice(0, 10),
          hours: edit.hours,
          hourlyRate: edit.hourlyRate,
          ...(edit.notes !== null ? { notes: edit.notes } : {}),
        }),
      });
      setEdit(null);
      reloadAll();
    });

  const remove = (id: string) =>
    run(async () => {
      await api(`/api/work-orders/${workOrderId}/labour/${id}`, { method: "DELETE" });
      reloadAll();
    });

  const c = cost.data;
  const entries = labour.data?.items ?? [];

  return (
    <div className="space-y-6">
      <ErrorBanner error={labour.error ?? cost.error ?? error} />

      {/* totals */}
      {c ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
          {[
            { label: "Parts cost", value: c.partsCost, hint: `${c.partsIssues.length} posted stock issue(s)` },
            { label: "Labour cost", value: c.labourCost, hint: `${entries.length} labour entr${entries.length === 1 ? "y" : "ies"}` },
            { label: "Total cost", value: c.totalCost, hint: "parts + labour" },
            { label: "Revenue", value: c.revenue ?? "-", hint: c.revenue ? "issued invoice lines (net)" : "no issued invoice linked" },
            { label: "Margin", value: c.margin ?? "-", hint: c.revenue === null ? "needs revenue" : c.margin && Number(c.margin) < 0 ? "loss" : "revenue - total cost" },
          ].map((card) => (
            <div key={card.label} className="card p-4">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">{card.label}</div>
              <div className={`mt-1 text-lg font-semibold ${card.label === "Margin" && c.margin !== null && Number(c.margin) < 0 ? "text-red-700" : "text-slate-800"}`}>
                {money(card.value)} EGP
              </div>
              <div className="mt-1 text-xs text-slate-400">{card.hint}</div>
            </div>
          ))}
        </div>
      ) : !cost.error ? (
        <Spinner label="Loading costing…" />
      ) : null}

      {/* parts breakdown */}
      {c && c.partsIssues.length > 0 ? (
        <SectionCard title="Posted stock issues (parts)" subtitle="Cost of the non-reversed issues linked to this work order">
          <table className="min-w-full text-sm">
            <thead>
              <tr>
                <th className="table-th">Issue</th>
                <th className="table-th">Date</th>
                <th className="table-th text-right">Cost</th>
              </tr>
            </thead>
            <tbody>
              {c.partsIssues.map((i) => (
                <tr key={i.id}>
                  <td className="table-td font-mono text-xs">{i.issueNumber}</td>
                  <td className="table-td">{fmtDate(i.issueDate)}</td>
                  <td className="table-td text-right">{money(i.costTotal)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </SectionCard>
      ) : null}

      {/* labour entries */}
      <SectionCard
        title="Labour entries"
        subtitle="Hours x hourly rate, rounded to 2 decimals. No accounting posting - costing input only."
      >
        {entries.length === 0 ? (
          <p className="text-sm text-slate-400">No labour recorded yet.</p>
        ) : (
          <table className="min-w-full text-sm">
            <thead>
              <tr>
                <th className="table-th">Date</th>
                <th className="table-th">Technician</th>
                <th className="table-th text-right">Hours</th>
                <th className="table-th text-right">Rate</th>
                <th className="table-th text-right">Amount</th>
                <th className="table-th">Notes</th>
                {canUpdate ? <th className="table-th"></th> : null}
              </tr>
            </thead>
            <tbody>
              {entries.map((l) => (
                <tr key={l.id}>
                  <td className="table-td">{fmtDate(l.workDate)}</td>
                  <td className="table-td">{l.technician ? `${l.technician.fullName} (${l.technician.code})` : l.technicianId}</td>
                  <td className="table-td text-right">{l.hours}</td>
                  <td className="table-td text-right">{l.hourlyRate}</td>
                  <td className="table-td text-right font-medium">{money(l.amount)}</td>
                  <td className="table-td max-w-48 truncate text-xs text-slate-500">{l.notes ?? "-"}</td>
                  {canUpdate ? (
                    <td className="table-td">
                      <div className="flex gap-1">
                        <button className="btn-secondary !px-2 !py-1 text-xs" disabled={busy} onClick={() => setEdit(l)}>
                          Edit
                        </button>
                        <button className="btn-danger !px-2 !py-1 text-xs" disabled={busy} onClick={() => remove(l.id)}>
                          Delete
                        </button>
                      </div>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {canUpdate ? (
          <form
            className="mt-4 grid gap-2 rounded border border-slate-100 p-3 sm:grid-cols-6"
            onSubmit={(e) => {
              e.preventDefault();
              create();
            }}
          >
            <div className="sm:col-span-2">
              <label className="label">Technician</label>
              <select className="input" value={form.technicianId} onChange={(e) => setForm({ ...form, technicianId: e.target.value })}>
                <option value="">Select technician...</option>
                {technicians
                  .filter((t) => t.status === "ACTIVE")
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.fullName} ({t.code})
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <label className="label">Date</label>
              <input className="input" type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
            </div>
            <div>
              <label className="label">Hours</label>
              <input className="input" inputMode="decimal" placeholder="e.g. 2.5" value={form.hours} onChange={(e) => setForm({ ...form, hours: e.target.value })} />
            </div>
            <div>
              <label className="label">Hourly rate</label>
              <input className="input" inputMode="decimal" placeholder="default from settings" value={form.hourlyRate} onChange={(e) => setForm({ ...form, hourlyRate: e.target.value })} />
            </div>
            <div className="flex items-end">
              <button type="submit" className="btn-primary !py-2 text-xs" disabled={busy || !form.technicianId || Number(form.hours) <= 0}>
                {busy ? "Saving..." : "+ Add labour"}
              </button>
            </div>
            <div className="sm:col-span-6">
              <label className="label">Notes (optional)</label>
              <input className="input" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
            </div>
          </form>
        ) : null}
      </SectionCard>

      {/* edit dialog */}
      {edit ? (
        <Modal title="Edit labour entry" onClose={() => setEdit(null)}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Date">
              <input className="input" type="date" value={edit.workDate.slice(0, 10)} onChange={(e) => setEdit({ ...edit, workDate: e.target.value })} />
            </Field>
            <Field label="Technician">
              <select className="input" value={edit.technicianId} onChange={(e) => setEdit({ ...edit, technicianId: e.target.value })}>
                <option value="">Select technician...</option>
                {technicians
                  .filter((t) => t.status === "ACTIVE")
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.fullName} ({t.code})
                    </option>
                  ))}
              </select>
            </Field>
            <Field label="Hours">
              <input className="input" inputMode="decimal" value={edit.hours} onChange={(e) => setEdit({ ...edit, hours: e.target.value })} />
            </Field>
            <Field label="Hourly rate">
              <input className="input" inputMode="decimal" value={edit.hourlyRate} onChange={(e) => setEdit({ ...edit, hourlyRate: e.target.value })} />
            </Field>
          </div>
          <Field label="Notes">
            <input className="input" value={edit.notes ?? ""} onChange={(e) => setEdit({ ...edit, notes: e.target.value })} />
          </Field>
          <ErrorBanner error={error} />
          <div className="mt-4 flex justify-end gap-2">
            <button className="btn-secondary" onClick={() => setEdit(null)} disabled={busy}>
              Cancel
            </button>
            <button className="btn-primary" disabled={busy || Number(edit.hours) <= 0 || !edit.technicianId} onClick={saveEdit}>
              {busy ? "Saving..." : "Save changes"}
            </button>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
