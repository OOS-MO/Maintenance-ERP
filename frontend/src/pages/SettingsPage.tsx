import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { api, uploadFile } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { ErrorBanner, Spinner, SuccessBanner } from "../components/ui";

type Module = "company" | "branding" | "currency" | "tax" | "payments" | "auth";
type Settings = Record<string, Record<string, unknown>>;

interface Sequence {
  docType: string;
  prefix: string;
  padding: number;
  resetPolicy: "NEVER" | "YEARLY" | "MONTHLY";
  nextNumber: number;
  lastResetPeriod: string | null;
}

const TABS = [
  { id: "company", label: "Company" },
  { id: "security", label: "Security" },
  { id: "numbering", label: "Document Numbering" },
  { id: "financial", label: "Financial" },
] as const;

export default function SettingsPage() {
  const { hasPermission } = useAuth();
  const canManage = hasPermission("settings.manage");
  const [settings, setSettings] = useState<Settings | null>(null);
  const [sequences, setSequences] = useState<Sequence[] | null>(null);
  const [tab, setTab] = useState<(typeof TABS)[number]["id"]>("company");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setSettings(await api<Settings>("/api/settings"));
      const seqs = await api<{ items: Sequence[] }>("/api/numbering/sequences");
      setSequences(seqs.items);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const saveModule = async (module: Module, values: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/settings/${module}`, { method: "PUT", body: JSON.stringify(values) });
      setNotice("Settings saved.");
      await load();
      setTimeout(() => setNotice(null), 3000);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const saveSequence = async (seq: Sequence) => {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/numbering/sequences/${seq.docType}`, {
        method: "PUT",
        body: JSON.stringify({ prefix: seq.prefix, padding: seq.padding, resetPolicy: seq.resetPolicy }),
      });
      setNotice(`Sequence ${seq.docType} saved.`);
      await load();
      setTimeout(() => setNotice(null), 3000);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!settings || !sequences) return <Spinner label="Loading settings…" />;

  return (
    <div>
      <div className="mb-6">
        <h1 className="text-xl font-semibold text-slate-800">Settings</h1>
        <p className="text-sm text-slate-500">Centralized configuration. Every value is persisted in the database.</p>
      </div>

      {!canManage ? (
        <div className="mb-4 rounded-md border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-800">
          You have read-only access to settings (missing the <code>settings.manage</code> permission).
        </div>
      ) : null}

      <ErrorBanner error={error} />
      {notice ? <SuccessBanner>{notice}</SuccessBanner> : null}

      <div className="mb-4 flex gap-1 border-b border-slate-200">
        {TABS.map((t) => (
          <button
            key={t.id}
            className={`-mb-px border-b-2 px-4 py-2 text-sm font-medium transition ${
              tab === t.id ? "border-blue-700 text-blue-700" : "border-transparent text-slate-500 hover:text-slate-700"
            }`}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "company" ? (
        <CompanyTab settings={settings} canManage={canManage} busy={busy} onSave={(v) => saveModule("company", v)} onLogoSaved={load} />
      ) : null}
      {tab === "security" ? <SecurityTab settings={settings} canManage={canManage} busy={busy} onSave={(v) => saveModule("auth", v)} /> : null}
      {tab === "numbering" ? <NumberingTab sequences={sequences} canManage={canManage} busy={busy} onSave={saveSequence} /> : null}
      {tab === "financial" ? (
        <FinancialTab settings={settings} canManage={canManage} busy={busy} onSave={(m, v) => saveModule(m, v)} />
      ) : null}
    </div>
  );
}

// ---------------- Company ----------------
function CompanyTab({
  settings,
  canManage,
  busy,
  onSave,
  onLogoSaved,
}: {
  settings: Settings;
  canManage: boolean;
  busy: boolean;
  onSave: (v: Record<string, unknown>) => void;
  onLogoSaved: () => void;
}) {
  const company = settings.company ?? {};
  const [form, setForm] = useState<Record<string, string>>({
    companyName: String(company.companyName ?? ""),
    companyNameAr: String(company.companyNameAr ?? ""),
    legalName: String(company.legalName ?? ""),
    legalNameAr: String(company.legalNameAr ?? ""),
    taxNumber: String(company.taxNumber ?? ""),
    phone: String(company.phone ?? ""),
    email: String(company.email ?? ""),
    address: String(company.address ?? ""),
    addressAr: String(company.addressAr ?? ""),
  });
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const logoUrl = String(company.logoUrl ?? "");

  const set = (k: string) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const uploadLogo = async (file: File) => {
    setUploading(true);
    setUploadError(null);
    try {
      const uploaded = await uploadFile(file);
      await api("/api/settings/company", { method: "PUT", body: JSON.stringify({ ...form, logoUrl: uploaded.url }) });
      onLogoSaved();
    } catch (e) {
      setUploadError((e as Error).message);
    } finally {
      setUploading(false);
    }
  };

  return (
    <form
      className="card max-w-3xl p-6"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onSave(form);
      }}
    >
      <div className="mb-4 flex items-center gap-4">
        {logoUrl ? <img src={logoUrl} alt="Company logo" className="h-16 w-16 rounded border border-slate-200 object-contain p-1" /> : null}
        <div>
          <span className="label">Company logo</span>
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/svg+xml,image/webp"
            className="text-sm"
            disabled={!canManage || uploading}
            onChange={(e) => e.target.files?.[0] && uploadLogo(e.target.files[0])}
          />
          <p className="mt-1 text-xs text-slate-400">PNG, JPEG, SVG or WebP · max 2 MB</p>
          {uploadError ? <p className="mt-1 text-xs text-red-600">{uploadError}</p> : null}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className="label">Company name (EN)</label>
          <input className="input" required disabled={!canManage} value={form.companyName} onChange={set("companyName")} />
        </div>
        <div>
          <label className="label">Company name (AR)</label>
          <input className="input" dir="rtl" disabled={!canManage} value={form.companyNameAr} onChange={set("companyNameAr")} />
        </div>
        <div>
          <label className="label">Legal name (EN)</label>
          <input className="input" disabled={!canManage} value={form.legalName} onChange={set("legalName")} />
        </div>
        <div>
          <label className="label">Legal name (AR)</label>
          <input className="input" dir="rtl" disabled={!canManage} value={form.legalNameAr} onChange={set("legalNameAr")} />
        </div>
        <div>
          <label className="label">Tax number</label>
          <input className="input" disabled={!canManage} value={form.taxNumber} onChange={set("taxNumber")} />
        </div>
        <div>
          <label className="label">Phone</label>
          <input className="input" disabled={!canManage} value={form.phone} onChange={set("phone")} />
        </div>
        <div>
          <label className="label">Email</label>
          <input className="input" type="email" disabled={!canManage} value={form.email} onChange={set("email")} />
        </div>
        <div>
          <label className="label">Address (EN)</label>
          <input className="input" disabled={!canManage} value={form.address} onChange={set("address")} />
        </div>
        <div className="col-span-2">
          <label className="label">Address (AR)</label>
          <input className="input" dir="rtl" disabled={!canManage} value={form.addressAr} onChange={set("addressAr")} />
        </div>
      </div>

      <div className="mt-6 flex justify-end">
        <button type="submit" className="btn-primary" disabled={!canManage || busy}>
          {busy ? "Saving…" : "Save company settings"}
        </button>
      </div>
    </form>
  );
}

// ---------------- Security ----------------
function SecurityTab({ settings, canManage, busy, onSave }: { settings: Settings; canManage: boolean; busy: boolean; onSave: (v: Record<string, unknown>) => void }) {
  const auth = settings.auth ?? {};
  const [form, setForm] = useState({
    accessTokenTtlMinutes: Number(auth.accessTokenTtlMinutes ?? 15),
    refreshTokenTtlDays: Number(auth.refreshTokenTtlDays ?? 7),
    passwordMinLength: Number(auth.passwordMinLength ?? 8),
    passwordRequireUpperLowerDigit: Boolean(auth.passwordRequireUpperLowerDigit ?? true),
    maxFailedLogins: Number(auth.maxFailedLogins ?? 5),
    lockoutMinutes: Number(auth.lockoutMinutes ?? 15),
  });

  return (
    <form
      className="card max-w-2xl p-6"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onSave(form);
      }}
    >
      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className="label">Access token TTL (minutes)</label>
          <input className="input" type="number" min={5} max={240} disabled={!canManage} value={form.accessTokenTtlMinutes} onChange={(e) => setForm({ ...form, accessTokenTtlMinutes: Number(e.target.value) })} />
        </div>
        <div>
          <label className="label">Refresh token TTL (days)</label>
          <input className="input" type="number" min={1} max={90} disabled={!canManage} value={form.refreshTokenTtlDays} onChange={(e) => setForm({ ...form, refreshTokenTtlDays: Number(e.target.value) })} />
        </div>
        <div>
          <label className="label">Password minimum length</label>
          <input className="input" type="number" min={6} max={64} disabled={!canManage} value={form.passwordMinLength} onChange={(e) => setForm({ ...form, passwordMinLength: Number(e.target.value) })} />
        </div>
        <div>
          <label className="label">Require upper/lower/digit in passwords</label>
          <label className="flex h-[38px] items-center gap-2 text-sm">
            <input type="checkbox" disabled={!canManage} checked={form.passwordRequireUpperLowerDigit} onChange={(e) => setForm({ ...form, passwordRequireUpperLowerDigit: e.target.checked })} />
            Enforce complexity
          </label>
        </div>
        <div>
          <label className="label">Max failed logins before lockout</label>
          <input className="input" type="number" min={1} max={20} disabled={!canManage} value={form.maxFailedLogins} onChange={(e) => setForm({ ...form, maxFailedLogins: Number(e.target.value) })} />
        </div>
        <div>
          <label className="label">Lockout duration (minutes)</label>
          <input className="input" type="number" min={1} max={1440} disabled={!canManage} value={form.lockoutMinutes} onChange={(e) => setForm({ ...form, lockoutMinutes: Number(e.target.value) })} />
        </div>
      </div>
      <p className="mt-4 text-xs text-slate-400">
        Changes apply immediately to new logins. Rate limiting is enforced per IP on the login endpoint.
      </p>
      <div className="mt-6 flex justify-end">
        <button type="submit" className="btn-primary" disabled={!canManage || busy}>
          {busy ? "Saving…" : "Save security settings"}
        </button>
      </div>
    </form>
  );
}

// ---------------- Numbering ----------------
function NumberingTab({ sequences, canManage, busy, onSave }: { sequences: Sequence[]; canManage: boolean; busy: boolean; onSave: (s: Sequence) => void }) {
  const [drafts, setDrafts] = useState<Record<string, Sequence>>(Object.fromEntries(sequences.map((s) => [s.docType, s])));
  const patch = (docType: string, patchValue: Partial<Sequence>) =>
    setDrafts((d) => ({ ...d, [docType]: { ...d[docType], ...patchValue } }));

  return (
    <div className="card max-w-4xl overflow-hidden">
      <div className="border-b border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-500">
        Number format: <code className="font-mono">PREFIX-000NN</code> · allocation is atomic and gap-free; numbers never repeat within a reset period.
      </div>
      <table className="w-full">
        <thead className="bg-slate-50">
          <tr>
            <th className="table-th">Document</th>
            <th className="table-th">Prefix</th>
            <th className="table-th">Padding</th>
            <th className="table-th">Reset</th>
            <th className="table-th">Next number</th>
            <th className="table-th text-right">Action</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {sequences.map((seq) => {
            const d = drafts[seq.docType] ?? seq;
            return (
              <tr key={seq.docType}>
                <td className="table-td font-mono text-xs font-medium">{seq.docType}</td>
                <td className="table-td">
                  <input className="input max-w-24 !py-1" disabled={!canManage} value={d.prefix} onChange={(e) => patch(seq.docType, { prefix: e.target.value.toUpperCase() })} />
                </td>
                <td className="table-td">
                  <input className="input max-w-20 !py-1" type="number" min={3} max={10} disabled={!canManage} value={d.padding} onChange={(e) => patch(seq.docType, { padding: Number(e.target.value) })} />
                </td>
                <td className="table-td">
                  <select className="input max-w-32 !py-1" disabled={!canManage} value={d.resetPolicy} onChange={(e) => patch(seq.docType, { resetPolicy: e.target.value as Sequence["resetPolicy"] })}>
                    <option value="NEVER">Never</option>
                    <option value="YEARLY">Yearly</option>
                    <option value="MONTHLY">Monthly</option>
                  </select>
                </td>
                <td className="table-td text-slate-500">
                  <code className="font-mono text-xs">{d.prefix}-{String(seq.nextNumber).padStart(d.padding, "0")}</code>
                </td>
                <td className="table-td text-right">
                  <button className="btn-primary !px-3 !py-1 text-xs" disabled={!canManage || busy} onClick={() => onSave(d)}>
                    Save
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// ---------------- Financial (currency, tax, payments) ----------------
function FinancialTab({
  settings,
  canManage,
  busy,
  onSave,
}: {
  settings: Settings;
  canManage: boolean;
  busy: boolean;
  onSave: (module: "currency" | "tax" | "payments", v: Record<string, unknown>) => void;
}) {
  const currency = settings.currency ?? {};
  const tax = settings.tax ?? {};
  const payments = settings.payments ?? {};
  const [baseCurrency, setBaseCurrency] = useState(String(currency.baseCurrency ?? "EGP"));
  const [currenciesCsv, setCurrenciesCsv] = useState((currency.enabledCurrencies as string[] | undefined ?? ["EGP"]).join(", "));
  const [vatRate, setVatRate] = useState(Number(tax.defaultVatRate ?? 14));
  const [methods, setMethods] = useState<{ id: string; name: string; accountInfo: string; instructions: string }[]>(
    ((payments.methods as { id: string; name: string; accountInfo?: string; instructions?: string }[] | undefined) ?? []).map((m) => ({
      id: m.id,
      name: m.name,
      accountInfo: m.accountInfo ?? "",
      instructions: m.instructions ?? "",
    }))
  );

  return (
    <div className="max-w-3xl space-y-6">
      <form
        className="card p-6"
        onSubmit={(e) => {
          e.preventDefault();
          onSave("currency", {
            baseCurrency,
            enabledCurrencies: currenciesCsv.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean),
          });
        }}
      >
        <h2 className="mb-4 text-sm font-semibold text-slate-700">Currency</h2>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="label">Base currency</label>
            <select className="input" disabled={!canManage} value={baseCurrency} onChange={(e) => setBaseCurrency(e.target.value)}>
              {currenciesCsv.split(",").map((c) => c.trim().toUpperCase()).filter(Boolean).map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
            <p className="mt-1 text-xs text-slate-400">The base currency is EGP per business mandate.</p>
          </div>
          <div>
            <label className="label">Enabled currencies</label>
            <input className="input" disabled={!canManage} value={currenciesCsv} onChange={(e) => setCurrenciesCsv(e.target.value)} />
            <p className="mt-1 text-xs text-slate-400">Comma-separated ISO codes, e.g. EGP, USD, EUR</p>
          </div>
        </div>
        <div className="mt-4 flex justify-end">
          <button type="submit" className="btn-primary" disabled={!canManage || busy}>
            Save currencies
          </button>
        </div>
      </form>

      <form
        className="card p-6"
        onSubmit={(e) => {
          e.preventDefault();
          onSave("tax", { defaultVatRate: vatRate });
        }}
      >
        <h2 className="mb-4 text-sm font-semibold text-slate-700">Tax</h2>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="label">Default VAT rate (%)</label>
            <input className="input" type="number" min={0} max={100} step={0.5} disabled={!canManage} value={vatRate} onChange={(e) => setVatRate(Number(e.target.value))} />
            <p className="mt-1 text-xs text-slate-400">Configurable default; actual rates are set per transaction in the Accounting PART.</p>
          </div>
        </div>
        <div className="mt-4 flex justify-end">
          <button type="submit" className="btn-primary" disabled={!canManage || busy}>
            Save tax settings
          </button>
        </div>
      </form>

      <form
        className="card p-6"
        onSubmit={(e) => {
          e.preventDefault();
          onSave("payments", { methods: methods.map((m) => ({ ...m, accountInfo: m.accountInfo ?? "", instructions: m.instructions ?? "" })) });
        }}
      >
        <h2 className="mb-4 text-sm font-semibold text-slate-700">Payment methods</h2>
        <div className="space-y-3">
          {methods.map((m, i) => (
            <div key={m.id} className="grid grid-cols-12 items-end gap-3 rounded-md border border-slate-100 p-3">
              <div className="col-span-4">
                <label className="label">Name</label>
                <input className="input !py-1.5" disabled={!canManage} value={m.name} onChange={(e) => setMethods(methods.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
              </div>
              <div className="col-span-4">
                <label className="label">Account info</label>
                <input className="input !py-1.5" disabled={!canManage} value={m.accountInfo ?? ""} onChange={(e) => setMethods(methods.map((x, j) => (j === i ? { ...x, accountInfo: e.target.value } : x)))} />
              </div>
              <div className="col-span-3">
                <label className="label">Instructions</label>
                <input className="input !py-1.5" disabled={!canManage} value={m.instructions ?? ""} onChange={(e) => setMethods(methods.map((x, j) => (j === i ? { ...x, instructions: e.target.value } : x)))} />
              </div>
              <button
                type="button"
                className="col-span-1 btn-danger !px-2 !py-1.5 text-xs"
                disabled={!canManage}
                onClick={() => setMethods(methods.filter((_, j) => j !== i))}
              >
                ✕
              </button>
            </div>
          ))}
        </div>
        <button
          type="button"
          className="btn-secondary mt-3"
          disabled={!canManage}
          onClick={() => setMethods([...methods, { id: `method-${Date.now()}`, name: "", accountInfo: "", instructions: "" }])}
        >
          + Add method
        </button>
        <div className="mt-4 flex justify-end">
          <button type="submit" className="btn-primary" disabled={!canManage || busy}>
            Save payment methods
          </button>
        </div>
      </form>
    </div>
  );
}
