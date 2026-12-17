// PART 04 §16-2: Pricing Rules - explicit surcharge/multiplier rules that
// layer on top of the settings-derived Gouna defaults. Explicit rules
// win over the defaults of the same type; every value is configuration
// the owner fills, nothing is invented.
import { useEffect, useState, type FormEvent } from "react";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ErrorBanner, Field, Modal, Pagination, Spinner } from "../../components/ui";
import { EmptyRow, PageHeader, useList } from "../../components/master";
import { CommercialChip, PRIORITIES } from "../../components/commercial";

interface RuleCondition {
  priorities?: string[];
  dayOfWeek?: number[];
  timeFrom?: string;
  timeTo?: string;
  holidayOnly?: boolean;
  categoryIds?: string[];
  compoundIds?: string[];
  customerIds?: string[];
}

interface PricingRule {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string | null;
  type: "PRIORITY_SURCHARGE" | "TIME_WINDOW_SURCHARGE" | "CATEGORY_MULTIPLIER" | "CUSTOMER_SURCHARGE";
  condition: RuleCondition;
  adjustmentType: "PERCENT" | "FIXED";
  value: string;
  appliesTo: "SERVICE_TOTAL" | "PARTS" | "LINE";
  stacking: "SUM" | "MAX";
  capPercent: number | null;
  status: "ACTIVE" | "INACTIVE";
  effectiveFrom: string;
  effectiveTo: string | null;
}

interface SurchargeDefaults {
  defaults: {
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
  today: string;
}

const RULE_TYPES = ["PRIORITY_SURCHARGE", "TIME_WINDOW_SURCHARGE", "CATEGORY_MULTIPLIER", "CUSTOMER_SURCHARGE"] as const;
const DAYS = [
  { iso: 1, label: "Mon" },
  { iso: 2, label: "Tue" },
  { iso: 3, label: "Wed" },
  { iso: 4, label: "Thu" },
  { iso: 5, label: "Fri" },
  { iso: 6, label: "Sat" },
  { iso: 7, label: "Sun" },
];

/** Human-readable condition summary ("priorities URGENT · Fri · 18:00–23:59 · holidays only"). */
function conditionSummary(c: RuleCondition): string {
  const parts: string[] = [];
  if (c.priorities?.length) parts.push(`priorities: ${c.priorities.join(", ")}`);
  if (c.dayOfWeek?.length) parts.push(`days: ${c.dayOfWeek.map((d) => DAYS.find((x) => x.iso === d)?.label ?? d).join(", ")}`);
  if (c.timeFrom || c.timeTo) parts.push(`time ${c.timeFrom ?? "00:00"}–${c.timeTo ?? "23:59"}`);
  if (c.holidayOnly) parts.push("holidays only");
  if (c.categoryIds?.length) parts.push(`${c.categoryIds.length} categorie(s)`);
  if (c.compoundIds?.length) parts.push(`${c.compoundIds.length} compound(s)`);
  if (c.customerIds?.length) parts.push(`${c.customerIds.length} customer(s)`);
  return parts.length > 0 ? parts.join(" · ") : "—";
}

const emptyForm = {
  code: "",
  nameEn: "",
  nameAr: "",
  type: "PRIORITY_SURCHARGE" as (typeof RULE_TYPES)[number],
  adjustmentType: "PERCENT" as "PERCENT" | "FIXED",
  value: "",
  appliesTo: "SERVICE_TOTAL" as "SERVICE_TOTAL" | "PARTS" | "LINE",
  stacking: "SUM" as "SUM" | "MAX",
  capPercent: "",
  priorities: [] as string[],
  dayOfWeek: [] as number[],
  timeFrom: "",
  timeTo: "",
  holidayOnly: false,
};

export default function PricingRulesPage() {
  const { hasPermission } = useAuth();
  const canManage = hasPermission("pricing.rules.manage");
  const list = useList<PricingRule>("/api/pricing/rules", 20);
  const [defaults, setDefaults] = useState<SurchargeDefaults | null>(null);
  const [defaultsError, setDefaultsError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState(emptyForm);

  const loadDefaults = async () => {
    setDefaultsError(null);
    try {
      setDefaults(await api<SurchargeDefaults>("/api/pricing/surcharges/defaults"));
    } catch (e) {
      setDefaultsError((e as Error).message);
    }
  };

  // the defaults panel is read-only configuration info; load once
  useEffect(() => {
    void loadDefaults();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submitRule = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    // build the condition object from the editor state (omit empty clauses)
    const condition: Record<string, unknown> = {};
    if (form.priorities.length > 0) condition.priorities = form.priorities;
    if (form.dayOfWeek.length > 0) condition.dayOfWeek = form.dayOfWeek;
    if (form.timeFrom) condition.timeFrom = form.timeFrom;
    if (form.timeTo) condition.timeTo = form.timeTo;
    if (form.holidayOnly) condition.holidayOnly = true;
    if (Object.keys(condition).length === 0) {
      setFormError("The condition must contain at least one clause (priority, day, time window or holiday-only).");
      return;
    }
    const payload: Record<string, unknown> = {
      code: form.code.trim().toUpperCase(),
      nameEn: form.nameEn,
      nameAr: form.nameAr || undefined,
      type: form.type,
      condition,
      adjustmentType: form.adjustmentType,
      value: form.value,
      appliesTo: form.appliesTo,
      stacking: form.stacking,
    };
    if (form.capPercent) payload.capPercent = Number(form.capPercent);
    setBusy(true);
    try {
      await api("/api/pricing/rules", { method: "POST", body: JSON.stringify(payload) });
      setShowForm(false);
      setForm(emptyForm);
      list.reload();
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const toggleStatus = async (rule: PricingRule) => {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/pricing/rules/${rule.id}/status`, {
        method: "POST",
        body: JSON.stringify({ status: rule.status === "ACTIVE" ? "INACTIVE" : "ACTIVE" }),
      });
      list.reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const toggleInList = <T,>(arr: T[], value: T): T[] =>
    arr.includes(value) ? arr.filter((v) => v !== value) : [...arr, value];

  return (
    <div>
      <PageHeader
        title="Pricing Rules / قواعد التسعير"
        subtitle="Explicit surcharge rules layered over the settings defaults. Explicit rules win over the Gouna-plan defaults of the same type."
      >
        {canManage ? (
          <button className="btn-primary" onClick={() => setShowForm(true)}>+ Create rule</button>
        ) : null}
      </PageHeader>

      <div className="mb-6 rounded-md border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-900">
        <p>
          The Gouna plan defaults (urgent +30%, evening / Friday / holiday) live in <strong>Settings &gt; Pricing</strong> and apply
          automatically; explicit rules here win over them.
        </p>
        {defaultsError ? <p className="mt-2 text-xs text-red-700">{defaultsError}</p> : null}
        {defaults ? (
          <div className="mt-2 grid gap-1 text-xs sm:grid-cols-2 lg:grid-cols-4">
            <span>Urgent: +{defaults.defaults.urgentPercent}% ({defaults.defaults.urgentPriorities.join(", ") || "none"}{defaults.defaults.sameDayOnly ? ", same-day only" : ""})</span>
            <span>Evening: +{defaults.defaults.eveningPercent}% ({defaults.defaults.eveningFrom}–{defaults.defaults.eveningTo})</span>
            <span>Friday: +{defaults.defaults.fridayPercent}% · Holiday: +{defaults.defaults.holidayPercent}% ({defaults.defaults.holidays.length} configured)</span>
            <span>Global cap: {defaults.defaults.capPercent === null ? "none" : `${defaults.defaults.capPercent}%`} · today (company tz): {defaults.today}</span>
          </div>
        ) : !defaultsError ? <p className="mt-2 text-xs text-blue-700">Loading defaults…</p> : null}
      </div>

      <ErrorBanner error={error} />
      {list.error ? <ErrorBanner error={list.error} /> : null}

      <div className="mb-4 flex flex-wrap gap-2">
        <select
          className="input max-w-56"
          value={list.filters.type ?? ""}
          onChange={(e) => list.setFilters({ ...list.filters, type: e.target.value })}
        >
          <option value="">All types</option>
          {RULE_TYPES.map((t) => (
            <option key={t} value={t}>{t.replace(/_/g, " ").toLowerCase()}</option>
          ))}
        </select>
        <select
          className="input max-w-40"
          value={list.filters.status ?? ""}
          onChange={(e) => list.setFilters({ ...list.filters, status: e.target.value })}
        >
          <option value="">All statuses</option>
          <option value="ACTIVE">Active</option>
          <option value="INACTIVE">Inactive</option>
        </select>
      </div>

      {list.data ? (
        <div className="card overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200">
            <thead className="bg-slate-50">
              <tr>
                <th className="table-th">Code</th>
                <th className="table-th">Name / الاسم</th>
                <th className="table-th">Type</th>
                <th className="table-th">Condition</th>
                <th className="table-th">Adjustment</th>
                <th className="table-th">Stacking</th>
                <th className="table-th">Status</th>
                {canManage ? <th className="table-th">Actions</th> : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {list.data.items.map((rule) => (
                <tr key={rule.id}>
                  <td className="table-td font-mono text-xs font-medium">{rule.code}</td>
                  <td className="table-td">
                    <div className="font-medium text-slate-800">{rule.nameEn}</div>
                    {rule.nameAr ? <div className="text-xs text-slate-400" dir="rtl">{rule.nameAr}</div> : null}
                  </td>
                  <td className="table-td text-xs">{conditionSummaryType(rule.type)}</td>
                  <td className="table-td text-xs text-slate-500">{conditionSummary(rule.condition)}</td>
                  <td className="table-td text-sm font-medium">
                    {rule.adjustmentType === "PERCENT" ? `${rule.value}%` : `${rule.value} (fixed)`}
                    {rule.capPercent !== null ? <span className="ml-1 text-xs text-slate-400">cap {rule.capPercent}%</span> : null}
                  </td>
                  <td className="table-td text-xs">{rule.stacking}</td>
                  <td className="table-td"><CommercialChip value={rule.status} /></td>
                  {canManage ? (
                    <td className="table-td">
                      <button
                        className={rule.status === "ACTIVE" ? "btn-secondary !px-2.5 !py-1 text-xs" : "btn-primary !px-2.5 !py-1 text-xs"}
                        disabled={busy}
                        onClick={() => toggleStatus(rule)}
                      >
                        {rule.status === "ACTIVE" ? "Disable" : "Enable"}
                      </button>
                    </td>
                  ) : null}
                </tr>
              ))}
              {list.data.items.length === 0 ? <EmptyRow colSpan={canManage ? 8 : 7} label="No pricing rules yet - the settings defaults still apply" /> : null}
            </tbody>
          </table>
          <Pagination page={list.page} limit={list.data.limit} total={list.data.total} onPageChange={list.setPage} />
        </div>
      ) : !list.error ? <Spinner /> : null}

      {showForm ? (
        <Modal title="Create pricing rule / قاعدة تسعير" onClose={() => setShowForm(false)} wide>
          <form onSubmit={submitRule}>
            <ErrorBanner error={formError} />
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Code (UPPER_SNAKE_CASE)">
                <input
                  className="input font-mono"
                  required
                  placeholder="e.g. FRIDAY_VISIT"
                  value={form.code}
                  onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })}
                />
              </Field>
              <Field label="Type">
                <select className="input" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value as (typeof RULE_TYPES)[number] })}>
                  {RULE_TYPES.map((t) => (
                    <option key={t} value={t}>{t.replace(/_/g, " ").toLowerCase()}</option>
                  ))}
                </select>
              </Field>
              <Field label="Name (EN)">
                <input className="input" required value={form.nameEn} onChange={(e) => setForm({ ...form, nameEn: e.target.value })} />
              </Field>
              <Field label="Name (AR)">
                <input className="input" dir="rtl" value={form.nameAr} onChange={(e) => setForm({ ...form, nameAr: e.target.value })} />
              </Field>
              <Field label="Adjustment type">
                <select className="input" value={form.adjustmentType} onChange={(e) => setForm({ ...form, adjustmentType: e.target.value as "PERCENT" | "FIXED" })}>
                  <option value="PERCENT">Percent</option>
                  <option value="FIXED">Fixed amount</option>
                </select>
              </Field>
              <Field label={form.adjustmentType === "PERCENT" ? "Value (%)" : "Value (amount)"}>
                <input
                  className="input"
                  required
                  placeholder={form.adjustmentType === "PERCENT" ? "e.g. 15" : "e.g. 50.00"}
                  pattern="\d+(\.\d{1,2})?"
                  value={form.value}
                  onChange={(e) => setForm({ ...form, value: e.target.value })}
                />
              </Field>
              <Field label="Applies to">
                <select className="input" value={form.appliesTo} onChange={(e) => setForm({ ...form, appliesTo: e.target.value as "SERVICE_TOTAL" | "PARTS" | "LINE" })}>
                  <option value="SERVICE_TOTAL">Service total</option>
                  <option value="PARTS">Parts</option>
                  <option value="LINE">Line</option>
                </select>
              </Field>
              <Field label="Stacking">
                <select className="input" value={form.stacking} onChange={(e) => setForm({ ...form, stacking: e.target.value as "SUM" | "MAX" })}>
                  <option value="SUM">SUM (add percents)</option>
                  <option value="MAX">MAX (keep largest)</option>
                </select>
              </Field>
              <Field label="Cap percent (optional)">
                <input
                  className="input"
                  type="number"
                  min={0}
                  max={1000}
                  value={form.capPercent}
                  onChange={(e) => setForm({ ...form, capPercent: e.target.value })}
                />
              </Field>
            </div>

            <div className="mt-4 rounded-md border border-slate-200 p-3">
              <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-500">Condition (at least one clause)</div>
              <div className="space-y-3">
                <div>
                  <span className="label">Priorities</span>
                  <div className="flex flex-wrap gap-3">
                    {PRIORITIES.map((p) => (
                      <label key={p} className="flex items-center gap-1.5 text-sm">
                        <input
                          type="checkbox"
                          checked={form.priorities.includes(p)}
                          onChange={() => setForm({ ...form, priorities: toggleInList(form.priorities, p) })}
                        />
                        {p}
                      </label>
                    ))}
                  </div>
                </div>
                <div>
                  <span className="label">Days of week (company timezone)</span>
                  <div className="flex flex-wrap gap-3">
                    {DAYS.map((d) => (
                      <label key={d.iso} className="flex items-center gap-1.5 text-sm">
                        <input
                          type="checkbox"
                          checked={form.dayOfWeek.includes(d.iso)}
                          onChange={() => setForm({ ...form, dayOfWeek: toggleInList(form.dayOfWeek, d.iso) })}
                        />
                        {d.label}
                      </label>
                    ))}
                  </div>
                </div>
                <div className="grid gap-3 sm:grid-cols-3">
                  <Field label="Time from (HH:MM)">
                    <input className="input" type="time" value={form.timeFrom} onChange={(e) => setForm({ ...form, timeFrom: e.target.value })} />
                  </Field>
                  <Field label="Time to (HH:MM)">
                    <input className="input" type="time" value={form.timeTo} onChange={(e) => setForm({ ...form, timeTo: e.target.value })} />
                  </Field>
                  <Field label="Holiday only">
                    <label className="flex h-[38px] items-center gap-2 text-sm">
                      <input type="checkbox" checked={form.holidayOnly} onChange={(e) => setForm({ ...form, holidayOnly: e.target.checked })} />
                      Apply on configured holidays only
                    </label>
                  </Field>
                </div>
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button type="button" className="btn-secondary" onClick={() => setShowForm(false)} disabled={busy}>Cancel</button>
              <button type="submit" className="btn-primary" disabled={busy}>{busy ? "Saving…" : "Create rule"}</button>
            </div>
          </form>
        </Modal>
      ) : null}
    </div>
  );
}

function conditionSummaryType(type: PricingRule["type"]): string {
  return type
    .replace(/_/g, " ")
    .toLowerCase()
    .replace(/^\w/, (c) => c.toUpperCase());
}
