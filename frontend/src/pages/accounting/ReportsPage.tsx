// PART 05 Module F: Financial reports - trial balance, income statement,
// balance sheet and cash flow, each with totals, a balanced/reconciled
// indicator and an authenticated CSV export (blob download).
import { useCallback, useEffect, useState } from "react";
import { api, downloadFile } from "../../api/client";
import { ErrorBanner, Field, Spinner } from "../../components/ui";
import { PageHeader, fmtDate, humanize } from "../../components/master";
import { fmtAmount } from "../../components/commercial";
import { SectionCard } from "../../components/ops";

type ReportKind = "trial-balance" | "income-statement" | "balance-sheet" | "cash-flow";

interface TrialBalanceResponse {
  asOf: string;
  items: { code: string; nameEn: string; type: string; debit: string; credit: string; net: string; balanceSide: string }[];
  totalDebit: string;
  totalCredit: string;
  balanced: boolean;
}

interface IncomeStatementResponse {
  from: string;
  to: string;
  revenue: { code: string; nameEn: string; amount: string }[];
  expenses: { code: string; nameEn: string; amount: string }[];
  totalRevenue: string;
  totalExpenses: string;
  netIncome: string;
}

interface BalanceSheetResponse {
  asOf: string;
  assets: { code: string; nameEn: string; amount: string }[];
  liabilities: { code: string; nameEn: string; amount: string }[];
  equity: { code: string; nameEn: string; amount: string }[];
  currentResult: string;
  currentResultLabel: string;
  totalAssets: string;
  totalLiabilities: string;
  totalEquity: string;
  balanced: boolean;
}

interface CashFlowResponse {
  from: string;
  to: string;
  method: string;
  openingCash: string;
  inflows: { flow: string; inflow: string; outflow: string }[];
  totalInflow: string;
  totalOutflow: string;
  netMovement: string;
  closingCash: string;
  reconciled: boolean;
}

const KINDS: { key: ReportKind; label: string }[] = [
  { key: "trial-balance", label: "Trial Balance" },
  { key: "income-statement", label: "Income Statement" },
  { key: "balance-sheet", label: "Balance Sheet" },
  { key: "cash-flow", label: "Cash Flow" },
];

const today = () => new Date().toISOString().slice(0, 10);
const yearStart = () => `${new Date().getFullYear()}-01-01`;

export default function ReportsPage() {
  const [kind, setKind] = useState<ReportKind>("trial-balance");
  const [asOf, setAsOf] = useState(today());
  const [from, setFrom] = useState(yearStart());
  const [to, setTo] = useState(today());

  const [data, setData] = useState<unknown>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);

  const isAsOf = kind === "trial-balance" || kind === "balance-sheet";

  const query = useCallback(() => {
    const params = new URLSearchParams();
    if (isAsOf) params.set("asOf", asOf);
    else {
      params.set("from", from);
      params.set("to", to);
    }
    return params.toString();
  }, [isAsOf, asOf, from, to]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const body = await api(`/api/accounting/reports/${kind}?${query()}`);
      setData(body);
    } catch (err) {
      setError((err as Error).message);
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [kind, query]);

  useEffect(() => {
    load();
  }, [load]);

  const exportCsv = async () => {
    setExporting(true);
    setError(null);
    try {
      await downloadFile(`/api/accounting/reports/${kind}?${query()}&format=csv`, `${kind}-${asOf || from}.csv`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader title="Reports" subtitle="Trial balance, income statement, balance sheet and cash flow - POSTED lines, base currency" />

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
        {isAsOf ? (
          <div className="max-w-40">
            <Field label="As of">
              <input className="input" type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} />
            </Field>
          </div>
        ) : (
          <>
            <div className="max-w-40">
              <Field label="From">
                <input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
              </Field>
            </div>
            <div className="max-w-40">
              <Field label="To">
                <input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
              </Field>
            </div>
          </>
        )}
        <button className="btn-secondary" type="button" onClick={load} disabled={loading}>
          {loading ? "Loading…" : "Reload"}
        </button>
        <button className="btn-primary" type="button" onClick={exportCsv} disabled={exporting}>
          {exporting ? "Exporting…" : "Export CSV"}
        </button>
      </div>

      <ErrorBanner error={error} />

      {loading ? (
        <Spinner label="Computing report…" />
      ) : (
        <>
          {kind === "trial-balance" && data ? <TrialBalanceView data={data as TrialBalanceResponse} /> : null}
          {kind === "income-statement" && data ? <IncomeStatementView data={data as IncomeStatementResponse} /> : null}
          {kind === "balance-sheet" && data ? <BalanceSheetView data={data as BalanceSheetResponse} /> : null}
          {kind === "cash-flow" && data ? <CashFlowView data={data as CashFlowResponse} /> : null}
        </>
      )}
    </div>
  );
}

// ------------------------- views -------------------------

function TrialBalanceView({ data }: { data: TrialBalanceResponse }) {
  return (
    <SectionCard
      title="Trial balance"
      subtitle={`As of ${fmtDate(data.asOf)}`}
      actions={
        data.balanced ? (
          <span className="badge bg-emerald-100 text-emerald-700">Balanced</span>
        ) : (
          <span className="badge bg-red-100 text-red-700">Out of balance</span>
        )
      }
    >
      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-slate-200">
          <thead className="bg-slate-50">
            <tr>
              <th className="table-th">Code</th>
              <th className="table-th">Account</th>
              <th className="table-th">Type</th>
              <th className="table-th text-right">Debit</th>
              <th className="table-th text-right">Credit</th>
              <th className="table-th text-right">Net</th>
              <th className="table-th">Side</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {data.items.map((i) => (
              <tr key={i.code}>
                <td className="table-td font-mono text-xs">{i.code}</td>
                <td className="table-td">{i.nameEn}</td>
                <td className="table-td text-xs text-slate-500">{humanize(i.type)}</td>
                <td className="table-td whitespace-nowrap text-right">{Number(i.debit) !== 0 ? fmtAmount(i.debit, "") : "—"}</td>
                <td className="table-td whitespace-nowrap text-right">{Number(i.credit) !== 0 ? fmtAmount(i.credit, "") : "—"}</td>
                <td className="table-td whitespace-nowrap text-right font-medium">{fmtAmount(i.net, "")}</td>
                <td className="table-td text-xs text-slate-400">{humanize(i.balanceSide)}</td>
              </tr>
            ))}
            {data.items.length === 0 ? (
              <tr>
                <td className="table-td py-8 text-center text-slate-400" colSpan={7}>No movements up to this date.</td>
              </tr>
            ) : null}
          </tbody>
          <tfoot className="border-t border-slate-200 bg-slate-50">
            <tr>
              <td className="table-td text-xs font-semibold uppercase tracking-wider text-slate-400" colSpan={3}>Totals</td>
              <td className="table-td whitespace-nowrap text-right font-semibold">{fmtAmount(data.totalDebit, "")}</td>
              <td className="table-td whitespace-nowrap text-right font-semibold">{fmtAmount(data.totalCredit, "")}</td>
              <td className="table-td" colSpan={2} />
            </tr>
          </tfoot>
        </table>
      </div>
    </SectionCard>
  );
}

function IncomeStatementView({ data }: { data: IncomeStatementResponse }) {
  return (
    <SectionCard title="Income statement" subtitle={`${fmtDate(data.from)} → ${fmtDate(data.to)}`}>
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="overflow-x-auto">
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">Revenue</h3>
          <table className="min-w-full divide-y divide-slate-200">
            <tbody className="divide-y divide-slate-100">
              {data.revenue.map((r) => (
                <tr key={r.code}>
                  <td className="table-td font-mono text-xs">{r.code}</td>
                  <td className="table-td">{r.nameEn}</td>
                  <td className="table-td whitespace-nowrap text-right font-medium">{fmtAmount(r.amount, "EGP")}</td>
                </tr>
              ))}
              {data.revenue.length === 0 ? (
                <tr>
                  <td className="table-td py-4 text-center text-slate-400" colSpan={3}>No revenue in this range.</td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
        <div className="overflow-x-auto">
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">Expenses</h3>
          <table className="min-w-full divide-y divide-slate-200">
            <tbody className="divide-y divide-slate-100">
              {data.expenses.map((r) => (
                <tr key={r.code}>
                  <td className="table-td font-mono text-xs">{r.code}</td>
                  <td className="table-td">{r.nameEn}</td>
                  <td className="table-td whitespace-nowrap text-right font-medium">{fmtAmount(r.amount, "EGP")}</td>
                </tr>
              ))}
              {data.expenses.length === 0 ? (
                <tr>
                  <td className="table-td py-4 text-center text-slate-400" colSpan={3}>No expenses in this range.</td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>
      <div className="mt-4 space-y-2 border-t border-slate-200 pt-3 text-sm">
        <div className="flex items-center justify-between">
          <span className="text-slate-500">Total revenue</span>
          <strong className="font-medium text-emerald-700">{fmtAmount(data.totalRevenue, "EGP")}</strong>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-slate-500">Total expenses</span>
          <strong className="font-medium text-red-700">{fmtAmount(data.totalExpenses, "EGP")}</strong>
        </div>
        <div className="flex items-center justify-between border-t border-slate-100 pt-2">
          <span className="font-semibold text-slate-600">Net income</span>
          <strong className="font-semibold text-slate-800">{fmtAmount(data.netIncome, "EGP")}</strong>
        </div>
      </div>
    </SectionCard>
  );
}

function BalanceSheetView({ data }: { data: BalanceSheetResponse }) {
  return (
    <SectionCard
      title="Balance sheet"
      subtitle={`As of ${fmtDate(data.asOf)}`}
      actions={
        data.balanced ? (
          <span className="badge bg-emerald-100 text-emerald-700">Balanced</span>
        ) : (
          <span className="badge bg-red-100 text-red-700">Out of balance</span>
        )
      }
    >
      <div className="grid gap-6 lg:grid-cols-2">
        <div>
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">Assets</h3>
          <table className="min-w-full divide-y divide-slate-200">
            <tbody className="divide-y divide-slate-100">
              {data.assets.map((r) => (
                <tr key={r.code}>
                  <td className="table-td font-mono text-xs">{r.code}</td>
                  <td className="table-td">{r.nameEn}</td>
                  <td className="table-td whitespace-nowrap text-right font-medium">{fmtAmount(r.amount, "EGP")}</td>
                </tr>
              ))}
              {data.assets.length === 0 ? (
                <tr>
                  <td className="table-td py-4 text-center text-slate-400" colSpan={3}>No asset balances.</td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
        <div>
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">Liabilities</h3>
          <table className="min-w-full divide-y divide-slate-200">
            <tbody className="divide-y divide-slate-100">
              {data.liabilities.map((r) => (
                <tr key={r.code}>
                  <td className="table-td font-mono text-xs">{r.code}</td>
                  <td className="table-td">{r.nameEn}</td>
                  <td className="table-td whitespace-nowrap text-right font-medium">{fmtAmount(r.amount, "EGP")}</td>
                </tr>
              ))}
              {data.liabilities.length === 0 ? (
                <tr>
                  <td className="table-td py-4 text-center text-slate-400" colSpan={3}>No liability balances.</td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>
      <div className="mt-4 border-t border-slate-200 pt-3">
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">Equity</h3>
        <table className="min-w-full divide-y divide-slate-200">
          <tbody className="divide-y divide-slate-100">
            {data.equity.map((r) => (
              <tr key={r.code}>
                <td className="table-td font-mono text-xs">{r.code}</td>
                <td className="table-td">{r.nameEn}</td>
                <td className="table-td whitespace-nowrap text-right font-medium">{fmtAmount(r.amount, "EGP")}</td>
              </tr>
            ))}
            <tr className="bg-slate-50">
              <td className="table-td" />
              <td className="table-td text-xs text-slate-500">{data.currentResultLabel}</td>
              <td className="table-td whitespace-nowrap text-right font-medium text-slate-700">{fmtAmount(data.currentResult, "EGP")}</td>
            </tr>
          </tbody>
        </table>
        <div className="mt-3 space-y-2 border-t border-slate-200 pt-3 text-sm">
          <div className="flex items-center justify-between">
            <span className="text-slate-500">Total assets</span>
            <strong className="font-medium text-slate-700">{fmtAmount(data.totalAssets, "EGP")}</strong>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-slate-500">Total liabilities</span>
            <strong className="font-medium text-slate-700">{fmtAmount(data.totalLiabilities, "EGP")}</strong>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-slate-500">Total equity (incl. current result)</span>
            <strong className="font-medium text-slate-700">{fmtAmount(data.totalEquity, "EGP")}</strong>
          </div>
          <div className="flex items-center justify-between border-t border-slate-100 pt-2">
            <span className="text-slate-500">Liabilities + equity</span>
            <strong className="font-semibold text-slate-800">{fmtAmount(String(Number(data.totalLiabilities) + Number(data.totalEquity)), "EGP")}</strong>
          </div>
        </div>
      </div>
    </SectionCard>
  );
}

function CashFlowView({ data }: { data: CashFlowResponse }) {
  return (
    <SectionCard
      title="Cash flow"
      subtitle={`${fmtDate(data.from)} → ${fmtDate(data.to)} · ${data.method}`}
      actions={
        data.reconciled ? (
          <span className="badge bg-emerald-100 text-emerald-700">Reconciled</span>
        ) : (
          <span className="badge bg-red-100 text-red-700">Out of balance</span>
        )
      }
    >
      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-slate-200">
          <thead className="bg-slate-50">
            <tr>
              <th className="table-th">Flow (offset account)</th>
              <th className="table-th text-right">Inflow</th>
              <th className="table-th text-right">Outflow</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {data.inflows.map((i) => (
              <tr key={i.flow}>
                <td className="table-td font-mono text-xs">{i.flow}</td>
                <td className="table-td whitespace-nowrap text-right font-medium text-emerald-700">
                  {Number(i.inflow) !== 0 ? fmtAmount(i.inflow, "") : "—"}
                </td>
                <td className="table-td whitespace-nowrap text-right font-medium text-red-700">
                  {Number(i.outflow) !== 0 ? fmtAmount(i.outflow, "") : "—"}
                </td>
              </tr>
            ))}
            {data.inflows.length === 0 ? (
              <tr>
                <td className="table-td py-8 text-center text-slate-400" colSpan={3}>No cash movements in this range.</td>
              </tr>
            ) : null}
          </tbody>
          <tfoot className="border-t border-slate-200 bg-slate-50">
            <tr>
              <td className="table-td text-xs font-semibold uppercase tracking-wider text-slate-400">Totals</td>
              <td className="table-td whitespace-nowrap text-right font-semibold">{fmtAmount(data.totalInflow, "")}</td>
              <td className="table-td whitespace-nowrap text-right font-semibold">{fmtAmount(data.totalOutflow, "")}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      <div className="mt-4 space-y-2 border-t border-slate-200 pt-3 text-sm">
        <div className="flex items-center justify-between">
          <span className="text-slate-500">Opening cash</span>
          <strong className="font-medium text-slate-700">{fmtAmount(data.openingCash, "EGP")}</strong>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-slate-500">Net movement</span>
          <strong className="font-medium text-slate-700">{fmtAmount(data.netMovement, "EGP")}</strong>
        </div>
        <div className="flex items-center justify-between border-t border-slate-100 pt-2">
          <span className="font-semibold text-slate-600">Closing cash</span>
          <strong className="font-semibold text-slate-800">{fmtAmount(data.closingCash, "EGP")}</strong>
        </div>
      </div>
    </SectionCard>
  );
}
