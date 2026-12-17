// PART 05 §8-H: Accounting dashboard - trial-balance indicator, event
// queue health, current period, cash/bank balances, clearing balance and
// aging totals. Read-only; every number comes from /api/accounting/dashboard.
import { Link } from "react-router";
import { ErrorBanner, Spinner } from "../../components/ui";
import { PageHeader, fmtDate } from "../../components/master";
import { fmtAmount } from "../../components/commercial";
import { SectionCard, useDetail } from "../../components/ops";
import { AccountingChip } from "../../components/accounting";

interface AccountingDashboard {
  trialBalance: { balanced: boolean; totalDebit: string; totalCredit: string };
  queues: Record<string, number>;
  currentPeriod: { id: string; sequence: number; status: string; startDate: string; endDate: string } | null;
  cashBalances: { code: string; nameEn: string; balance: string }[];
  clearingBalance: string | null;
  agingTotals: { customers: string; suppliers: string; technicians: string };
}

export default function AccountingDashboardPage() {
  const { data, error } = useDetail<AccountingDashboard>("/api/accounting/dashboard");

  if (!data) {
    return (
      <div>
        <PageHeader title="Accounting Dashboard" subtitle="Trial balance, event queues, periods, cash and receivables at a glance" />
        {error ? <ErrorBanner error={error} /> : <Spinner />}
      </div>
    );
  }

  const unposted = (data.queues.PENDING ?? 0) + (data.queues.PENDING_POLICY ?? 0) + (data.queues.FAILED ?? 0);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Accounting Dashboard"
        subtitle="Trial balance, event queues, periods, cash and receivables at a glance"
      />

      {error ? <ErrorBanner error={error} /> : null}

      <div className="grid gap-6 lg:grid-cols-3">
        {/* ---- trial balance ---- */}
        <SectionCard title="Trial balance" subtitle="Posted entries, base currency">
          <div className="mb-3 flex items-center justify-between">
            <span className="text-sm text-slate-500">Balanced</span>
            {data.trialBalance.balanced ? (
              <span className="badge bg-emerald-100 text-emerald-700">Balanced</span>
            ) : (
              <span className="badge bg-red-100 text-red-700">Out of balance</span>
            )}
          </div>
          <div className="space-y-2 text-sm">
            <div className="flex items-center justify-between">
              <span className="text-slate-500">Total debit</span>
              <strong className="font-medium text-slate-700">{fmtAmount(data.trialBalance.totalDebit, "EGP")}</strong>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-500">Total credit</span>
              <strong className="font-medium text-slate-700">{fmtAmount(data.trialBalance.totalCredit, "EGP")}</strong>
            </div>
          </div>
        </SectionCard>

        {/* ---- event queues ---- */}
        <SectionCard
          title="Event queue"
          subtitle={unposted === 0 ? "Everything processed" : `${unposted} unprocessed events`}
          actions={<Link className="text-xs font-medium text-blue-700 hover:underline" to="/accounting/events">Open queue →</Link>}
        >
          <ul className="space-y-2 text-sm">
            {["PENDING", "PENDING_POLICY", "FAILED", "POSTED", "SKIPPED_BY_RULE"].map((s) => (
              <li key={s} className="flex items-center justify-between gap-2">
                <AccountingChip value={s} />
                <span className={`text-slate-500 ${data.queues[s] ? "font-medium text-slate-700" : ""}`}>
                  {data.queues[s] ?? 0}
                </span>
              </li>
            ))}
          </ul>
        </SectionCard>

        {/* ---- current period ---- */}
        <SectionCard title="Current period" subtitle="Fiscal period containing today">
          {data.currentPeriod ? (
            <div className="space-y-2 text-sm">
              <div className="flex items-center justify-between">
                <span className="text-slate-500">Period</span>
                <strong className="font-medium text-slate-700">#{data.currentPeriod.sequence}</strong>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500">Range</span>
                <span className="text-slate-700">
                  {fmtDate(data.currentPeriod.startDate)} → {fmtDate(data.currentPeriod.endDate)}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500">Status</span>
                <AccountingChip value={data.currentPeriod.status} />
              </div>
            </div>
          ) : (
            <p className="text-sm text-slate-400">No fiscal period covers today - create a fiscal year.</p>
          )}
        </SectionCard>

        {/* ---- cash & bank ---- */}
        <SectionCard title="Cash &amp; bank balances" subtitle="Posted GL balances of isCash / isBank accounts">
          {data.cashBalances.length === 0 ? (
            <p className="text-sm text-slate-400">No cash/bank accounts with balances yet.</p>
          ) : (
            <ul className="space-y-2 text-sm">
              {data.cashBalances.map((c) => (
                <li key={c.code} className="flex items-center justify-between gap-2">
                  <span className="truncate text-slate-700">
                    <span className="font-mono text-xs text-slate-400">{c.code}</span> {c.nameEn}
                  </span>
                  <strong className="font-medium text-slate-700">{fmtAmount(c.balance, "EGP")}</strong>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>

        {/* ---- technician clearing ---- */}
        <SectionCard
          title="Technician cash clearing"
          subtitle="Account 1150 - collected fees minus remittances"
          actions={<Link className="text-xs font-medium text-blue-700 hover:underline" to="/accounting/cash">Cash &amp; clearing →</Link>}
        >
          <div className="flex items-center justify-between text-sm">
            <span className="text-slate-500">GL balance</span>
            <strong className="font-medium text-slate-700">{data.clearingBalance ? fmtAmount(data.clearingBalance, "EGP") : "—"}</strong>
          </div>
        </SectionCard>

        {/* ---- aging totals ---- */}
        <SectionCard
          title="Open-item aging"
          subtitle="Open AR / AP / technician payables"
          actions={<Link className="text-xs font-medium text-blue-700 hover:underline" to="/accounting/aging">Aging →</Link>}
        >
          <div className="space-y-2 text-sm">
            <div className="flex items-center justify-between">
              <span className="text-slate-500">Customers (AR)</span>
              <strong className="font-medium text-slate-700">{fmtAmount(data.agingTotals.customers, "EGP")}</strong>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-500">Suppliers (AP)</span>
              <strong className="font-medium text-slate-700">{fmtAmount(data.agingTotals.suppliers, "EGP")}</strong>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-500">Technicians</span>
              <strong className="font-medium text-slate-700">{fmtAmount(data.agingTotals.technicians, "EGP")}</strong>
            </div>
          </div>
        </SectionCard>
      </div>
    </div>
  );
}
