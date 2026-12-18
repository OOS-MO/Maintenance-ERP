// PART 08 - Work-Order Costing report: date range, totals by work order
// (parts from posted stock issues, labour, revenue from issued invoice
// lines, margin), CSV export. Read-only (work_orders.view).
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { api, downloadFile } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ErrorBanner, Spinner } from "../../components/ui";
import { EmptyRow, PageHeader, fmtDate } from "../../components/master";
import { money } from "../../components/finance";
import { OpsChip } from "../../components/ops";

interface CostingRow {
  workOrderId: string;
  workOrderNumber: string;
  status: string;
  customer: { id: string; code: string; firstName: string | null; lastName: string | null; companyName: string | null };
  property: { id: string; code: string; name: string };
  partsCost: string;
  labourCost: string;
  totalCost: string;
  revenue: string | null;
  margin: string | null;
  marginPercent: string | null;
}

interface CostingReport {
  from: string;
  to: string;
  items: CostingRow[];
  total: number;
  page: number;
  limit: number;
  totals: { partsCost: string; labourCost: string; totalCost: string; revenue: string; margin: string };
}

const firstOfMonth = () => {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString().slice(0, 10);
};
const today = () => new Date().toISOString().slice(0, 10);

export default function WorkOrderCostingReportPage() {
  const { hasPermission } = useAuth();
  const [from, setFrom] = useState(firstOfMonth());
  const [to, setTo] = useState(today());
  const [page, setPage] = useState(1);
  const [data, setData] = useState<CostingReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const query = () => `from=${from}&to=${to}&page=${page}&limit=20`;

  useEffect(() => {
    let live = true;
    setLoading(true);
    api<CostingReport>(`/api/reports/work-order-costing?${query()}`)
      .then((r) => live && (setData(r), setError(null)))
      .catch((e) => live && setError((e as Error).message))
      .finally(() => live && setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from, to, page]);

  return (
    <div>
      <PageHeader title="Work-order costing" subtitle="Parts (posted stock issues), labour, revenue and margin per work order for a period.">
        <button
          className="btn-secondary"
          disabled={loading}
          onClick={() => downloadFile(`/api/reports/work-order-costing?${query()}&format=csv`, "work-order-costing.csv").catch((e: Error) => setError(e.message))}
        >
          Export CSV
        </button>
      </PageHeader>
      <ErrorBanner error={error} />

      <div className="mb-4 flex flex-wrap items-end gap-2">
        <div>
          <label className="label">From</label>
          <input className="input max-w-44" type="date" value={from} onChange={(e) => { setFrom(e.target.value); setPage(1); }} />
        </div>
        <div>
          <label className="label">To</label>
          <input className="input max-w-44" type="date" value={to} onChange={(e) => { setTo(e.target.value); setPage(1); }} />
        </div>
      </div>

      {loading && !data ? <Spinner label="Running costing report…" /> : null}

      {data ? (
        <>
          <div className="mb-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
            {[
              { label: "Parts cost", value: data.totals.partsCost },
              { label: "Labour cost", value: data.totals.labourCost },
              { label: "Total cost", value: data.totals.totalCost },
              { label: "Revenue", value: data.totals.revenue },
              { label: "Margin", value: data.totals.margin },
            ].map((card) => (
              <div key={card.label} className="card p-4">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">{card.label}</div>
                <div className="mt-1 text-lg font-semibold text-slate-800">{money(card.value)} EGP</div>
              </div>
            ))}
          </div>

          <div className="card overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200">
              <thead className="bg-slate-50">
                <tr>
                  <th className="table-th">Work order</th>
                  <th className="table-th">Status</th>
                  <th className="table-th">Customer</th>
                  <th className="table-th">Property</th>
                  <th className="table-th text-right">Parts</th>
                  <th className="table-th text-right">Labour</th>
                  <th className="table-th text-right">Total cost</th>
                  <th className="table-th text-right">Revenue</th>
                  <th className="table-th text-right">Margin</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.items.map((r) => (
                  <tr key={r.workOrderId}>
                    <td className="table-td font-mono text-xs">
                      {hasPermission("work_orders.view") ? (
                        <Link className="text-blue-700 hover:underline" to={`/operations/work-orders/${r.workOrderId}`}>
                          {r.workOrderNumber}
                        </Link>
                      ) : (
                        r.workOrderNumber
                      )}
                    </td>
                    <td className="table-td">
                      <OpsChip value={r.status} />
                    </td>
                    <td className="table-td text-sm">{r.customer.companyName ?? `${r.customer.firstName ?? ""} ${r.customer.lastName ?? ""}`.trim()}</td>
                    <td className="table-td text-sm">{r.property.name}</td>
                    <td className="table-td text-right">{money(r.partsCost)}</td>
                    <td className="table-td text-right">{money(r.labourCost)}</td>
                    <td className="table-td text-right font-medium">{money(r.totalCost)}</td>
                    <td className="table-td text-right">{r.revenue === null ? <span className="text-slate-300">-</span> : money(r.revenue)}</td>
                    <td className={`table-td text-right ${r.margin !== null && Number(r.margin) < 0 ? "font-semibold text-red-700" : ""}`}>
                      {r.margin === null ? (
                        <span className="text-slate-300">-</span>
                      ) : (
                        <>
                          {money(r.margin)}
                          {r.marginPercent !== null ? <span className="ml-1 text-xs text-slate-400">({r.marginPercent}%)</span> : null}
                        </>
                      )}
                    </td>
                  </tr>
                ))}
                {data.items.length === 0 ? <EmptyRow colSpan={9} label="No work orders with activity in this period" /> : null}
              </tbody>
            </table>
          </div>
          <div className="mt-2 flex items-center justify-between text-sm text-slate-500">
            <span>
              Page {data.page} · {data.total} work order{data.total === 1 ? "" : "s"} · period {fmtDate(data.from)} – {fmtDate(data.to)}
            </span>
            <div className="flex gap-2">
              <button className="btn-secondary !px-3 !py-1.5" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                Previous
              </button>
              <button className="btn-secondary !px-3 !py-1.5" disabled={page * data.limit >= data.total} onClick={() => setPage((p) => p + 1)}>
                Next
              </button>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
