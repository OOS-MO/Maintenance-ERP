// PART 06 - Finance reports: AR/AP aging, control-account reconciliation,
// customer / supplier statements and the finance settings (JSON editor).
// Every figure is computed from posted journals and open items.
import { useEffect, useState } from "react";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ErrorBanner, Spinner } from "../../components/ui";
import { PageHeader, fmtDate } from "../../components/master";
import { money, useOptions, customerOptionLabel } from "../../components/finance";

interface AgingParty {
  partyId: string;
  code: string;
  name: string;
  total: string;
  buckets: Record<string, string>;
}

interface Aging {
  type: string;
  asOf: string;
  totals: Record<string, string>;
  grandTotal: string;
  parties: AgingParty[];
}

interface ReconBlock {
  control: string;
  openItems?: string;
  outstanding?: string;
  expected?: string;
  reconciled: boolean;
}

interface StatementLine {
  date: string | null;
  type: string;
  reference: string | null;
  description: string;
  debit: string;
  credit: string;
  balance: string;
}

const BUCKETS = ["CURRENT", "1-30", "31-60", "61-90", "90+"] as const;
const TABS = [
  ["aging", "Aging"],
  ["reconciliation", "Reconciliation"],
  ["statements", "Statements"],
  ["settings", "Settings"],
] as const;

export default function ReportsPage() {
  const [tab, setTab] = useState<(typeof TABS)[number][0]>("aging");
  return (
    <div>
      <PageHeader title="Finance reports" subtitle="Aging, control-account reconciliation and party statements - all derived from posted journals and open items." />
      <div className="mb-4 flex gap-2 border-b border-slate-200">
        {TABS.map(([k, label]) => (
          <button key={k} className={`-mb-px border-b-2 px-3 py-2 text-sm ${tab === k ? "border-blue-600 font-medium text-blue-700" : "border-transparent text-slate-500 hover:text-slate-700"}`} onClick={() => setTab(k)}>
            {label}
          </button>
        ))}
      </div>
      {tab === "aging" ? <AgingTab /> : tab === "reconciliation" ? <ReconciliationTab /> : tab === "statements" ? <StatementsTab /> : <SettingsTab />}
    </div>
  );
}

function AgingTab() {
  const [type, setType] = useState<"customer" | "supplier">("customer");
  const [data, setData] = useState<Aging | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setData(null);
    api<Aging>(`/api/finance/aging?type=${type}`)
      .then(setData)
      .catch((e: Error) => setError(e.message));
  }, [type]);
  return (
    <div>
      <div className="mb-4 flex gap-2">
        <button className={type === "customer" ? "btn-primary" : "btn-secondary"} onClick={() => setType("customer")}>
          Receivables
        </button>
        <button className={type === "supplier" ? "btn-primary" : "btn-secondary"} onClick={() => setType("supplier")}>
          Payables
        </button>
      </div>
      {error ? <ErrorBanner error={error} /> : null}
      {data ? (
        <div className="card overflow-x-auto">
          <div className="border-b border-slate-100 px-4 py-2 text-xs text-slate-500">As of {fmtDate(data.asOf)}</div>
          <table className="min-w-full divide-y divide-slate-200">
            <thead className="bg-slate-50">
              <tr>
                <th className="table-th">Party</th>
                {BUCKETS.map((b) => (
                  <th key={b} className="table-th text-right">
                    {b === "CURRENT" ? "Current" : `${b} days`}
                  </th>
                ))}
                <th className="table-th text-right">Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.parties.map((p) => (
                <tr key={p.partyId}>
                  <td className="table-td">
                    {p.name} <span className="text-xs text-slate-400">({p.code})</span>
                  </td>
                  {BUCKETS.map((b) => (
                    <td key={b} className={`table-td text-right ${b !== "CURRENT" && Number(p.buckets[b] ?? 0) > 0 ? "text-red-700" : ""}`}>
                      {Number(p.buckets[b] ?? 0) ? money(p.buckets[b]) : "-"}
                    </td>
                  ))}
                  <td className="table-td text-right font-semibold">{money(p.total)}</td>
                </tr>
              ))}
              {data.parties.length === 0 ? (
                <tr>
                  <td className="table-td text-center text-slate-400" colSpan={7}>
                    Nothing outstanding
                  </td>
                </tr>
              ) : null}
            </tbody>
            <tfoot className="bg-slate-50 font-medium">
              <tr>
                <td className="table-td">Total</td>
                {BUCKETS.map((b) => (
                  <td key={b} className="table-td text-right">
                    {money(data.totals[b] ?? "0")}
                  </td>
                ))}
                <td className="table-td text-right">{money(data.grandTotal)}</td>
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

function ReconciliationTab() {
  const [data, setData] = useState<Record<string, ReconBlock> | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<Record<string, ReconBlock>>("/api/finance/reconciliation")
      .then(setData)
      .catch((e: Error) => setError(e.message));
  }, []);
  const rows: [string, keyof ReconBlock, string][] = [
    ["ar", "openItems", "Accounts Receivable 1200"],
    ["ap", "openItems", "Accounts Payable 2110"],
    ["technicianPayable", "openItems", "Technician payables"],
    ["clearing", "expected", "Technician cash clearing 1150"],
    ["customerAdvances", "outstanding", "Customer advances 2300"],
  ];
  return (
    <div>
      {error ? <ErrorBanner error={error} /> : null}
      {data ? (
        <div className="card overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200">
            <thead className="bg-slate-50">
              <tr>
                <th className="table-th">Control account</th>
                <th className="table-th text-right">GL balance</th>
                <th className="table-th text-right">Sub-ledger</th>
                <th className="table-th">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map(([k, f, label]) => {
                const r = data[k];
                if (!r) return null;
                return (
                  <tr key={k}>
                    <td className="table-td">{label}</td>
                    <td className="table-td text-right font-mono">{money(r.control)}</td>
                    <td className="table-td text-right font-mono">{money((r[f] as string) ?? "0")}</td>
                    <td className="table-td">{r.reconciled ? <span className="badge bg-emerald-100 text-emerald-700">Reconciled</span> : <span className="badge bg-red-100 text-red-700">Difference</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : !error ? (
        <Spinner />
      ) : null}
    </div>
  );
}

function StatementsTab() {
  const customers = useOptions("/api/customers?limit=200");
  const suppliers = useOptions("/api/suppliers?limit=200");
  const [kind, setKind] = useState<"customer" | "supplier">("customer");
  const [id, setId] = useState("");
  const [data, setData] = useState<{ lines: StatementLine[]; closing: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setId("");
    setData(null);
  }, [kind]);
  useEffect(() => {
    if (!id) return;
    api<{ lines: StatementLine[]; closing: string }>(`/api/finance/statements/${kind}/${id}`)
      .then(setData)
      .catch((e: Error) => setError(e.message));
  }, [kind, id]);
  const list = kind === "customer" ? customers : suppliers;
  return (
    <div>
      <div className="mb-4 flex flex-wrap gap-2">
        <select className="input max-w-40" value={kind} onChange={(e) => setKind(e.target.value as "customer" | "supplier")}>
          <option value="customer">Customer</option>
          <option value="supplier">Supplier</option>
        </select>
        <select className="input max-w-72" value={id} onChange={(e) => setId(e.target.value)}>
          <option value="">Select {kind}...</option>
          {list.map((c) => (
            <option key={c.id} value={c.id}>
              {customerOptionLabel(c)}
            </option>
          ))}
        </select>
      </div>
      {error ? <ErrorBanner error={error} /> : null}
      {!id ? <p className="text-sm text-slate-500">Pick a {kind} to see every bill / invoice, payment / receipt and credit note with a running balance.</p> : data ? (
        <div className="card overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200">
            <thead className="bg-slate-50">
              <tr>
                <th className="table-th">Date</th>
                <th className="table-th">Type</th>
                <th className="table-th">Reference</th>
                <th className="table-th">Description</th>
                <th className="table-th text-right">Debit</th>
                <th className="table-th text-right">Credit</th>
                <th className="table-th text-right">Balance</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.lines.map((l, i) => (
                <tr key={i}>
                  <td className="table-td text-slate-600">{fmtDate(l.date)}</td>
                  <td className="table-td text-xs">{l.type.replace(/_/g, " ").toLowerCase()}</td>
                  <td className="table-td font-mono text-xs">{l.reference ?? "-"}</td>
                  <td className="table-td">{l.description}</td>
                  <td className="table-td text-right">{Number(l.debit) ? money(l.debit) : "-"}</td>
                  <td className="table-td text-right">{Number(l.credit) ? money(l.credit) : "-"}</td>
                  <td className="table-td text-right font-medium">{money(l.balance)}</td>
                </tr>
              ))}
              {data.lines.length === 0 ? (
                <tr>
                  <td className="table-td text-center text-slate-400" colSpan={7}>
                    No activity
                  </td>
                </tr>
              ) : null}
            </tbody>
            <tfoot className="bg-slate-50 font-medium">
              <tr>
                <td className="table-td" colSpan={6}>
                  Closing balance
                </td>
                <td className="table-td text-right">{money(data.closing)}</td>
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

function SettingsTab() {
  const { hasPermission } = useAuth();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<Record<string, unknown>>("/api/finance/settings")
      .then((s) => setText(JSON.stringify(s, null, 2)))
      .catch((e: Error) => setError(e.message));
  }, []);
  const save = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const body = JSON.parse(text) as unknown;
      const saved = await api<Record<string, unknown>>("/api/finance/settings", { method: "PUT", body: JSON.stringify(body) });
      setText(JSON.stringify(saved, null, 2));
      setNotice("Finance settings saved.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="max-w-3xl">
      <p className="mb-2 text-sm text-slate-600">Approval thresholds, default due days, attachment requirements and control account codes. Edit the JSON and save - values are validated server-side.</p>
      {error ? <ErrorBanner error={error} /> : null}
      {notice ? <div className="mb-3 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{notice}</div> : null}
      <textarea className="input font-mono text-xs" rows={22} value={text} onChange={(e) => setText(e.target.value)} disabled={!hasPermission("finance.settings.manage")} />
      {hasPermission("finance.settings.manage") ? (
        <div className="mt-3 flex justify-end">
          <button className="btn-primary" disabled={busy} onClick={save}>
            {busy ? "Saving..." : "Save settings"}
          </button>
        </div>
      ) : null}
    </div>
  );
}
