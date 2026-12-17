// PART 05 settings: accounting module configuration (fiscal year start,
// posting policy, rounding, auto-post toggles), posting-rule statuses and
// the manual exchange-rate table.
import { useEffect, useState, type FormEvent } from "react";
import { api } from "../../api/client";
import { ErrorBanner, Field, Modal, Spinner, SuccessBanner } from "../../components/ui";
import { EmptyRow, PageHeader, fmtDate, humanize } from "../../components/master";
import { fmtAmount } from "../../components/commercial";
import { SectionCard, ReasonDialog } from "../../components/ops";
import { AccountingChip } from "../../components/accounting";

interface AccountingSettings {
  fiscalYearStart: string;
  periodLength: string;
  postingDatePolicy: string;
  rounding: string;
  autoPost: { inspectionFees: boolean; technicianRewards: boolean; remittances: boolean };
  lockPolicy: string;
  defaultCostCenterType: string;
}

interface PostingRule {
  id: string;
  code: string;
  eventType: string;
  description: string | null;
  status: "ACTIVE" | "DISABLED" | "PENDING_POLICY";
  template: unknown;
}

interface ExchangeRateRow {
  id: string;
  currency: string;
  date: string;
  rate: string;
}

const emptyRateForm = { currency: "", date: new Date().toISOString().slice(0, 10), rate: "" };

export default function AccountingSettingsPage() {
  const [settings, setSettings] = useState<AccountingSettings | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [rules, setRules] = useState<PostingRule[] | null>(null);
  const [rates, setRates] = useState<ExchangeRateRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [ruleTarget, setRuleTarget] = useState<{ rule: PostingRule; status: "ACTIVE" | "DISABLED" } | null>(null);
  const [showRate, setShowRate] = useState(false);
  const [rateForm, setRateForm] = useState(emptyRateForm);
  const [formError, setFormError] = useState<string | null>(null);

  const reloadRules = () =>
    api<PostingRule[]>("/api/accounting/posting-rules")
      .then((rows) => setRules(rows))
      .catch((e) => setError((e as Error).message));

  const reloadRates = () =>
    api<{ items: ExchangeRateRow[] }>("/api/accounting/exchange-rates?limit=100")
      .then((res) => setRates(res.items))
      .catch((e) => setError((e as Error).message));

  useEffect(() => {
    api<AccountingSettings>("/api/accounting/settings")
      .then((s) => setSettings(s))
      .catch((e) => setSettingsError((e as Error).message));
    reloadRules();
    reloadRates();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const saveSettings = async (e: FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    setBusy(true);
    setSettingsError(null);
    try {
      const updated = await api<AccountingSettings>("/api/accounting/settings", {
        method: "PUT",
        body: JSON.stringify({
          fiscalYearStart: settings.fiscalYearStart,
          periodLength: settings.periodLength,
          postingDatePolicy: settings.postingDatePolicy,
          rounding: settings.rounding,
          autoPost: settings.autoPost,
          lockPolicy: settings.lockPolicy,
          defaultCostCenterType: settings.defaultCostCenterType,
        }),
      });
      setSettings(updated);
      setNotice("Accounting settings saved.");
    } catch (err) {
      setSettingsError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const changeRuleStatus = async (reason: string) => {
    if (!ruleTarget) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/accounting/posting-rules/${ruleTarget.rule.id}`, {
        method: "PATCH",
        body: JSON.stringify({ status: ruleTarget.status, reason }),
      });
      setRuleTarget(null);
      setNotice(`Posting rule ${ruleTarget.rule.code} ${ruleTarget.status === "ACTIVE" ? "enabled" : "disabled"}.`);
      reloadRules();
    } catch (err) {
      setError((err as Error).message);
      setRuleTarget(null);
    } finally {
      setBusy(false);
    }
  };

  const saveRate = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setBusy(true);
    try {
      await api("/api/accounting/exchange-rates", {
        method: "POST",
        body: JSON.stringify({
          currency: rateForm.currency.toUpperCase(),
          date: new Date(`${rateForm.date}T00:00:00Z`).toISOString(),
          rate: rateForm.rate,
        }),
      });
      setShowRate(false);
      setRateForm(emptyRateForm);
      setNotice("Exchange rate saved (existing entry for the same currency/date is updated).");
      reloadRates();
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader title="Accounting Settings" subtitle="Posting policy, posting rules and exchange rates" />

      {notice ? <SuccessBanner>{notice}</SuccessBanner> : null}
      <ErrorBanner error={error} />
      <ErrorBanner error={settingsError} />

      {/* ---- accounting module settings ---- */}
      <SectionCard title="Accounting settings" subtitle="Configuration consumed by the posting engine (Settings > Accounting)">
        {!settings ? (
          settingsError ? null : <Spinner />
        ) : (
          <form onSubmit={saveSettings} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <Field label="Fiscal year start (MM-DD)" hint="e.g. 01-01 for a calendar year">
                <input
                  className="input"
                  required
                  pattern="\d{2}-\d{2}"
                  value={settings.fiscalYearStart}
                  onChange={(e) => setSettings({ ...settings, fiscalYearStart: e.target.value })}
                />
              </Field>
              <Field label="Period length">
                <select
                  className="input"
                  value={settings.periodLength}
                  onChange={(e) => setSettings({ ...settings, periodLength: e.target.value })}
                >
                  <option value="MONTH">Month</option>
                </select>
              </Field>
              <Field label="Posting date policy">
                <select
                  className="input"
                  value={settings.postingDatePolicy}
                  onChange={(e) => setSettings({ ...settings, postingDatePolicy: e.target.value })}
                >
                  <option value="SOURCE_DATE">Source date</option>
                  <option value="PERIOD_END">Period end</option>
                  <option value="MANUAL">Manual</option>
                </select>
              </Field>
              <Field label="Rounding">
                <select className="input" value={settings.rounding} onChange={(e) => setSettings({ ...settings, rounding: e.target.value })}>
                  <option value="HALF_UP">Half up</option>
                  <option value="HALF_EVEN">Half even</option>
                  <option value="DOWN">Down</option>
                </select>
              </Field>
              <Field label="Lock policy" hint="OVERRIDE_ALLOWED allows posting into soft-closed periods with a reason">
                <select className="input" value={settings.lockPolicy} onChange={(e) => setSettings({ ...settings, lockPolicy: e.target.value })}>
                  <option value="OVERRIDE_ALLOWED">Override allowed</option>
                  <option value="STRICT">Strict</option>
                </select>
              </Field>
              <Field label="Default cost center type">
                <select
                  className="input"
                  value={settings.defaultCostCenterType}
                  onChange={(e) => setSettings({ ...settings, defaultCostCenterType: e.target.value })}
                >
                  <option value="SERVICE_CATEGORY">Service category</option>
                  <option value="COMPOUND">Compound</option>
                  <option value="OTHER">Other</option>
                </select>
              </Field>
            </div>
            <div>
              <label className="label">Auto-post (event queue)</label>
              <div className="flex flex-wrap gap-4">
                {(["inspectionFees", "technicianRewards", "remittances"] as const).map((key) => (
                  <label key={key} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={settings.autoPost[key]}
                      onChange={(e) => setSettings({ ...settings, autoPost: { ...settings.autoPost, [key]: e.target.checked } })}
                    />
                    {key === "inspectionFees" ? "Inspection fees" : key === "technicianRewards" ? "Technician rewards" : "Remittances"}
                  </label>
                ))}
              </div>
            </div>
            <div className="flex justify-end">
              <button type="submit" className="btn-primary" disabled={busy}>
                {busy ? "Saving…" : "Save settings"}
              </button>
            </div>
          </form>
        )}
      </SectionCard>

      {/* ---- posting rules ---- */}
      <SectionCard title="Posting rules" subtitle="Enable/disable automatic journal templates (statuses are audited)">
        {!rules ? (
          <Spinner />
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200">
              <thead className="bg-slate-50">
                <tr>
                  <th className="table-th">Code</th>
                  <th className="table-th">Event type</th>
                  <th className="table-th">Description</th>
                  <th className="table-th">Status</th>
                  <th className="table-th text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rules.map((r) => (
                  <tr key={r.id}>
                    <td className="table-td font-mono text-xs font-medium">{r.code}</td>
                    <td className="table-td text-xs text-slate-500">{humanize(r.eventType)}</td>
                    <td className="table-td max-w-96 text-sm text-slate-600">{r.description ?? "—"}</td>
                    <td className="table-td"><AccountingChip value={r.status} /></td>
                    <td className="table-td text-right">
                      {r.status === "PENDING_POLICY" ? (
                        <button className="btn-secondary !px-2.5 !py-1 text-xs" disabled title="Waiting for an owner policy decision">
                          Pending owner policy
                        </button>
                      ) : (
                        <div className="flex justify-end gap-1.5">
                          {r.status !== "ACTIVE" ? (
                            <button
                              className="btn-secondary !px-2.5 !py-1 text-xs"
                              disabled={busy}
                              onClick={() => setRuleTarget({ rule: r, status: "ACTIVE" })}
                            >
                              Enable
                            </button>
                          ) : null}
                          {r.status !== "DISABLED" ? (
                            <button
                              className="btn-danger !px-2.5 !py-1 text-xs"
                              disabled={busy}
                              onClick={() => setRuleTarget({ rule: r, status: "DISABLED" })}
                            >
                              Disable
                            </button>
                          ) : null}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
                {rules.length === 0 ? <EmptyRow colSpan={5} label="No posting rules" /> : null}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      {/* ---- exchange rates ---- */}
      <SectionCard
        title="Exchange rates"
        subtitle="Manual FX table in EGP base (Q10) - the latest entry on/before the posting date wins"
        actions={
          <button
            className="btn-secondary !px-2.5 !py-1.5 text-xs"
            onClick={() => {
              setFormError(null);
              setRateForm(emptyRateForm);
              setShowRate(true);
            }}
          >
            + Add rate
          </button>
        }
      >
        {!rates ? (
          <Spinner />
        ) : rates.length === 0 ? (
          <p className="text-sm text-slate-400">No exchange rates recorded yet (EGP is the base currency, rate 1).</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200">
              <thead className="bg-slate-50">
                <tr>
                  <th className="table-th">Currency</th>
                  <th className="table-th">Date</th>
                  <th className="table-th text-right">Rate to EGP</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rates.map((r) => (
                  <tr key={r.id}>
                    <td className="table-td font-medium">{r.currency}</td>
                    <td className="table-td text-xs">{fmtDate(r.date)}</td>
                    <td className="table-td text-right font-medium">{fmtAmount(r.rate, `${r.currency}/EGP`)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      {/* ---- modals ---- */}
      {ruleTarget ? (
        <ReasonDialog
          title={`${ruleTarget.status === "ACTIVE" ? "Enable" : "Disable"} posting rule ${ruleTarget.rule.code}?`}
          message={`${ruleTarget.rule.description ?? ruleTarget.rule.code} - the change is audited with this reason.`}
          confirmLabel={ruleTarget.status === "ACTIVE" ? "Enable rule" : "Disable rule"}
          reasonLabel="Reason (min 5 characters)"
          danger={ruleTarget.status === "DISABLED"}
          onConfirm={changeRuleStatus}
          onCancel={() => setRuleTarget(null)}
          busy={busy}
        />
      ) : null}

      {showRate ? (
        <Modal title="Add exchange rate" onClose={() => setShowRate(false)}>
          <form onSubmit={saveRate}>
            <ErrorBanner error={formError} />
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Currency" hint="Not EGP (base)">
                <input
                  className="input"
                  required
                  maxLength={3}
                  placeholder="USD"
                  value={rateForm.currency}
                  onChange={(e) => setRateForm({ ...rateForm, currency: e.target.value.toUpperCase() })}
                />
              </Field>
              <Field label="Date">
                <input
                  className="input"
                  required
                  type="date"
                  value={rateForm.date}
                  onChange={(e) => setRateForm({ ...rateForm, date: e.target.value })}
                />
              </Field>
              <Field label="Rate" hint="Decimal string, e.g. 48.5">
                <input
                  className="input"
                  required
                  inputMode="decimal"
                  pattern="\d+(\.\d{1,8})?"
                  placeholder="48.5"
                  value={rateForm.rate}
                  onChange={(e) => setRateForm({ ...rateForm, rate: e.target.value })}
                />
              </Field>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" className="btn-secondary" onClick={() => setShowRate(false)} disabled={busy}>
                Cancel
              </button>
              <button type="submit" className="btn-primary" disabled={busy}>
                {busy ? "Saving…" : "Save rate"}
              </button>
            </div>
          </form>
        </Modal>
      ) : null}
    </div>
  );
}
