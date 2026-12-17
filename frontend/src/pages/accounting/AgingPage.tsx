// PART 05 Module D: Aging - customers / suppliers / technicians open
// items bucketed 0-30 / 31-60 / 61-90 / 90+ days past due.
import { useCallback, useEffect, useState } from "react";
import { api } from "../../api/client";
import { ErrorBanner, Field, Spinner } from "../../components/ui";
import { EmptyRow, PageHeader, fmtDate, humanize } from "../../components/master";
import { fmtAmount } from "../../components/commercial";

type AgingKind = "customers" | "suppliers" | "technicians";

interface AgingDetailRow {
  party: string;
  dueDate: string;
  daysOverdue: number;
  bucket: string;
  openAmount: string;
  originType: string;
  originNumber: string | null;
}

interface AgingResponse {
  asOf: string;
  buckets: Record<string, { label: string; total: string }>;
  detail: AgingDetailRow[];
}

const BUCKET_KEYS = ["b0_30", "b31_60", "b61_90", "b90plus"] as const;

const KINDS: { key: AgingKind; label: string }[] = [
  { key: "customers", label: "Customers (AR)" },
  { key: "suppliers", label: "Suppliers (AP)" },
  { key: "technicians", label: "Technicians" },
];

export default function AgingPage() {
  const [kind, setKind] = useState<AgingKind>("customers");
  const [asOf, setAsOf] = useState(new Date().toISOString().slice(0, 10));
  const [data, setData] = useState<AgingResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(
    (k: AgingKind, date: string) => {
      setLoading(true);
      setError(null);
      api<AgingResponse>(`/api/accounting/aging/${k}?asOf=${date}T00:00:00Z`)
        .then((res) => {
          setData(res);
          setError(null);
        })
        .catch((e) => {
          setError((e as Error).message);
          setData(null);
        })
        .finally(() => setLoading(false));
    },
    []
  );

  useEffect(() => {
    load(kind, asOf);
  }, [kind, asOf, load]);

  const currentLabel = KINDS.find((k) => k.key === kind)?.label ?? "";

  return (
    <div className="space-y-6">
      <PageHeader title="Aging" subtitle="Open items bucketed by days past due - AR, AP and technician payables" />

      <div className="flex flex-wrap items-end gap-3">
        <div className="flex overflow-hidden rounded-md border border-slate-300 text-xs">
          {KINDS.map((k) => (
            <button
              key={k.key}
              className={`px-3 py-2 font-medium ${kind === k.key ? "bg-blue-700 text-white" : "bg-white text-slate-500 hover:bg-slate-50"}`}
              onClick={() => setKind(k.key)}
            >
              {k.label}
            </button>
          ))}
        </div>
        <div className="max-w-44">
          <Field label="As of">
            <input className="input" type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} />
          </Field>
        </div>
      </div>

      <ErrorBanner error={error} />

      {loading ? (
        <Spinner />
      ) : data ? (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {BUCKET_KEYS.map((key) => (
              <div key={key} className="card p-4">
                <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">{data.buckets[key]?.label ?? key}</div>
                <div className="mt-1 text-lg font-semibold text-slate-700">
                  {fmtAmount(data.buckets[key]?.total ?? "0", "EGP")}
                </div>
              </div>
            ))}
          </div>

          <div className="card overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200">
              <thead className="bg-slate-50">
                <tr>
                  <th className="table-th">Party</th>
                  <th className="table-th">Due date</th>
                  <th className="table-th text-right">Days overdue</th>
                  <th className="table-th">Bucket</th>
                  <th className="table-th text-right">Open amount</th>
                  <th className="table-th">Origin</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.detail.map((row, i) => (
                  <tr key={`${row.party}-${row.dueDate}-${i}`}>
                    <td className="table-td text-slate-700">{row.party}</td>
                    <td className="table-td whitespace-nowrap text-xs">{fmtDate(row.dueDate)}</td>
                    <td className={`table-td text-right text-xs font-medium ${row.daysOverdue > 60 ? "text-red-700" : "text-slate-500"}`}>
                      {row.daysOverdue > 0 ? row.daysOverdue : "—"}
                    </td>
                    <td className="table-td text-xs text-slate-500">{row.bucket}</td>
                    <td className="table-td whitespace-nowrap text-right font-medium text-slate-700">
                      {fmtAmount(row.openAmount, "EGP")}
                    </td>
                    <td className="table-td text-xs text-slate-500">
                      {humanize(row.originType)}
                      {row.originNumber ? <span className="ml-1 font-mono">{row.originNumber}</span> : null}
                    </td>
                  </tr>
                ))}
                {data.detail.length === 0 ? (
                  <EmptyRow colSpan={6} label={`No open ${currentLabel.toLowerCase()} items as of ${fmtDate(data.asOf)}`} />
                ) : null}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </div>
  );
}
