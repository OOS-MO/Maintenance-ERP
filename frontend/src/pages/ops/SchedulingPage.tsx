// PART 03 §17-9: Scheduling calendar (Module E) — daily/weekly view,
// technician filter, unassigned + overdue queues.
import { useState } from "react";
import { Link } from "react-router";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ErrorBanner, Spinner } from "../../components/ui";
import { PageHeader, fmtDate, fmtDateTime, humanize, useCatalog } from "../../components/master";
import { OpsChip, PriorityChip, SectionCard, useDetail } from "../../components/ops";

interface SlotRow {
  id: string;
  scheduledStart: string;
  scheduledEnd: string;
  notes: string | null;
  overrideReason: string | null;
  technician: { id: string; code: string; fullName: string; status: string };
  workOrder: {
    id: string;
    workOrderNumber: string;
    status: string;
    priority: string;
    jobDescription: string;
    plannedStartDate: string | null;
    plannedCompletionDate: string | null;
    actualStartDate: string | null;
    actualCompletionDate: string | null;
    customer: { firstName: string | null; lastName: string | null; companyName: string | null };
    property: { id: string; code: string; name: string };
  };
}

interface QueueRow {
  id: string;
  workOrderNumber: string;
  status: string;
  priority: string;
  jobDescription: string;
  plannedStartDate: string | null;
  plannedCompletionDate: string | null;
  customer: { firstName: string | null; lastName: string | null; companyName: string | null } | null;
  property: { id: string; name: string } | null;
  primaryTechnician: { id: string; fullName: string } | null;
}

function dayKey(iso: string): string {
  return iso.slice(0, 10);
}

export default function SchedulingPage() {
  const { hasPermission } = useAuth();
  const [view, setView] = useState<"day" | "week">("week");
  const [anchor, setAnchor] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [technicianId, setTechnicianId] = useState("");
  const technicians = useCatalog<{ id: string; code: string; fullName: string }>("/api/technicians?limit=100");

  const range = (() => {
    const base = new Date(`${anchor}T00:00:00.000Z`);
    const from = new Date(base);
    const days = view === "day" ? 1 : 7;
    // align weeks to Monday
    if (view === "week") {
      const dow = (base.getUTCDay() + 6) % 7;
      from.setUTCDate(base.getUTCDate() - dow);
    }
    const to = new Date(from.getTime() + days * 86_400_000);
    return { from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10) };
  })();

  const calendar = useDetail<{ slots: SlotRow[] }>(`/api/scheduling/calendar?from=${range.from}&to=${range.to}${technicianId ? `&technicianId=${technicianId}` : ""}`);
  const unassigned = useDetail<{ items: QueueRow[] }>("/api/scheduling/unassigned");
  const overdue = useDetail<{ items: QueueRow[] }>("/api/scheduling/overdue");

  const canView = hasPermission("scheduling.view");
  if (!canView) {
    return <ErrorBanner error="You do not have permission to view this page (scheduling.view)." />;
  }

  const grouped = new Map<string, SlotRow[]>();
  for (const slot of calendar.data?.slots ?? []) {
    const key = dayKey(slot.scheduledStart);
    const list = grouped.get(key) ?? [];
    list.push(slot);
    grouped.set(key, list);
  }
  const days = Array.from({ length: view === "day" ? 1 : 7 }, (_, i) => {
    const d = new Date(`${range.from}T00:00:00.000Z`);
    d.setUTCDate(d.getUTCDate() + i);
    return d.toISOString().slice(0, 10);
  });

  const shift = (delta: number) => {
    const d = new Date(`${anchor}T00:00:00.000Z`);
    d.setUTCDate(d.getUTCDate() + delta * (view === "day" ? 1 : 7));
    setAnchor(d.toISOString().slice(0, 10));
  };

  return (
    <div className="space-y-6">
      <PageHeader title="Scheduling & dispatch" subtitle="Technician calendars, unassigned queue and overdue jobs." />

      <div className="card overflow-hidden">
        <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 px-4 py-3">
          <div className="flex gap-1">
            <button className={view === "day" ? "btn-primary !px-3 !py-1.5 text-xs" : "btn-secondary !px-3 !py-1.5 text-xs"} onClick={() => setView("day")}>
              Day
            </button>
            <button className={view === "week" ? "btn-primary !px-3 !py-1.5 text-xs" : "btn-secondary !px-3 !py-1.5 text-xs"} onClick={() => setView("week")}>
              Week
            </button>
          </div>
          <button className="btn-secondary !px-3 !py-1.5 text-xs" onClick={() => shift(-1)}>
            ‹ Previous
          </button>
          <input className="input max-w-[10rem]" type="date" value={anchor} onChange={(e) => setAnchor(e.target.value)} />
          <button className="btn-secondary !px-3 !py-1.5 text-xs" onClick={() => shift(1)}>
            Next ›
          </button>
          <select className="input max-w-[12rem]" value={technicianId} onChange={(e) => setTechnicianId(e.target.value)}>
            <option value="">All technicians</option>
            {technicians.map((t) => (
              <option key={t.id} value={t.id}>
                {t.fullName}
              </option>
            ))}
          </select>
          <span className="text-xs text-slate-400">{calendar.data?.slots.length ?? 0} slots</span>
        </div>

        {calendar.error ? (
          <div className="p-4">
            <ErrorBanner error={calendar.error} />
          </div>
        ) : !calendar.data ? (
          <Spinner />
        ) : (
          <div className="grid divide-x divide-slate-100 lg:grid-cols-7" style={view === "day" ? { gridTemplateColumns: "1fr" } : undefined}>
            {days.map((day) => {
              const slots = grouped.get(day) ?? [];
              return (
                <div key={day} className="min-h-[8rem] p-3">
                  <div className="mb-2 text-xs font-semibold text-slate-500">
                    {new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })}
                  </div>
                  {slots.length === 0 ? (
                    <p className="text-xs text-slate-300">—</p>
                  ) : (
                    <ul className="space-y-2">
                      {slots.map((s) => (
                        <li key={s.id} className="rounded border border-blue-100 bg-blue-50/60 px-2 py-1.5">
                          <Link className="block text-xs font-semibold text-blue-700 hover:underline" to={`/operations/work-orders/${s.workOrder.id}`}>
                            {s.workOrder.workOrderNumber}
                          </Link>
                          <div className="text-[11px] text-slate-500">
                            {new Date(s.scheduledStart).toISOString().slice(11, 16)}–{new Date(s.scheduledEnd).toISOString().slice(11, 16)} · {s.technician.fullName}
                          </div>
                          <div className="mt-1">
                            <PriorityChip value={s.workOrder.priority} />
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <SectionCard title="Unassigned work orders" subtitle={`${unassigned.data?.items.length ?? 0} waiting for a technician`}>
          {!unassigned.data ? (
            <Spinner />
          ) : unassigned.data.items.length === 0 ? (
            <p className="text-sm text-slate-400">Nothing waiting.</p>
          ) : (
            <ul className="space-y-2">
              {unassigned.data.items.map((wo) => (
                <li key={wo.id} className="rounded border border-slate-100 px-3 py-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Link className="text-sm font-medium text-blue-700 hover:underline" to={`/operations/work-orders/${wo.id}`}>
                      {wo.workOrderNumber}
                    </Link>
                    <OpsChip value={wo.status} />
                  </div>
                  <div className="text-xs text-slate-400">
                    {wo.customer ? `${wo.customer.companyName ?? `${wo.customer.firstName ?? ""} ${wo.customer.lastName ?? ""}`} · ` : ""}
                    {wo.property?.name} — {wo.jobDescription.slice(0, 60)}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>

        <SectionCard title="Overdue work orders" subtitle={`${overdue.data?.items.length ?? 0} past the planned completion date`}>
          {!overdue.data ? (
            <Spinner />
          ) : overdue.data.items.length === 0 ? (
            <p className="text-sm text-slate-400">No overdue jobs. Well done.</p>
          ) : (
            <ul className="space-y-2">
              {overdue.data.items.map((wo) => (
                <li key={wo.id} className="rounded border border-red-100 bg-red-50/50 px-3 py-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Link className="text-sm font-medium text-blue-700 hover:underline" to={`/operations/work-orders/${wo.id}`}>
                      {wo.workOrderNumber}
                    </Link>
                    <div className="flex items-center gap-2">
                      <PriorityChip value={wo.priority} />
                      <OpsChip value={wo.status} />
                    </div>
                  </div>
                  <div className="text-xs text-slate-400">
                    {wo.customer ? `${wo.customer.companyName ?? `${wo.customer.firstName ?? ""} ${wo.customer.lastName ?? ""}`} · ` : ""}
                    planned end {fmtDateTime(wo.plannedCompletionDate)} · {wo.primaryTechnician?.fullName ?? "unassigned"}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>
      </div>
    </div>
  );
}

void humanize;
void fmtDate;
