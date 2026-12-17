import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { api, uploadFile, fetchStoredObjectUrl, fileContentId } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { ErrorBanner, Spinner, SuccessBanner } from "../components/ui";
import { useCatalog } from "../components/master";
import { PRIORITIES } from "../components/commercial";

type Module = "company" | "branding" | "currency" | "tax" | "payments" | "auth" | "pricing";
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
  { id: "pricing", label: "Pricing" },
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
      {tab === "pricing" ? <PricingTab canManage={canManage} busy={busy} onSave={(v) => saveModule("pricing", v)} /> : null}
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
  // T4: stored logos live behind the authenticated file endpoint;
  // render through a temporary object URL fetched with the Bearer token.
  const [logoObjectUrl, setLogoObjectUrl] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    let created: string | null = null;
    const id = fileContentId(logoUrl);
    if (!id) {
      setLogoObjectUrl(null);
      return;
    }
    fetchStoredObjectUrl(id)
      .then((u) => {
        created = u;
        if (live) setLogoObjectUrl(u);
      })
      .catch(() => live && setLogoObjectUrl(null));
    return () => {
      live = false;
      if (created) URL.revokeObjectURL(created);
    };
  }, [logoUrl]);

  const set = (k: string) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const uploadLogo = async (file: File) => {
    setUploading(true);
    setUploadError(null);
    try {
      const uploaded = await uploadFile(file);
      await api("/api/settings/company", { method: "PUT", body: JSON.stringify({ ...form, logoUrl: uploaded.contentPath }) });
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
        {logoObjectUrl || (logoUrl && !logoUrl.startsWith("/api/files/") && !logoUrl.startsWith("/uploads/") ? logoUrl : null) ? (
          <img src={logoObjectUrl ?? logoUrl} alt="Company logo" className="h-16 w-16 rounded border border-slate-200 object-contain p-1" />
        ) : null}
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

// ---------------- Pricing (PART 04) ----------------
// One GET / one PUT for the whole module: {inspectionFees, surcharges,
// quotations, billing} - every commercial policy value is configuration.
interface PricingModuleData {
  inspectionFees: { defaultAmount: number | null; byCategory: Record<string, number>; byService: Record<string, number>; deductible: boolean; refundable: boolean; currency: string };
  surcharges: {
    urgentPercent: number;
    urgentPriorities: string[];
    sameDayOnly: boolean;
    eveningPercent: number;
    eveningFrom: string;
    eveningTo: string;
    fridayPercent: number;
    holidayPercent: number;
    holidays: string[];
    capPercent: number | null;
  };
  quotations: {
    validityDays: number;
    autoSendMaxAmount: number;
    segregationOfDuties: boolean;
    maxDiscountPercent: number;
    autoSendDiscountLimit: number;
    rounding: "HALF_UP" | "HALF_EVEN" | "DOWN";
    showTaxOnQuotation: boolean;
  };
  billing: {
    requireApprovalBeforeExecution: boolean;
    enforceUrgentSameDay: boolean;
    unapprovedExecutionWarningDays: number;
    blockCompletionOnAdditionalWork: boolean;
  };
}

interface AmountRow {
  key: number;
  id: string;
  amount: string;
}

let pricingRowSeq = 1;
const amountRowsFrom = (map: Record<string, number> | undefined): AmountRow[] =>
  Object.entries(map ?? {}).map(([id, amount]) => ({ key: pricingRowSeq++, id, amount: String(amount) }));

function PricingTab({ canManage, busy, onSave }: { canManage: boolean; busy: boolean; onSave: (v: Record<string, unknown>) => void }) {
  const [data, setData] = useState<PricingModuleData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const categories = useCatalog<{ id: string; code: string; nameEn: string }>("/api/services/categories?limit=100");
  const services = useCatalog<{ id: string; code: string; nameEn: string }>("/api/services?limit=100");

  const [defaultAmount, setDefaultAmount] = useState("");
  const [deductible, setDeductible] = useState(true);
  const [refundable, setRefundable] = useState(false);
  const [feeCurrency, setFeeCurrency] = useState("EGP");
  const [byCategoryRows, setByCategoryRows] = useState<AmountRow[]>([]);
  const [byServiceRows, setByServiceRows] = useState<AmountRow[]>([]);

  const [urgentPercent, setUrgentPercent] = useState(0);
  const [urgentPriorities, setUrgentPriorities] = useState<string[]>([]);
  const [sameDayOnly, setSameDayOnly] = useState(true);
  const [eveningPercent, setEveningPercent] = useState(0);
  const [eveningFrom, setEveningFrom] = useState("18:00");
  const [eveningTo, setEveningTo] = useState("23:59");
  const [fridayPercent, setFridayPercent] = useState(0);
  const [holidayPercent, setHolidayPercent] = useState(0);
  const [holidaysText, setHolidaysText] = useState("");
  const [capPercent, setCapPercent] = useState("");

  const [validityDays, setValidityDays] = useState(14);
  const [autoSendMaxAmount, setAutoSendMaxAmount] = useState(0);
  const [segregationOfDuties, setSegregationOfDuties] = useState(true);
  const [maxDiscountPercent, setMaxDiscountPercent] = useState(0);
  const [autoSendDiscountLimit, setAutoSendDiscountLimit] = useState(0);
  const [rounding, setRounding] = useState<"HALF_UP" | "HALF_EVEN" | "DOWN">("HALF_UP");
  const [showTaxOnQuotation, setShowTaxOnQuotation] = useState(true);

  const [requireApprovalBeforeExecution, setRequireApprovalBeforeExecution] = useState(true);
  const [enforceUrgentSameDay, setEnforceUrgentSameDay] = useState(false);
  const [unapprovedExecutionWarningDays, setUnapprovedExecutionWarningDays] = useState(3);
  const [blockCompletionOnAdditionalWork, setBlockCompletionOnAdditionalWork] = useState(true);

  useEffect(() => {
    let live = true;
    api<PricingModuleData>("/api/settings/pricing")
      .then((d) => {
        if (!live) return;
        setData(d);
        setDefaultAmount(d.inspectionFees?.defaultAmount === null || d.inspectionFees?.defaultAmount === undefined ? "" : String(d.inspectionFees.defaultAmount));
        setDeductible(d.inspectionFees?.deductible ?? true);
        setRefundable(d.inspectionFees?.refundable ?? false);
        setFeeCurrency(d.inspectionFees?.currency ?? "EGP");
        setByCategoryRows(amountRowsFrom(d.inspectionFees?.byCategory));
        setByServiceRows(amountRowsFrom(d.inspectionFees?.byService));
        const s = d.surcharges;
        if (s) {
          setUrgentPercent(s.urgentPercent);
          setUrgentPriorities(s.urgentPriorities);
          setSameDayOnly(s.sameDayOnly);
          setEveningPercent(s.eveningPercent);
          setEveningFrom(s.eveningFrom);
          setEveningTo(s.eveningTo);
          setFridayPercent(s.fridayPercent);
          setHolidayPercent(s.holidayPercent);
          setHolidaysText(s.holidays.join("\n"));
          setCapPercent(s.capPercent === null || s.capPercent === undefined ? "" : String(s.capPercent));
        }
        const q = d.quotations;
        if (q) {
          setValidityDays(q.validityDays);
          setAutoSendMaxAmount(q.autoSendMaxAmount);
          setSegregationOfDuties(q.segregationOfDuties);
          setMaxDiscountPercent(q.maxDiscountPercent);
          setAutoSendDiscountLimit(q.autoSendDiscountLimit);
          setRounding(q.rounding);
          setShowTaxOnQuotation(q.showTaxOnQuotation);
        }
        const b = d.billing;
        if (b) {
          setRequireApprovalBeforeExecution(b.requireApprovalBeforeExecution);
          setEnforceUrgentSameDay(b.enforceUrgentSameDay);
          setUnapprovedExecutionWarningDays(b.unapprovedExecutionWarningDays);
          setBlockCompletionOnAdditionalWork(b.blockCompletionOnAdditionalWork);
        }
      })
      .catch((e) => live && setLoadError((e as Error).message));
    return () => {
      live = false;
    };
  }, []);

  if (loadError) return <ErrorBanner error={loadError} />;
  if (!data) return <Spinner label="Loading pricing settings…" />;

  const rowsToMap = (rows: AmountRow[]): Record<string, number> => {
    const out: Record<string, number> = {};
    for (const r of rows) if (r.id && r.amount.trim() !== "") out[r.id] = Number(r.amount);
    return out;
  };

  const buildAmountRows = (rows: AmountRow[], setRows: (r: AmountRow[]) => void, options: { id: string; nameEn: string }[], placeholder: string) => (
    <div className="space-y-2">
      {rows.map((row) => (
        <div key={row.key} className="flex items-end gap-2">
          <div className="flex-1">
            <label className="label">{placeholder}</label>
            <select
              className="input"
              disabled={!canManage}
              value={row.id}
              onChange={(e) => setRows(rows.map((r) => (r.key === row.key ? { ...r, id: e.target.value } : r)))}
            >
              <option value="">— select —</option>
              {options.map((o) => (
                <option key={o.id} value={o.id}>{o.nameEn}</option>
              ))}
            </select>
          </div>
          <div className="w-32">
            <label className="label">Amount (EGP)</label>
            <input
              className="input"
              type="number"
              min={0}
              step="0.01"
              disabled={!canManage}
              value={row.amount}
              onChange={(e) => setRows(rows.map((r) => (r.key === row.key ? { ...r, amount: e.target.value } : r)))}
            />
          </div>
          <button
            type="button"
            className="btn-danger !px-2 !py-1.5 text-xs"
            disabled={!canManage}
            onClick={() => setRows(rows.filter((r) => r.key !== row.key))}
          >
            ✕
          </button>
        </div>
      ))}
      <button
        type="button"
        className="btn-secondary"
        disabled={!canManage}
        onClick={() => setRows([...rows, { key: pricingRowSeq++, id: "", amount: "" }])}
      >
        + Add row
      </button>
    </div>
  );

  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSave({
      inspectionFees: {
        defaultAmount: defaultAmount.trim() === "" ? null : Number(defaultAmount),
        byCategory: rowsToMap(byCategoryRows),
        byService: rowsToMap(byServiceRows),
        deductible,
        refundable,
        currency: feeCurrency.trim().toUpperCase() || "EGP",
      },
      surcharges: {
        urgentPercent,
        urgentPriorities,
        sameDayOnly,
        eveningPercent,
        eveningFrom,
        eveningTo,
        fridayPercent,
        holidayPercent,
        holidays: holidaysText
          .split("\n")
          .map((l) => l.trim())
          .filter(Boolean),
        capPercent: capPercent.trim() === "" ? null : Number(capPercent),
      },
      quotations: {
        validityDays,
        autoSendMaxAmount,
        segregationOfDuties,
        maxDiscountPercent,
        autoSendDiscountLimit,
        rounding,
        showTaxOnQuotation,
      },
      billing: {
        requireApprovalBeforeExecution,
        enforceUrgentSameDay,
        unapprovedExecutionWarningDays,
        blockCompletionOnAdditionalWork,
      },
    });
  };

  return (
    <form className="max-w-4xl space-y-6" onSubmit={submit}>
      <div className="card p-6">
        <h2 className="mb-4 text-sm font-semibold text-slate-700">Inspection fees / رسوم المعاينة</h2>
        <p className="mb-3 text-xs text-slate-400">
          Resolution order: per-service override → per-category default → global default. Empty global amount means "not configured" - the
          system never invents an amount.
        </p>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="label">Default amount (EGP, empty = not configured)</label>
            <input className="input" type="number" min={0} step="0.01" disabled={!canManage} value={defaultAmount} onChange={(e) => setDefaultAmount(e.target.value)} />
          </div>
          <div>
            <label className="label">Currency</label>
            <input className="input" disabled={!canManage} value={feeCurrency} onChange={(e) => setFeeCurrency(e.target.value.toUpperCase())} />
          </div>
          <div>
            <label className="label">Deductible from the repair value</label>
            <label className="flex h-[38px] items-center gap-2 text-sm">
              <input type="checkbox" disabled={!canManage} checked={deductible} onChange={(e) => setDeductible(e.target.checked)} />
              Deduct automatically on quotation approval
            </label>
          </div>
          <div>
            <label className="label">Refundable</label>
            <label className="flex h-[38px] items-center gap-2 text-sm">
              <input type="checkbox" disabled={!canManage} checked={refundable} onChange={(e) => setRefundable(e.target.checked)} />
              Refundable when work is approved
            </label>
          </div>
        </div>
        <div className="mt-4 grid gap-6 md:grid-cols-2">
          <div>
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">Per-category defaults</h3>
            {buildAmountRows(byCategoryRows, setByCategoryRows, categories, "Category")}
          </div>
          <div>
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">Per-service overrides</h3>
            {buildAmountRows(byServiceRows, setByServiceRows, services, "Service")}
          </div>
        </div>
      </div>

      <div className="card p-6">
        <h2 className="mb-4 text-sm font-semibold text-slate-700">Surcharges (Gouna plan defaults)</h2>
        <p className="mb-3 text-xs text-slate-400">
          Applied automatically when no explicit pricing rule of the same type matches. All day/time boundaries are evaluated in the company
          timezone.
        </p>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="label">Urgent percent</label>
            <input className="input" type="number" min={0} max={1000} step="0.5" disabled={!canManage} value={urgentPercent} onChange={(e) => setUrgentPercent(Number(e.target.value))} />
          </div>
          <div>
            <label className="label">Urgent priorities</label>
            <div className="flex flex-wrap gap-3 pt-2">
              {PRIORITIES.map((p) => (
                <label key={p} className="flex items-center gap-1.5 text-sm">
                  <input
                    type="checkbox"
                    disabled={!canManage}
                    checked={urgentPriorities.includes(p)}
                    onChange={() =>
                      setUrgentPriorities(urgentPriorities.includes(p) ? urgentPriorities.filter((x) => x !== p) : [...urgentPriorities, p])
                    }
                  />
                  {p}
                </label>
              ))}
            </div>
          </div>
          <div>
            <label className="label">Same-day only</label>
            <label className="flex h-[38px] items-center gap-2 text-sm">
              <input type="checkbox" disabled={!canManage} checked={sameDayOnly} onChange={(e) => setSameDayOnly(e.target.checked)} />
              Apply the urgent surcharge only for same-day visits
            </label>
          </div>
          <div>
            <label className="label">Evening percent</label>
            <input className="input" type="number" min={0} max={1000} step="0.5" disabled={!canManage} value={eveningPercent} onChange={(e) => setEveningPercent(Number(e.target.value))} />
          </div>
          <div>
            <label className="label">Evening from</label>
            <input className="input" type="time" disabled={!canManage} value={eveningFrom} onChange={(e) => setEveningFrom(e.target.value)} />
          </div>
          <div>
            <label className="label">Evening to</label>
            <input className="input" type="time" disabled={!canManage} value={eveningTo} onChange={(e) => setEveningTo(e.target.value)} />
          </div>
          <div>
            <label className="label">Friday percent</label>
            <input className="input" type="number" min={0} max={1000} step="0.5" disabled={!canManage} value={fridayPercent} onChange={(e) => setFridayPercent(Number(e.target.value))} />
          </div>
          <div>
            <label className="label">Holiday percent</label>
            <input className="input" type="number" min={0} max={1000} step="0.5" disabled={!canManage} value={holidayPercent} onChange={(e) => setHolidayPercent(Number(e.target.value))} />
          </div>
          <div>
            <label className="label">Holidays (yyyy-mm-dd, one per line)</label>
            <textarea className="input" rows={4} disabled={!canManage} value={holidaysText} onChange={(e) => setHolidaysText(e.target.value)} />
          </div>
          <div>
            <label className="label">Global cap percent (empty = no cap)</label>
            <input className="input" type="number" min={0} max={1000} step="0.5" disabled={!canManage} value={capPercent} onChange={(e) => setCapPercent(e.target.value)} />
          </div>
        </div>
      </div>

      <div className="card p-6">
        <h2 className="mb-4 text-sm font-semibold text-slate-700">Quotations</h2>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="label">Validity days (default valid-until)</label>
            <input className="input" type="number" min={1} max={365} disabled={!canManage} value={validityDays} onChange={(e) => setValidityDays(Number(e.target.value))} />
          </div>
          <div>
            <label className="label">Auto-send max amount (0 = always require approval)</label>
            <input className="input" type="number" min={0} step="0.01" disabled={!canManage} value={autoSendMaxAmount} onChange={(e) => setAutoSendMaxAmount(Number(e.target.value))} />
          </div>
          <div>
            <label className="label">Segregation of duties</label>
            <label className="flex h-[38px] items-center gap-2 text-sm">
              <input type="checkbox" disabled={!canManage} checked={segregationOfDuties} onChange={(e) => setSegregationOfDuties(e.target.checked)} />
              The quotation creator may not approve it internally
            </label>
          </div>
          <div>
            <label className="label">Max discount percent</label>
            <input className="input" type="number" min={0} max={100} step="0.5" disabled={!canManage} value={maxDiscountPercent} onChange={(e) => setMaxDiscountPercent(Number(e.target.value))} />
          </div>
          <div>
            <label className="label">Auto-send discount limit</label>
            <input className="input" type="number" min={0} step="0.01" disabled={!canManage} value={autoSendDiscountLimit} onChange={(e) => setAutoSendDiscountLimit(Number(e.target.value))} />
          </div>
          <div>
            <label className="label">Rounding</label>
            <select className="input" disabled={!canManage} value={rounding} onChange={(e) => setRounding(e.target.value as "HALF_UP" | "HALF_EVEN" | "DOWN")}>
              <option value="HALF_UP">HALF_UP</option>
              <option value="HALF_EVEN">HALF_EVEN</option>
              <option value="DOWN">DOWN</option>
            </select>
          </div>
          <div>
            <label className="label">Show tax on quotation</label>
            <label className="flex h-[38px] items-center gap-2 text-sm">
              <input type="checkbox" disabled={!canManage} checked={showTaxOnQuotation} onChange={(e) => setShowTaxOnQuotation(e.target.checked)} />
              Display tax lines on the printed quotation
            </label>
          </div>
        </div>
      </div>

      <div className="card p-6">
        <h2 className="mb-4 text-sm font-semibold text-slate-700">Billing gates</h2>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="label">Require approval before execution</label>
            <label className="flex h-[38px] items-center gap-2 text-sm">
              <input type="checkbox" disabled={!canManage} checked={requireApprovalBeforeExecution} onChange={(e) => setRequireApprovalBeforeExecution(e.target.checked)} />
              Work may not start before quotation approval
            </label>
          </div>
          <div>
            <label className="label">Enforce urgent same-day</label>
            <label className="flex h-[38px] items-center gap-2 text-sm">
              <input type="checkbox" disabled={!canManage} checked={enforceUrgentSameDay} onChange={(e) => setEnforceUrgentSameDay(e.target.checked)} />
              Urgent jobs must be scheduled same-day
            </label>
          </div>
          <div>
            <label className="label">Unapproved execution warning (days)</label>
            <input className="input" type="number" min={1} max={365} disabled={!canManage} value={unapprovedExecutionWarningDays} onChange={(e) => setUnapprovedExecutionWarningDays(Number(e.target.value))} />
          </div>
          <div>
            <label className="label">Block completion on additional work</label>
            <label className="flex h-[38px] items-center gap-2 text-sm">
              <input type="checkbox" disabled={!canManage} checked={blockCompletionOnAdditionalWork} onChange={(e) => setBlockCompletionOnAdditionalWork(e.target.checked)} />
              Require a supplemental quotation before completion
            </label>
          </div>
        </div>
      </div>

      <div className="flex justify-end">
        <button type="submit" className="btn-primary" disabled={!canManage || busy}>
          {busy ? "Saving…" : "Save pricing settings / التسعير"}
        </button>
      </div>
    </form>
  );
}
