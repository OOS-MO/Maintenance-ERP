// PART 11 - BI dashboards. Read-only aggregations over posted data,
// period-filtered, one tab per section (operations / finance /
// inventory / technicians) plus CSV export buttons. Charts are plain
// CSS bars - no external chart dependency.
import { useCallback, useEffect, useState } from "react";
import { api, authHeaders, tryRefresh } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { ErrorBanner, Spinner } from "../components/ui";
import { PageHeader, fmtDate } from "../components/master";
import { money } from "../components/finance";

type Count = { status?: string; priority?: string; count: number };
interface OperationsData {
  from: string;
  to: string;
  jobsByStatus: (Count & { status: string })[];
  jobsByPriority: (Count & { priority: string })[];
  completedInPeriod: number;
  overdue: { count: number; items: { workOrderNumber: string; status: string; priority: string; customer: string | null; plannedCompletionDate: string | null; daysOverdue: number | null }[] };
}
interface FinanceData {
  revenue: string;
  cashIn: string;
  cashOut: string;
  arAgeing: Record<string, string>;
  arOpenTotal: string;
  apAgeing: Record<string, string>;
  apOpenTotal: string;
}
interface InventoryData {
  stockValue: string;
  byWarehouse: { warehouse: string; value: string }[];
  lowStock: { itemCode: string; itemName: string; warehouse: string | null; quantity: string; reorderLevel: string; minStockLevel: string; value: string; belowMin: boolean }[];
  issueVolume: { count: number; value: string; byWarehouse: { warehouse: string; value: string }[]; byDocumentType: { documentType: string; value: string }[] };
}
interface TechData {
  items: { technicianId: string; code: string; fullName: string; status: string; jobsCompleted: number; hours: string; labourCost: string; partsCost: string; revenue: string }[];
  totals: { jobsCompleted: number; hours: string; labourCost: string; partsCost: string; revenue: string };
}

const TABS = [
  { key: "operations", label: "Operations" },
  { key: "finance", label: "Finance" },
  { key: "inventory", label: "Inventory" },
  { key: "technicians", label: "Technicians" },
] as const;
type Tab = (typeof TABS)[number]["key"];

const today = () => new Date().toISOString().slice(0, 10);
const monthStart = () => `${new Date().toISOString().slice(0, 7)}-01`;

function Kpi({ label, value, tone }: { label: string; value: string | number; tone?: "good" | "bad" | "warn" }) {
  const color = tone === "good" ? "text-emerald-700" : tone === "bad" ? "text-red-700" : tone === "warn" ? "text-amber-700" : "text-slate-800";
  return (
    <div className="card p-4">
      <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</div>
      <div className={`mt-1 text-2xl font-semibold ${color}`}>{typeof value === "number" ? value : money(value)}</div>
    </div>
  );
}

function BarList({ rows, unit = "" }: { rows: { label: string; value: number; text?: string }[]; unit?: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  if (rows.length === 0) return <div className="text-sm text-slate-500">No data in this period.</div>;
  return (
    <div className="space-y-1.5">
      {rows.map((r) => (
        <div key={r.label} className="flex items-center gap-2 text-sm">
          <div className="w-40 shrink-0 truncate text-slate-600">{r.label}</div>
          <div className="h-4 flex-1 rounded-sm bg-slate-100">
            <div className="h-4 rounded-sm bg-sky-500" style={{ width: `${Math.max(2, (r.value / max) * 100)}%` }} />
          </div>
          <div className="w-28 shrink-0 text-right font-medium text-slate-700">{r.text ?? `${r.value}${unit}`}</div>
        </div>
      ))}
    </div>
  );
}

export default function BiPage() {
  const { hasPermission } = useAuth();
  const [tab, setTab] = useState<Tab>("operations");
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(today());
  const [data, setData] = useState<unknown>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const qs = `from=${from}&to=${to}`;
  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await api(`/api/bi/${tab}?${qs}`));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [tab, qs]);

  useEffect(() => {
    void load();
  }, [load]);

  const exportCsv = async () => {
    try {
      const doFetch = () => fetch(`/api/bi/${tab}/export?${qs}`, { headers: authHeaders(), credentials: "include" });
      let res = await doFetch();
      if (res.status === 401 && (await tryRefresh())) res = await doFetch();
      if (!res.ok) throw new Error(`Export failed (${res.status})`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `bi-${tab}-${from}_${to}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  if (!hasPermission("bi.view")) return null;
  const ops = data as OperationsData | null;
  const fin = data as FinanceData | null;
  const inv = data as InventoryData | null;
  const tech = data as TechData | null;

  return (
    <div>
      <PageHeader title="Business intelligence" subtitle="Read-only dashboards over posted data: operations, finance, inventory and technician performance.">
        <button className="btn-secondary" onClick={exportCsv}>
          Export CSV
        </button>
      </PageHeader>
      {error ? <ErrorBanner error={error} /> : null}
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="flex gap-1 rounded-md border border-slate-200 bg-white p-1">
          {TABS.map((t) => (
            <button
              key={t.key}
              className={`rounded px-3 py-1.5 text-sm font-medium ${tab === t.key ? "bg-sky-600 text-white" : "text-slate-600 hover:bg-slate-100"}`}
              onClick={() => setTab(t.key)}
            >
              {t.label}
            </button>
          ))}
        </div>
        <label className="text-sm text-slate-600">
          From
          <input className="input ml-2" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label className="text-sm text-slate-600">
          To
          <input className="input ml-2" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
      </div>

      {loading ? (
        <Spinner />
      ) : tab === "operations" && ops ? (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <Kpi label="Jobs created in period" value={ops.jobsByStatus.reduce((s, r) => s + r.count, 0)} />
            <Kpi label="Completed in period" value={ops.completedInPeriod} tone="good" />
            <Kpi label="Overdue (SLA)" value={ops.overdue.count} tone={ops.overdue.count > 0 ? "bad" : "good"} />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="card p-4">
              <h3 className="mb-3 text-sm font-semibold text-slate-700">Jobs by status</h3>
              <BarList rows={ops.jobsByStatus.map((r) => ({ label: r.status.replace(/_/g, " ").toLowerCase(), value: r.count }))} />
            </div>
            <div className="card p-4">
              <h3 className="mb-3 text-sm font-semibold text-slate-700">Jobs by priority</h3>
              <BarList rows={ops.jobsByPriority.map((r) => ({ label: r.priority.toLowerCase(), value: r.count }))} />
            </div>
          </div>
          <div className="card p-4">
            <h3 className="mb-3 text-sm font-semibold text-slate-700">SLA-overdue work orders ({ops.overdue.count})</h3>
            {ops.overdue.items.length === 0 ? (
              <div className="text-sm text-slate-500">Nothing overdue.</div>
            ) : (
              <table className="min-w-full divide-y divide-slate-200 text-sm">
                <thead className="bg-slate-50">
                  <tr>
                    <th className="table-th">Work order</th>
                    <th className="table-th">Customer</th>
                    <th className="table-th">Status</th>
                    <th className="table-th">Priority</th>
                    <th className="table-th">Planned completion</th>
                    <th className="table-th text-right">Days overdue</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {ops.overdue.items.map((i) => (
                    <tr key={i.workOrderNumber}>
                      <td className="table-td font-mono text-xs">{i.workOrderNumber}</td>
                      <td className="table-td">{i.customer ?? "-"}</td>
                      <td className="table-td">{i.status.replace(/_/g, " ").toLowerCase()}</td>
                      <td className="table-td">{i.priority.toLowerCase()}</td>
                      <td className="table-td text-slate-600">{i.plannedCompletionDate ? fmtDate(i.plannedCompletionDate) : "-"}</td>
                      <td className="table-td text-right font-semibold text-red-700">{i.daysOverdue}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      ) : tab === "finance" && fin ? (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-5">
            <Kpi label="Revenue (net)" value={fin.revenue} tone="good" />
            <Kpi label="Cash in" value={fin.cashIn} />
            <Kpi label="Cash out" value={fin.cashOut} />
            <Kpi label="AR open" value={fin.arOpenTotal} tone="warn" />
            <Kpi label="AP open" value={fin.apOpenTotal} tone="warn" />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="card p-4">
              <h3 className="mb-3 text-sm font-semibold text-slate-700">AR ageing</h3>
              <BarList rows={Object.entries(fin.arAgeing).map(([k, v]) => ({ label: k, value: Number(v), text: money(v) }))} />
            </div>
            <div className="card p-4">
              <h3 className="mb-3 text-sm font-semibold text-slate-700">AP ageing</h3>
              <BarList rows={Object.entries(fin.apAgeing).map(([k, v]) => ({ label: k, value: Number(v), text: money(v) }))} />
            </div>
          </div>
        </div>
      ) : tab === "inventory" && inv ? (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <Kpi label="Stock value (current)" value={inv.stockValue} />
            <Kpi label="Issues in period" value={inv.issueVolume.count} />
            <Kpi label="Issue value" value={inv.issueVolume.value} tone="warn" />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="card p-4">
              <h3 className="mb-3 text-sm font-semibold text-slate-700">Stock value by warehouse</h3>
              <BarList rows={inv.byWarehouse.map((r) => ({ label: r.warehouse, value: Number(r.value), text: money(r.value) }))} />
            </div>
            <div className="card p-4">
              <h3 className="mb-3 text-sm font-semibold text-slate-700">Issue value by warehouse</h3>
              <BarList rows={inv.issueVolume.byWarehouse.map((r) => ({ label: r.warehouse, value: Number(r.value), text: money(r.value) }))} />
            </div>
          </div>
          <div className="card p-4">
            <h3 className="mb-3 text-sm font-semibold text-slate-700">Low stock ({inv.lowStock.length})</h3>
            {inv.lowStock.length === 0 ? (
              <div className="text-sm text-slate-500">Nothing below its reorder level.</div>
            ) : (
              <table className="min-w-full divide-y divide-slate-200 text-sm">
                <thead className="bg-slate-50">
                  <tr>
                    <th className="table-th">Item</th>
                    <th className="table-th">Warehouse</th>
                    <th className="table-th text-right">On hand</th>
                    <th className="table-th text-right">Reorder level</th>
                    <th className="table-th text-right">Min level</th>
                    <th className="table-th text-right">Value</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {inv.lowStock.map((r) => (
                    <tr key={`${r.itemCode}-${r.warehouse}`}>
                      <td className="table-td font-mono text-xs">{r.itemCode} - {r.itemName}</td>
                      <td className="table-td">{r.warehouse ?? "-"}</td>
                      <td className={`table-td text-right ${r.belowMin ? "font-semibold text-red-700" : ""}`}>{money(r.quantity)}</td>
                      <td className="table-td text-right">{money(r.reorderLevel)}</td>
                      <td className="table-td text-right">{money(r.minStockLevel)}</td>
                      <td className="table-td text-right">{money(r.value)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      ) : tab === "technicians" && tech ? (
        <div className="card overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50">
              <tr>
                <th className="table-th">Technician</th>
                <th className="table-th">Status</th>
                <th className="table-th text-right">Jobs completed</th>
                <th className="table-th text-right">Hours</th>
                <th className="table-th text-right">Labour cost</th>
                <th className="table-th text-right">Parts cost</th>
                <th className="table-th text-right">Revenue</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {tech.items.map((r) => (
                <tr key={r.technicianId}>
                  <td className="table-td">{r.fullName} ({r.code})</td>
                  <td className="table-td">{r.status.toLowerCase()}</td>
                  <td className="table-td text-right">{r.jobsCompleted}</td>
                  <td className="table-td text-right">{r.hours}</td>
                  <td className="table-td text-right">{money(r.labourCost)}</td>
                  <td className="table-td text-right">{money(r.partsCost)}</td>
                  <td className="table-td text-right font-medium">{money(r.revenue)}</td>
                </tr>
              ))}
              {tech.items.length === 0 ? (
                <tr>
                  <td className="table-td text-slate-500" colSpan={7}>
                    No technicians.
                  </td>
                </tr>
              ) : null}
            </tbody>
            <tfoot className="bg-slate-50 font-semibold">
              <tr>
                <td className="table-td">TOTAL</td>
                <td className="table-td" />
                <td className="table-td text-right">{tech.totals.jobsCompleted}</td>
                <td className="table-td text-right">{tech.totals.hours}</td>
                <td className="table-td text-right">{money(tech.totals.labourCost)}</td>
                <td className="table-td text-right">{money(tech.totals.partsCost)}</td>
                <td className="table-td text-right">{money(tech.totals.revenue)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      ) : !error ? (
        <Spinner />
      ) : null}
    </div>
  );
}
