// PART 05 Module B: Create manual journal entry - dynamic balanced lines
// (postable, non-control, ACTIVE accounts only), live totals with an
// unbalanced indicator, dimension selects per line. Money is sent as
// decimal STRINGS; "Save as Draft" and "Post journal" (confirm) both hit
// POST /api/accounting/journal-entries with post=false/true.
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ConfirmDialog, ErrorBanner, Field, Spinner } from "../../components/ui";
import { PageHeader, useCatalog } from "../../components/master";
import { fmtAmount } from "../../components/commercial";

interface GLOption {
  id: string;
  code: string;
  nameEn: string;
  isPostable: boolean;
  isControl: boolean;
  status: string;
}

interface Customer {
  id: string;
  code: string;
  firstName: string | null;
  lastName: string | null;
  companyName: string | null;
}
interface Technician {
  id: string;
  code: string;
  fullName: string;
  status: string;
}
interface Category {
  id: string;
  nameEn: string;
}
interface Property {
  id: string;
  code: string;
  name: string;
}

interface LineDraft {
  key: number;
  accountCode: string;
  side: "DEBIT" | "CREDIT";
  amount: string;
  description: string;
  customerId: string;
  technicianId: string;
  serviceCategoryId: string;
  propertyId: string;
}

const customerLabel = (c: { firstName: string | null; lastName: string | null; companyName: string | null }) =>
  c.companyName ?? `${c.firstName ?? ""} ${c.lastName ?? ""}`.trim();

const today = () => new Date().toISOString().slice(0, 10);

const emptyLine = (key: number): LineDraft => ({
  key,
  accountCode: "",
  side: "DEBIT",
  amount: "",
  description: "",
  customerId: "",
  technicianId: "",
  serviceCategoryId: "",
  propertyId: "",
});

let lineSeq = 1;

export default function JournalFormPage() {
  const navigate = useNavigate();
  const { hasPermission } = useAuth();
  const canPost = hasPermission("accounting.journal.post");

  const [accounts, setAccounts] = useState<GLOption[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api<GLOption[]>("/api/accounting/accounts")
      .then((rows) => live && setAccounts(rows))
      .catch((e) => live && setLoadError((e as Error).message));
    return () => {
      live = false;
    };
  }, []);

  // manual journals: only postable, non-control, ACTIVE accounts
  const postableAccounts = useMemo(
    () => (accounts ?? []).filter((a) => a.isPostable && !a.isControl && a.status === "ACTIVE"),
    [accounts]
  );

  const customers = useCatalog<Customer>("/api/customers?limit=100");
  const technicians = useCatalog<Technician>("/api/technicians?limit=100");
  const categories = useCatalog<Category>("/api/services/categories?limit=100");
  const properties = useCatalog<Property>("/api/properties?limit=100");

  const [description, setDescription] = useState("");
  const [entryDate, setEntryDate] = useState(today());
  const [currency, setCurrency] = useState("EGP");
  const [exchangeRate, setExchangeRate] = useState("");
  const [sourceNote, setSourceNote] = useState("");
  const [lines, setLines] = useState<LineDraft[]>([emptyLine(lineSeq++), emptyLine(lineSeq++)]);

  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [postConfirm, setPostConfirm] = useState(false);

  const totalDebit = useMemo(
    () => lines.reduce((sum, l) => sum + (Number(l.amount) || 0) * (l.side === "DEBIT" ? 1 : 0), 0),
    [lines]
  );
  const totalCredit = useMemo(
    () => lines.reduce((sum, l) => sum + (Number(l.amount) || 0) * (l.side === "CREDIT" ? 1 : 0), 0),
    [lines]
  );
  const balanced = Math.abs(totalDebit - totalCredit) < 0.005;
  const validLines = lines.filter((l) => l.accountCode && Number(l.amount) > 0);

  const setLine = (key: number, patch: Partial<LineDraft>) =>
    setLines((rows) => rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const addLine = () => setLines((rows) => [...rows, emptyLine(lineSeq++)]);
  const removeLine = (key: number) =>
    setLines((rows) => (rows.length > 2 ? rows.filter((r) => r.key !== key) : rows));

  const payload = () => ({
    description,
    entryDate: new Date(`${entryDate}T00:00:00Z`).toISOString(),
    currency,
    ...(currency !== "EGP" && exchangeRate ? { exchangeRate } : {}),
    ...(sourceNote ? { sourceNote } : {}),
    lines: validLines.map((l) => ({
      accountCode: l.accountCode,
      debit: l.side === "DEBIT" ? Number(l.amount).toFixed(2) : "0",
      credit: l.side === "CREDIT" ? Number(l.amount).toFixed(2) : "0",
      ...(l.description ? { description: l.description } : {}),
      ...(l.customerId ? { customerId: l.customerId } : {}),
      ...(l.technicianId ? { technicianId: l.technicianId } : {}),
      ...(l.serviceCategoryId ? { serviceCategoryId: l.serviceCategoryId } : {}),
      ...(l.propertyId ? { propertyId: l.propertyId } : {}),
    })),
  });

  const save = async (post: boolean) => {
    setError(null);
    setBusy(true);
    try {
      const created = await api<{ id: string; entryNumber: string; status: string }>("/api/accounting/journal-entries", {
        method: "POST",
        body: JSON.stringify({ ...payload(), post }),
      });
      navigate(`/accounting/journal-entries/${created.id}`);
    } catch (err) {
      setError((err as Error).message);
      setPostConfirm(false);
    } finally {
      setBusy(false);
    }
  };

  if (!accounts) {
    return (
      <div>
        <PageHeader title="New journal entry" subtitle="Loading accounts…" />
        {loadError ? <ErrorBanner error={loadError} /> : <Spinner />}
      </div>
    );
  }

  const canSubmit = description.trim().length >= 3 && validLines.length >= 2 && balanced && entryDate !== "";

  return (
    <div className="space-y-6">
      <PageHeader title="New journal entry" subtitle="Manual entry - control accounts are not allowed; totals must balance">
        <Link to="/accounting/journal-entries" className="btn-secondary">← Back to list</Link>
      </PageHeader>

      {error ? <ErrorBanner error={error} /> : null}

      <div className="card space-y-4 p-4">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="sm:col-span-2">
            <Field label="Description" hint="3-200 characters">
              <input
                className="input"
                required
                minLength={3}
                maxLength={200}
                placeholder="e.g. Office supplies purchase"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </Field>
          </div>
          <Field label="Entry date">
            <input className="input" type="date" required value={entryDate} onChange={(e) => setEntryDate(e.target.value)} />
          </Field>
          <Field label="Currency">
            <input
              className="input"
              maxLength={3}
              required
              value={currency}
              onChange={(e) => setCurrency(e.target.value.toUpperCase())}
            />
          </Field>
          {currency !== "EGP" ? (
            <Field label="Exchange rate to EGP" hint="Leave empty to resolve from the FX table">
              <input
                className="input"
                inputMode="decimal"
                placeholder="e.g. 48.5"
                value={exchangeRate}
                onChange={(e) => setExchangeRate(e.target.value)}
              />
            </Field>
          ) : null}
          <Field label="Source note (optional)">
            <input className="input" maxLength={300} value={sourceNote} onChange={(e) => setSourceNote(e.target.value)} />
          </Field>
        </div>
      </div>

      <div className="card overflow-x-auto">
        <table className="min-w-full divide-y divide-slate-200">
          <thead className="bg-slate-50">
            <tr>
              <th className="table-th">Account</th>
              <th className="table-th">Side</th>
              <th className="table-th text-right">Amount ({currency})</th>
              <th className="table-th">Line description</th>
              <th className="table-th">Customer</th>
              <th className="table-th">Technician</th>
              <th className="table-th">Service category</th>
              <th className="table-th">Property</th>
              <th className="table-th" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {lines.map((l) => (
              <tr key={l.key}>
                <td className="table-td min-w-56">
                  <select className="input" value={l.accountCode} onChange={(e) => setLine(l.key, { accountCode: e.target.value })}>
                    <option value="">Select an account…</option>
                    {postableAccounts.map((a) => (
                      <option key={a.id} value={a.code}>
                        {a.code} — {a.nameEn}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="table-td">
                  <div className="flex overflow-hidden rounded-md border border-slate-300 text-xs">
                    <button
                      type="button"
                      className={`px-2 py-1.5 font-medium ${l.side === "DEBIT" ? "bg-blue-700 text-white" : "bg-white text-slate-500"}`}
                      onClick={() => setLine(l.key, { side: "DEBIT" })}
                    >
                      Dr
                    </button>
                    <button
                      type="button"
                      className={`px-2 py-1.5 font-medium ${l.side === "CREDIT" ? "bg-blue-700 text-white" : "bg-white text-slate-500"}`}
                      onClick={() => setLine(l.key, { side: "CREDIT" })}
                    >
                      Cr
                    </button>
                  </div>
                </td>
                <td className="table-td min-w-32">
                  <input
                    className="input text-right"
                    inputMode="decimal"
                    min="0"
                    step="0.01"
                    placeholder="0.00"
                    value={l.amount}
                    onChange={(e) => setLine(l.key, { amount: e.target.value })}
                  />
                </td>
                <td className="table-td min-w-48">
                  <input
                    className="input"
                    maxLength={200}
                    placeholder="Optional"
                    value={l.description}
                    onChange={(e) => setLine(l.key, { description: e.target.value })}
                  />
                </td>
                <td className="table-td min-w-40">
                  <select className="input" value={l.customerId} onChange={(e) => setLine(l.key, { customerId: e.target.value })}>
                    <option value="">—</option>
                    {customers.map((c) => (
                      <option key={c.id} value={c.id}>{customerLabel(c)}</option>
                    ))}
                  </select>
                </td>
                <td className="table-td min-w-40">
                  <select className="input" value={l.technicianId} onChange={(e) => setLine(l.key, { technicianId: e.target.value })}>
                    <option value="">—</option>
                    {technicians.map((t) => (
                      <option key={t.id} value={t.id}>{t.fullName}</option>
                    ))}
                  </select>
                </td>
                <td className="table-td min-w-40">
                  <select
                    className="input"
                    value={l.serviceCategoryId}
                    onChange={(e) => setLine(l.key, { serviceCategoryId: e.target.value })}
                  >
                    <option value="">—</option>
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>{c.nameEn}</option>
                    ))}
                  </select>
                </td>
                <td className="table-td min-w-40">
                  <select className="input" value={l.propertyId} onChange={(e) => setLine(l.key, { propertyId: e.target.value })}>
                    <option value="">—</option>
                    {properties.map((p) => (
                      <option key={p.id} value={p.id}>{p.name} ({p.code})</option>
                    ))}
                  </select>
                </td>
                <td className="table-td">
                  <button
                    type="button"
                    className="btn-secondary !px-2.5 !py-1 text-xs"
                    disabled={lines.length <= 2}
                    onClick={() => removeLine(l.key)}
                    title={lines.length <= 2 ? "At least two lines are required" : "Remove line"}
                  >
                    ✕
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot className="border-t border-slate-200 bg-slate-50">
            <tr>
              <td className="table-td text-xs font-semibold uppercase tracking-wider text-slate-400" colSpan={2}>
                Live totals
              </td>
              <td className="table-td text-right">
                <div className="text-sm font-semibold text-slate-700">Dr {fmtAmount(totalDebit.toFixed(2), "")}</div>
                <div className="text-sm font-semibold text-slate-700">Cr {fmtAmount(totalCredit.toFixed(2), "")}</div>
              </td>
              <td className="table-td" colSpan={5}>
                {balanced ? (
                  <span className="badge bg-emerald-100 text-emerald-700">Balanced</span>
                ) : (
                  <span className="badge bg-red-100 text-red-700">Unbalanced</span>
                )}
                <span className="ml-2 text-xs text-slate-400">
                  Difference {fmtAmount(Math.abs(totalDebit - totalCredit).toFixed(2), currency)}
                </span>
              </td>
              <td className="table-td" />
            </tr>
          </tfoot>
        </table>
        <div className="flex items-center justify-between gap-2 border-t border-slate-200 px-4 py-3">
          <button type="button" className="btn-secondary !px-2.5 !py-1.5 text-xs" onClick={addLine}>
            + Add line
          </button>
          <div className="flex gap-2">
            <button
              type="button"
              className="btn-secondary"
              disabled={!canSubmit || busy}
              onClick={() => save(false)}
            >
              {busy ? "Saving…" : "Save as draft"}
            </button>
            {canPost ? (
              <button type="button" className="btn-primary" disabled={!canSubmit || busy} onClick={() => setPostConfirm(true)}>
                Post journal
              </button>
            ) : null}
          </div>
        </div>
        {validLines.length < 2 ? (
          <p className="px-4 pb-3 text-xs text-slate-400">At least two lines with an account and a non-zero amount are required.</p>
        ) : null}
      </div>

      {postConfirm ? (
        <ConfirmDialog
          title="Post this journal entry?"
          message={`The entry (${validLines.length} lines, ${fmtAmount(totalDebit.toFixed(2), currency)} per side) is validated and posted permanently. Posted entries are immutable - reverse instead of editing.`}
          confirmLabel="Post journal"
          onConfirm={() => save(true)}
          onCancel={() => setPostConfirm(false)}
          busy={busy}
        />
      ) : null}
    </div>
  );
}
