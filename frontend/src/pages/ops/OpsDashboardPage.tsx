// PART 03 §17-12: Operations dashboard (Module I) — real KPIs,
// upcoming schedule, urgent requests, overdue jobs, technician
// workload and recent operational activity.
import { Link } from "react-router";
import { ErrorBanner, Spinner } from "../../components/ui";
import { PageHeader, fmtDateTime, humanize } from "../../components/master";
import { OpsChip, PriorityChip, SectionCard, useDetail } from "../../components/ops";

interface OpsDashboard {
  timezone: string;
  kpis: Record<string, number>;
  upcomingSchedule: {
    id: string;
    scheduledStart: string;
    scheduledEnd: string;
    technician: { id: string; fullName: string };
    workOrder: { id: string; workOrderNumber: string; status: string; priority: string; customer: { firstName: string | null; lastName: string | null; companyName: string | null }; property: { id: string; name: string } };
  }[];
  urgentRequests: {
    id: string;
    requestNumber: string;
    priority: string;
    status: string;
    reportedProblem: string | null;
    customer: { firstName: string | null; lastName: string | null; companyName: string | null };
    property: { id: string; name: string };
  }[];
  overdueJobs: {
    id: string;
    workOrderNumber: string;
    status: string;
    priority: string;
    plannedCompletionDate: string | null;
    customer: { firstName: string | null; lastName: string | null; companyName: string | null };
    primaryTechnician: { id: string; fullName: string } | null;
  }[];
  technicianWorkload: { id: string; code: string; fullName: string; activeAssignments: number; workOrders: { id: string; workOrderNumber: string; status: string; priority: string }[] }[];
  recentActivities: { id: string; action: string; module: string; createdAt: string; user: { id: string; fullName: string } | null }[];
}

const KPI_DEFS: { key: string; label: string; tone: string }[] = [
  { key: "newRequests", label: "New requests", tone: "text-blue-700" },
  { key: "requestsUnderReview", label: "Under review", tone: "text-blue-700" },
  { key: "pendingInspections", label: "Pending inspections", tone: "text-amber-600" },
  { key: "openWorkOrders", label: "Open work orders", tone: "text-slate-800" },
  { key: "unassignedWorkOrders", label: "Unassigned WOs", tone: "text-indigo-700" },
  { key: "scheduledToday", label: "Scheduled today", tone: "text-blue-700" },
  { key: "jobsInProgress", label: "In progress", tone: "text-blue-700" },
  { key: "jobsOnHold", label: "On hold", tone: "text-amber-600" },
  { key: "pendingCustomer", label: "Pending customer", tone: "text-amber-600" },
  { key: "pendingParts", label: "Pending parts", tone: "text-amber-600" },
  { key: "overdueWorkOrders", label: "Overdue", tone: "text-red-700" },
  { key: "completedToday", label: "Completed today", tone: "text-emerald-700" },
  { key: "pendingVerification", label: "Pending verification", tone: "text-purple-700" },
  { key: "verifiedJobs", label: "Verified jobs", tone: "text-emerald-700" },
];

export default function OpsDashboardPage() {
  const { data, error } = useDetail<OpsDashboard>("/api/dashboard/operations");

  if (!data) return error ? <ErrorBanner error={error} /> : <Spinner label="Loading operations…" />;

  return (
    <div className="space-y-6">
      <PageHeader title="Operations dashboard" subtitle={`All KPIs are live database data · timezone ${data.timezone}`} />

      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-7">
        {KPI_DEFS.map((kpi) => (
          <div key={kpi.key} className="card px-4 py-3">
            <div className={`text-2xl font-semibold ${kpi.tone}`}>{data.kpis[kpi.key] ?? 0}</div>
            <div className="text-xs text-slate-400">{kpi.label}</div>
          </div>
        ))}
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <SectionCard title="Upcoming schedule" subtitle="Next slots across all technicians">
          {data.upcomingSchedule.length === 0 ? (
            <p className="text-sm text-slate-400">Nothing scheduled.</p>
          ) : (
            <ul className="space-y-2">
              {data.upcomingSchedule.map((s) => (
                <li key={s.id} className="rounded border border-slate-100 px-3 py-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Link className="text-sm font-medium text-blue-700 hover:underline" to={`/operations/work-orders/${s.workOrder.id}`}>
                      {s.workOrder.workOrderNumber}
                    </Link>
                    <PriorityChip value={s.workOrder.priority} />
                  </div>
                  <div className="text-xs text-slate-400">
                    {fmtDateTime(s.scheduledStart)} · {s.technician.fullName} · {s.workOrder.property.name}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>

        <SectionCard title="Urgent requests" subtitle="URGENT and EMERGENCY, still active">
          {data.urgentRequests.length === 0 ? (
            <p className="text-sm text-slate-400">No urgent requests.</p>
          ) : (
            <ul className="space-y-2">
              {data.urgentRequests.map((r) => (
                <li key={r.id} className="rounded border border-red-100 bg-red-50/50 px-3 py-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Link className="text-sm font-medium text-blue-700 hover:underline" to={`/operations/requests/${r.id}`}>
                      {r.requestNumber}
                    </Link>
                    <div className="flex items-center gap-2">
                      <PriorityChip value={r.priority} />
                      <OpsChip value={r.status} />
                    </div>
                  </div>
                  <div className="text-xs text-slate-400">{r.reportedProblem?.slice(0, 80) ?? ""}</div>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>

        <SectionCard title="Overdue jobs" subtitle="Past planned completion, still open">
          {data.overdueJobs.length === 0 ? (
            <p className="text-sm text-slate-400">No overdue jobs.</p>
          ) : (
            <ul className="space-y-2">
              {data.overdueJobs.map((wo) => (
                <li key={wo.id} className="rounded border border-red-100 bg-red-50/50 px-3 py-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Link className="text-sm font-medium text-blue-700 hover:underline" to={`/operations/work-orders/${wo.id}`}>
                      {wo.workOrderNumber}
                    </Link>
                    <OpsChip value={wo.status} />
                  </div>
                  <div className="text-xs text-slate-400">
                    planned end {fmtDateTime(wo.plannedCompletionDate)} · {wo.primaryTechnician?.fullName ?? "unassigned"}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <SectionCard title="Technician workload" subtitle="Active assignments per technician">
          {data.technicianWorkload.length === 0 ? (
            <p className="text-sm text-slate-400">No active technicians.</p>
          ) : (
            <ul className="space-y-2">
              {data.technicianWorkload.map((t) => (
                <li key={t.id} className="flex items-center justify-between gap-3 rounded border border-slate-100 px-3 py-2">
                  <div className="text-sm font-medium text-slate-700">
                    {t.fullName} <span className="text-xs text-slate-400">({t.code})</span>
                  </div>
                  <div className="flex items-center gap-2">
                    {t.workOrders.slice(0, 4).map((wo) => (
                      <Link key={wo.id} className="text-xs text-blue-700 hover:underline" to={`/operations/work-orders/${wo.id}`}>
                        {wo.workOrderNumber}
                      </Link>
                    ))}
                    <span className={`badge ${t.activeAssignments > 2 ? "bg-amber-100 text-amber-700" : "bg-emerald-100 text-emerald-700"}`}>
                      {t.activeAssignments} active
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>

        <SectionCard title="Recent operational activity" subtitle="From the immutable audit trail">
          <ul className="space-y-2">
            {data.recentActivities.map((a) => (
              <li key={a.id} className="flex items-start justify-between gap-3 border-b border-slate-50 pb-2">
                <div>
                  <div className="text-sm font-medium text-slate-700">{humanize(a.action)}</div>
                  <div className="text-xs text-slate-400">
                    {a.user?.fullName ?? "system"} · {humanize(a.module)}
                  </div>
                </div>
                <span className="whitespace-nowrap text-xs text-slate-400">{fmtDateTime(a.createdAt)}</span>
              </li>
            ))}
          </ul>
        </SectionCard>
      </div>
    </div>
  );
}
