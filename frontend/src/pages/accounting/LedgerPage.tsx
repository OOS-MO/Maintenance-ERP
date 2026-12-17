// PART 05 Module D: General ledger - account statement with opening
// balance, movements with running balance and closing balance. Every
// movement links to its journal entry detail.
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import { api } from "../../api/client";
import { ErrorBanner, Field, Spinner } from "../../components/ui";
import { EmptyRow, PageHeader, fmtDate, humanize } from "../../components/master";
import { fmtAmount } from "../../components/commercial";
import { SectionCard } from "../../components/ops";

interface AccountOption {
  id: string;
  code: string;
  nameEn: string;
  type: string;
  isControl: boolean;
  status: string;
}

interface LedgerMovement {
  lineId: string;
  entryId: string;
  entryNumber: string;
  entryDate: string;
  description: string;
  debit: string;
  credit: string;
  balance: string;
}

interface LedgerResponse {
  account: { id: string; code: string; nameEn: string; type: string; isControl: boolean };
  openingBalance: string;
  movements: LedgerMovement[];
  totalDebit: string;
  totalCredit: string;
  closingBalance: string;
}

export default function LedgerPage() {
  const [accounts, setAccounts] = useState<AccountOption[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [accountId, setAccountId] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [data, setData] = useState<LedgerResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let live = true;
    api<AccountOption[]>("/api/accounting/accounts")
      .then((rows) => live && setAccounts(rows))
      .catch((e) => live && setLoadError((e as Error).message));
    return () => {
      live = false;
    };
  }, []);

  const sortedAccounts = useMemo(() => (accounts ?? []).slice().sort((a, b) => a.code.localeCompare(b.code)), [accounts]);

  const load = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accountId) return;
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ accountId });
      if (from) params.set("from", from);
      if (to) params.set("to", to);
      const res = await api<LedgerResponse>(`/api/accounting/ledger?${params.toString()}`);
      setData(res);
    } catch (err) {
      setError((err as Error).message);
      setData(null);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader title="General Ledger" subtitle="Account statement - opening balance, movements and running balance in base currency" />

      {loadError ? <ErrorBanner error={loadError} /> : null}
      <ErrorBanner error={error} />

      <form className="card flex flex-wrap items-end gap-3 p-4" onSubmit={load}>
        <div className="min-w-64 flex-1">
          <Field label="Account">
            <select className="input" required value={accountId} onChange={(e) => setAccountId(e.target.value)}>
              <option value="">Select an account…</option>
              {sortedAccounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.code} — {a.nameEn} {a.isControl ? "(control)" : ""}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <div>
          <Field label="From">
            <input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </Field>
        </div>
        <div>
          <Field label="To">
            <input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </Field>
        </div>
        <button className="btn-primary" type="submit" disabled={loading}>
          {loading ? "Loading…" : "Show ledger"}
        </button>
      </form>

      {!accounts && !loadError ? <Spinner /> : null}

      {data ? (
        <>
          <div className="grid gap-6 lg:grid-cols-3">
            <SectionCard title="Account" subtitle={`${data.account.code} — ${data.account.nameEn}`}>
              <div className="flex items-center justify-between text-sm">
                <span className="text-slate-500">Type</span>
                <span className="font-medium text-slate-700">{humanize(data.account.type)}</span>
              </div>
            </SectionCard>
            <SectionCard title="Opening balance" subtitle={from ? `before ${fmtDate(from)}` : "all time"}>
              <div className="text-lg font-semibold text-slate-700">{fmtAmount(data.openingBalance, "EGP")}</div>
            </SectionCard>
            <SectionCard title="Closing balance" subtitle={to ? `through ${fmtDate(to)}` : "to date"}>
              <div className="text-lg font-semibold text-slate-700">{fmtAmount(data.closingBalance, "EGP")}</div>
            </SectionCard>
          </div>

          <div className="card overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200">
              <thead className="bg-slate-50">
                <tr>
                  <th className="table-th">Entry</th>
                  <th className="table-th">Date</th>
                  <th className="table-th">Description</th>
                  <th className="table-th text-right">Debit</th>
                  <th className="table-th text-right">Credit</th>
                  <th className="table-th text-right">Balance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.movements.map((m) => (
                  <tr key={m.lineId} className="hover:bg-slate-50">
                    <td className="table-td">
                      <Link className="font-mono text-xs font-medium text-blue-700 hover:underline" to={`/accounting/journal-entries/${m.entryId}`}>
                        {m.entryNumber}
                      </Link>
                    </td>
                    <td className="table-td whitespace-nowrap text-xs">{fmtDate(m.entryDate)}</td>
                    <td className="table-td max-w-96 truncate text-slate-600" title={m.description}>{m.description || "—"}</td>
                    <td className="table-td whitespace-nowrap text-right text-slate-700">
                      {Number(m.debit) !== 0 ? fmtAmount(m.debit, "") : "—"}
                    </td>
                    <td className="table-td whitespace-nowrap text-right text-slate-700">
                      {Number(m.credit) !== 0 ? fmtAmount(m.credit, "") : "—"}
                    </td>
                    <td className="table-td whitespace-nowrap text-right font-medium text-slate-700">{fmtAmount(m.balance, "")}</td>
                  </tr>
                ))}
                {data.movements.length === 0 ? <EmptyRow colSpan={6} label="No movements in this range" /> : null}
              </tbody>
              <tfoot className="border-t border-slate-200 bg-slate-50">
                <tr>
                  <td className="table-td text-xs font-semibold uppercase tracking-wider text-slate-400" colSpan={3}>
                    Totals
                  </td>
                  <td className="table-td whitespace-nowrap text-right font-semibold text-slate-700">{fmtAmount(data.totalDebit, "")}</td>
                  <td className="table-td whitespace-nowrap text-right font-semibold text-slate-700">{fmtAmount(data.totalCredit, "")}</td>
                  <td className="table-td whitespace-nowrap text-right text-xs font-semibold text-slate-500">
                    closing {fmtAmount(data.closingBalance, "")}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </>
      ) : null}
    </div>
  );
}
