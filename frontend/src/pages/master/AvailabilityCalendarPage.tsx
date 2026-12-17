import { useEffect, useState } from "react";
import { api } from "../../api/client";
import { ErrorBanner, Spinner } from "../../components/ui";
import { Chip, EmptyRow, PageHeader } from "../../components/master";

interface AvailDay {
  date: string; // YYYY-MM-DD
  weekday: number; // ISO weekday 1..7
  available: boolean;
  reason: string | null;
}

interface AvailTechnician {
  id: string;
  code: string;
  fullName: string;
  status: string;
  specialization: { nameEn: string | null } | null;
  workSchedule: unknown;
  days: AvailDay[];
}

interface AvailResponse {
  month: string;
  technicians: AvailTechnician[];
}

function currentMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(y, (m ?? 1) - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function daysInMonth(month: string): number {
  const [y, m] = month.split("-").map(Number);
  return new Date(y, m ?? 1, 0).getDate();
}

function isWeekend(month: string, day: number): boolean {
  const [y, m] = month.split("-").map(Number);
  const wd = new Date(y, (m ?? 1) - 1, day).getDay();
  return wd === 0 || wd === 6;
}

/** available → emerald; LEAVE_PENDING → amber; anything else (LEAVE_*, SCHEDULE_DAY_OFF, STATUS_*) → red. */
function cellClass(day: AvailDay): string {
  if (day.available) return "bg-emerald-100";
  if (day.reason === "LEAVE_PENDING") return "bg-amber-100";
  return "bg-red-100";
}

const LEGEND: { label: string; cls: string }[] = [
  { label: "Available", cls: "bg-emerald-100" },
  { label: "Day off (schedule)", cls: "bg-red-100" },
  { label: "Approved leave", cls: "bg-red-100" },
  { label: "Pending leave", cls: "bg-amber-100" },
  { label: "Technician status block", cls: "bg-red-100" },
];

export default function AvailabilityCalendarPage() {
  const [month, setMonth] = useState<string>(currentMonth);
  const [data, setData] = useState<AvailResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setData(null);
    setError(null);
    api<AvailResponse>(`/api/technicians/availability?month=${month}`)
      .then((r) => live && setData(r))
      .catch((e) => live && setError((e as Error).message));
    return () => {
      live = false;
    };
  }, [month]);

  const total = daysInMonth(month);
  const dayNumbers = Array.from({ length: total }, (_, i) => i + 1);

  return (
    <div>
      <PageHeader title="Availability calendar" subtitle="Month view of technician availability across the team." />

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button className="btn-secondary !px-3 !py-1.5" onClick={() => setMonth((m) => shiftMonth(m, -1))}>
            ← Previous
          </button>
          <span className="min-w-24 rounded-md border border-slate-200 bg-white px-4 py-1.5 text-center text-sm font-semibold text-slate-700">
            {month}
          </span>
          <button className="btn-secondary !px-3 !py-1.5" onClick={() => setMonth((m) => shiftMonth(m, 1))}>
            Next →
          </button>
        </div>
        <span className="text-xs text-slate-400">
          {data?.technicians.length ?? 0} technicians · {month} · {total} days
        </span>
      </div>

      {error ? <ErrorBanner error={error} /> : null}

      <div className="card overflow-hidden">
        {!data ? (
          <Spinner label="Loading availability…" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse">
              <thead>
                <tr>
                  <th className="table-th sticky left-0 z-10 border-b border-slate-200 bg-slate-50">Technician</th>
                  {dayNumbers.map((d) => (
                    <th
                      key={d}
                      className={`w-7 min-w-[1.75rem] border-b border-slate-200 px-0 py-2 text-center text-xs font-semibold text-slate-500 ${
                        isWeekend(month, d) ? "bg-slate-100" : "bg-slate-50"
                      }`}
                    >
                      {d}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.technicians.map((t) => {
                  const byDate = new Map(t.days.map((d) => [d.date, d]));
                  return (
                    <tr key={t.id} className="hover:bg-slate-50">
                      <td className="table-td sticky left-0 z-10 whitespace-nowrap bg-white">
                        <span className="font-medium text-slate-700">{t.fullName}</span>{" "}
                        <span className="text-xs text-slate-400">({t.code})</span>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1">
                          <Chip value={t.status} />
                          {t.specialization?.nameEn ? (
                            <span className="text-xs text-slate-400">{t.specialization.nameEn}</span>
                          ) : null}
                        </div>
                      </td>
                      {dayNumbers.map((d) => {
                        const date = `${month}-${String(d).padStart(2, "0")}`;
                        const day = byDate.get(date);
                        return (
                          <td
                            key={d}
                            className={`h-7 px-0 py-0 text-center ${
                              day ? cellClass(day) : isWeekend(month, d) ? "bg-slate-50" : ""
                            }`}
                            title={day ? (day.available ? "Available" : day.reason ?? "Unavailable") : date}
                          >
                            <span className="sr-only">{date}</span>
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
                {data.technicians.length === 0 ? <EmptyRow colSpan={total + 1} label="No technicians found" /> : null}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-4 text-xs text-slate-500">
        {LEGEND.map((l) => (
          <span key={l.label} className="flex items-center gap-1.5">
            <span className={`inline-block h-3 w-3 rounded ${l.cls}`} />
            {l.label}
          </span>
        ))}
      </div>
    </div>
  );
}
