// PART 06 - Finance dashboard: AR/AP open items vs GL control accounts
// (reconciled flag from the server), clearing, cash/bank, approvals
// queue and today's activity.
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { api } from "../../api/client";
import { ErrorBanner, Spinner } from "../../components/ui";
import { PageHeader } from "../../components/master";
import { FinChip, money } from "../../components/finance";

interface Dash {
  ar: { open: string; count: number; control: string; reconciled: boolean };
  ap: { open: string; count: number; control: string; reconciled: boolean };
  technicianPayable: { open: string; count: number };
  clearing: string;
  cash: string;
  bank: string;
  overdueAr: { amount: string; count: number };
  today: { receipts: string; invoicesIssued: string };
  pendingApprovals: { payments: number; creditNotes: number; refunds: number; supplierBills: number; expenses: number };
  recent: {
    invoices: { id: string; invoiceNumber: string; status: string; grandTotal: string; currency: string }[];
    receipts: { id: string; receiptNumber: string; status: string; amount: string; currency: string }[];
  };
}

interface Recon {
  ar: { control: string; openItems: string; reconciled: boolean };
  ap: { control: string; openItems: string; reconciled: boolean };
  technicianPayable: { control: string; openItems: string; reconciled: boolean };
  clearing: { control: string; technicianFees: string; technicianReceipts: string; remittances: string; expected: string; reconciled: boolean };
  customerAdvances: { control: string; outstanding: string; reconciled: boolean };
}

function Stat({ label, value, sub, warn }: { label: string; value: string; sub?: string; warn?: boolean }) {
  return (
    <div className={`card p-4 ${warn ? "border-red-200" : ""}`}>
      <div className="text-xs font-medium uppercase tracking-wide text-slate-400">{label}</div>
      <div className={`mt-1 text-2xl font-semibold ${warn ? "text-red-700" : "text-slate-800"}`}>{value}</div>
      {sub ? <div className="mt-1 text-xs text-slate-500">{sub}</div> : null}
    </div>
  );
}

export default function FinanceDashboardPage() {
  const [data, setData] = useState<Dash | null>(null);
  const [recon, setRecon] = useState<Recon | null>(null);
  const [reconError, setReconError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () => {
    api<Dash>("/api/finance/dashboard")
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
    // reconciliation needs accounting.ledger.view - show it when allowed
    api<Recon>("/api/finance/reconciliation")
      .then(setRecon)
      .catch((e: Error) => setReconError(e.message));
  };
  useEffect(() => {
    load();
  }, []);

  const pending = data
    ? [
        { label: "Payments", n: data.pendingApprovals.payments, to: "/finance/payments?status=PENDING_APPROVAL" },
        { label: "Supplier bills", n: data.pendingApprovals.supplierBills, to: "/finance/supplier-bills?status=PENDING_APPROVAL" },
        { label: "Expenses", n: data.pendingApprovals.expenses, to: "/finance/expenses?status=PENDING_APPROVAL" },
        { label: "Credit notes", n: data.pendingApprovals.creditNotes, to: "/finance/adjustments?tab=cn" },
        { label: "Refunds", n: data.pendingApprovals.refunds, to: "/finance/adjustments?tab=rf" },
      ].filter((p) => p.n > 0)
    : [];

  return (
    <div>
      <PageHeader title="Finance" subtitle="Cash, receivables, payables and approvals - every figure comes from posted journals and open items." />
      {error ? <ErrorBanner error={error} /> : null}
      {!data ? (
        !error ? <Spinner /> : null
      ) : (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Stat label="Accounts receivable (open)" value={money(data.ar.open)} sub={`${data.ar.count} open items Â· GL 1200 ${money(data.ar.control)}`} warn={!data.ar.reconciled} />
            <Stat label="Accounts payable (open)" value={money(data.ap.open)} sub={`${data.ap.count} open items Â· GL 2110 ${money(data.ap.control)}`} warn={!data.ap.reconciled} />
            <Stat label="Technician payable" value={money(data.technicianPayable.open)} sub={`${data.technicianPayable.count} open items`} />
            <Stat label="Overdue AR" value={money(data.overdueAr.amount)} sub={`${data.overdueAr.count} overdue invoices`} warn={data.overdueAr.count > 0} />
            <Stat label="Cash (1101)" value={money(data.cash)} />
            <Stat label="Bank (1110)" value={money(data.bank)} />
            <Stat label="Technician cash clearing (1150)" value={money(data.clearing)} sub="Company cash held by technicians" />
            <Stat label="Today" value={money(data.today.receipts)} sub={`Receipts today Â· invoices issued ${money(data.today.invoicesIssued)}`} />
          </div>

          {pending.length > 0 ? (
            <div className="card p-4">
              <h2 className="mb-2 text-sm font-semibold text-slate-700">Waiting for approval</h2>
              <div className="flex flex-wrap gap-2">
                {pending.map((p) => (
                  <Link key={p.label} to={p.to} className="badge bg-amber-100 text-amber-800 hover:bg-amber-200">
                    {p.label}: {p.n}
                  </Link>
                ))}
              </div>
            </div>
          ) : null}

          <div className="grid gap-4 lg:grid-cols-2">
            <div className="card p-4">
              <h2 className="mb-2 text-sm font-semibold text-slate-700">Recent invoices</h2>
              {data.recent.invoices.length === 0 ? <p className="text-sm text-slate-400">No invoices yet.</p> : null}
              <ul className="divide-y divide-slate-100">
                {data.recent.invoices.map((i) => (
                  <li key={i.id} className="flex items-center justify-between py-2 text-sm">
                    <Link className="font-mono text-xs text-blue-700 hover:underline" to={`/finance/invoices/${i.id}`}>
                      {i.invoiceNumber}
                    </Link>
                    <span>{money(i.grandTotal)} {i.currency}</span>
                    <FinChip value={i.status} />
                  </li>
                ))}
              </ul>
            </div>
            <div className="card p-4">
              <h2 className="mb-2 text-sm font-semibold text-slate-700">Recent receipts</h2>
              {data.recent.receipts.length === 0 ? <p className="text-sm text-slate-400">No receipts yet.</p> : null}
              <ul className="divide-y divide-slate-100">
                {data.recent.receipts.map((r) => (
                  <li key={r.id} className="flex items-center justify-between py-2 text-sm">
                    <Link className="font-mono text-xs text-blue-700 hover:underline" to="/finance/receipts">
                      {r.receiptNumber}
                    </Link>
                    <span>{money(r.amount)} {r.currency}</span>
                    <FinChip value={r.status} />
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <div className="card p-4">
            <h2 className="mb-1 text-sm font-semibold text-slate-700">Control-account reconciliation</h2>
            <p className="mb-3 text-xs text-slate-500">Open items must equal the GL control accounts. A mismatch means a bug or a manual journal - investigate before closing the month.</p>
            {reconError ? (
              <p className="text-xs text-slate-400">Not available for your role ({reconError}).</p>
            ) : recon ? (
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-slate-200 text-sm">
                  <thead className="bg-slate-50">
                    <tr>
                      <th className="table-th">Account</th>
                      <th className="table-th text-right">GL control</th>
                      <th className="table-th text-right">Open items</th>
                      <th className="table-th">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    <tr>
                      <td className="table-td">1200 Accounts receivable</td>
                      <td className="table-td text-right">{money(recon.ar.control)}</td>
                      <td className="table-td text-right">{money(recon.ar.openItems)}</td>
                      <td className="table-td">{recon.ar.reconciled ? <FinChip value="PAID" /> : <span className="badge bg-red-100 text-red-700">Mismatch</span>}</td>
                    </tr>
                    <tr>
                      <td className="table-td">2110 Accounts payable</td>
                      <td className="table-td text-right">{money(recon.ap.control)}</td>
                      <td className="table-td text-right">{money(recon.ap.openItems)}</td>
                      <td className="table-td">{recon.ap.reconciled ? <FinChip value="PAID" /> : <span className="badge bg-red-100 text-red-700">Mismatch</span>}</td>
                    </tr>
                    <tr>
                      <td className="table-td">2120 Technician payable</td>
                      <td className="table-td text-right">{money(recon.technicianPayable.control)}</td>
                      <td className="table-td text-right">{money(recon.technicianPayable.openItems)}</td>
                      <td className="table-td">{recon.technicianPayable.reconciled ? <FinChip value="PAID" /> : <span className="badge bg-red-100 text-red-700">Mismatch</span>}</td>
                    </tr>
                    <tr>
                      <td className="table-td">1150 Technician cash clearing</td>
                      <td className="table-td text-right">{money(recon.clearing.control)}</td>
                      <td className="table-td text-right">{money(recon.clearing.expected)}</td>
                      <td className="table-td">{recon.clearing.reconciled ? <FinChip value="PAID" /> : <span className="badge bg-red-100 text-red-700">Mismatch</span>}</td>
                    </tr>
                    <tr>
                      <td className="table-td">2300 Customer advances</td>
                      <td className="table-td text-right">{money(recon.customerAdvances.control)}</td>
                      <td className="table-td text-right">{money(recon.customerAdvances.outstanding)}</td>
                      <td className="table-td">{recon.customerAdvances.reconciled ? <FinChip value="PAID" /> : <span className="badge bg-red-100 text-red-700">Mismatch</span>}</td>
                    </tr>
                  </tbody>
                </table>
                <p className="mt-2 text-xs text-slate-500">
                  Clearing expected = technician-collected fees {money(recon.clearing.technicianFees)} + technician-collected receipts {money(recon.clearing.technicianReceipts)} - remittances {money(recon.clearing.remittances)}.
                </p>
              </div>
            ) : (
              <Spinner />
            )}
          </div>
        </div>
      )}
    </div>
  );
}
