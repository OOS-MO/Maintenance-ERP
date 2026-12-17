// PART 05 Module E: Cash, bank & technician clearing - cash/bank account
// list + create, the clearing invariant (collected fees - remittances) and
// the technician cash remittance workflow (record -> receive / cancel).
import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ConfirmDialog, ErrorBanner, Field, Modal, Pagination, Spinner, SuccessBanner } from "../../components/ui";
import { EmptyRow, PageHeader, fmtDateTime, humanize, useCatalog, useList } from "../../components/master";
import { fmtAmount } from "../../components/commercial";
import { SectionCard, useDetail } from "../../components/ops";
import { AccountingChip } from "../../components/accounting";

interface GLOption {
  id: string;
  code: string;
  nameEn: string;
  isCash: boolean;
  isBank: boolean;
  status: string;
}

interface CashAccountRow {
  id: string;
  kind: "CASH" | "BANK";
  code: string;
  nameEn: string;
  accountId: string;
  account: { id: string; code: string; nameEn: string } | null;
  currency: string;
  openingBalance: string;
  glBalance: string;
  status: string;
}

interface ClearingResponse {
  account: { id: string; code: string; nameEn: string };
  glBalance: string;
  collectedTechnicianFees: string;
  receivedRemittances: string;
  expectedBalance: string;
  reconciled: boolean;
  perTechnician: { technicianId: string; technician: string; collected: string; outstanding: string }[];
}

interface RemittanceRow {
  id: string;
  remittanceNumber: string;
  technician: { id: string; code: string; fullName: string };
  amount: string;
  currency: string;
  method: "CASH" | "BANK_TRANSFER";
  reference: string | null;
  receivedAt: string | null;
  status: "DRAFT" | "RECEIVED" | "CANCELLED";
  journalEntryId: string | null;
  fees: { fee: { feeNumber: string; amount: string } }[];
}

interface Technician {
  id: string;
  code: string;
  fullName: string;
  status: string;
}

interface FeeOption {
  id: string;
  feeNumber: string;
  amount: string;
  currency: string;
  collectedAt: string | null;
}

const emptyCashForm = { kind: "CASH" as "CASH" | "BANK", code: "", nameEn: "", nameAr: "", accountId: "", currency: "EGP" };
const emptyRemittanceForm = { technicianId: "", method: "CASH" as "CASH" | "BANK_TRANSFER", amount: "", currency: "EGP", reference: "", notes: "" };

export default function CashBankPage() {
  const { hasPermission } = useAuth();
  const canManage = hasPermission("accounting.cash.manage");
  const canRemit = hasPermission("accounting.cash.remittance.record");

  const [accounts, setAccounts] = useState<GLOption[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    api<GLOption[]>("/api/accounting/accounts")
      .then((rows) => live && setAccounts(rows))
      .catch((e) => live && setError((e as Error).message));
    return () => {
      live = false;
    };
  }, []);

  const cashAccounts = useDetail<CashAccountRow[]>("/api/accounting/cash-accounts");
  const clearing = useDetail<ClearingResponse>("/api/accounting/clearing");
  const technicians = useCatalog<Technician>("/api/technicians?limit=100");

  const [showNewCash, setShowNewCash] = useState(false);
  const [cashForm, setCashForm] = useState(emptyCashForm);
  const [formError, setFormError] = useState<string | null>(null);

  const remittances = useList<RemittanceRow>("/api/accounting/remittances", 20);
  const [showNewRemittance, setShowNewRemittance] = useState(false);
  const [remittanceForm, setRemittanceForm] = useState(emptyRemittanceForm);
  const [selectedFeeIds, setSelectedFeeIds] = useState<string[]>([]);
  const [feeOptions, setFeeOptions] = useState<FeeOption[] | null>(null);
  const [feeLoading, setFeeLoading] = useState(false);
  const [receiveTarget, setReceiveTarget] = useState<RemittanceRow | null>(null);
  const [cancelTarget, setCancelTarget] = useState<RemittanceRow | null>(null);

  const reloadAll = () => {
    cashAccounts.reload();
    clearing.reload();
    remittances.reload();
  };

  const createCashAccount = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setBusy(true);
    try {
      await api("/api/accounting/cash-accounts", {
        method: "POST",
        body: JSON.stringify({
          kind: cashForm.kind,
          code: cashForm.code,
          nameEn: cashForm.nameEn,
          nameAr: cashForm.nameAr || undefined,
          accountId: cashForm.accountId,
          currency: cashForm.currency || undefined,
        }),
      });
      setShowNewCash(false);
      setCashForm(emptyCashForm);
      setNotice("Cash/bank account created.");
      cashAccounts.reload();
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // outstanding technician-collected fees for the selected technician
  useEffect(() => {
    if (!showNewRemittance || !remittanceForm.technicianId) {
      setFeeOptions(null);
      return;
    }
    let live = true;
    setFeeLoading(true);
    api<{ items: FeeOption[] }>(
      `/api/inspection-fees?status=COLLECTED&collectedBy=TECHNICIAN&technicianId=${remittanceForm.technicianId}&limit=100`
    )
      .then((res) => live && setFeeOptions(res.items))
      .catch(() => live && setFeeOptions([]))
      .finally(() => live && setFeeLoading(false));
    return () => {
      live = false;
    };
  }, [showNewRemittance, remittanceForm.technicianId]);

  const toggleFee = (feeId: string) =>
    setSelectedFeeIds((ids) => (ids.includes(feeId) ? ids.filter((i) => i !== feeId) : [...ids, feeId]));

  const selectedFeeTotal = (feeOptions ?? [])
    .filter((f) => selectedFeeIds.includes(f.id))
    .reduce((sum, f) => sum + Number(f.amount), 0);

  const createRemittance = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (selectedFeeIds.length === 0) {
      setFormError("Select at least one outstanding fee (the backend validates the set).");
      return;
    }
    setBusy(true);
    try {
      await api("/api/accounting/remittances", {
        method: "POST",
        body: JSON.stringify({
          technicianId: remittanceForm.technicianId,
          amount: Number(remittanceForm.amount || 0).toFixed(2),
          currency: remittanceForm.currency,
          method: remittanceForm.method,
          reference: remittanceForm.reference || undefined,
          notes: remittanceForm.notes || undefined,
          feeIds: selectedFeeIds,
        }),
      });
      setShowNewRemittance(false);
      setRemittanceForm(emptyRemittanceForm);
      setSelectedFeeIds([]);
      setNotice("Remittance recorded (DRAFT).");
      reloadAll();
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const receiveRemittance = async () => {
    if (!receiveTarget) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/accounting/remittances/${receiveTarget.id}/receive`, { method: "POST", body: JSON.stringify({}) });
      setReceiveTarget(null);
      setNotice("Remittance received - Dr Cash/Bank / Cr Clearing posted via the event queue.");
      reloadAll();
    } catch (err) {
      setError((err as Error).message);
      setReceiveTarget(null);
    } finally {
      setBusy(false);
    }
  };

  const cancelRemittance = async () => {
    if (!cancelTarget) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/accounting/remittances/${cancelTarget.id}/cancel`, { method: "POST", body: JSON.stringify({}) });
      setCancelTarget(null);
      setNotice("Remittance cancelled.");
      reloadAll();
    } catch (err) {
      setError((err as Error).message);
      setCancelTarget(null);
    } finally {
      setBusy(false);
    }
  };

  const cashCandidates = (accounts ?? []).filter((a) => (cashForm.kind === "CASH" ? a.isCash : a.isBank) && a.status === "ACTIVE");

  return (
    <div className="space-y-6">
      <PageHeader title="Cash &amp; Clearing" subtitle="Cash/bank accounts, the technician cash-clearing invariant and remittances">
        <div className="flex gap-2">
          {canManage ? (
            <button
              className="btn-secondary"
              onClick={() => {
                setFormError(null);
                setCashForm(emptyCashForm);
                setShowNewCash(true);
              }}
            >
              + Add cash/bank account
            </button>
          ) : null}
          {canRemit ? (
            <button
              className="btn-primary"
              onClick={() => {
                setFormError(null);
                setRemittanceForm(emptyRemittanceForm);
                setSelectedFeeIds([]);
                setShowNewRemittance(true);
              }}
            >
              + Record remittance
            </button>
          ) : null}
        </div>
      </PageHeader>

      {notice ? <SuccessBanner>{notice}</SuccessBanner> : null}
      <ErrorBanner error={error} />
      {remittances.error ? <ErrorBanner error={remittances.error} /> : null}

      {/* ---- (a) cash & bank accounts ---- */}
      <SectionCard title="Cash &amp; bank accounts" subtitle="GL-linked cash/bank books with posted balances">
        {cashAccounts.data ? (
          cashAccounts.data.length === 0 ? (
            <p className="text-sm text-slate-400">No cash/bank accounts yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200">
                <thead className="bg-slate-50">
                  <tr>
                    <th className="table-th">Kind</th>
                    <th className="table-th">Code</th>
                    <th className="table-th">Name</th>
                    <th className="table-th">GL account</th>
                    <th className="table-th">Currency</th>
                    <th className="table-th text-right">GL balance</th>
                    <th className="table-th">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {cashAccounts.data.map((a) => (
                    <tr key={a.id}>
                      <td className="table-td"><AccountingChip value={a.kind} /></td>
                      <td className="table-td font-mono text-xs font-medium">{a.code}</td>
                      <td className="table-td">{a.nameEn}</td>
                      <td className="table-td font-mono text-xs text-slate-500">
                        {a.account ? `${a.account.code} ${a.account.nameEn}` : "—"}
                      </td>
                      <td className="table-td text-xs text-slate-500">{a.currency}</td>
                      <td className="table-td whitespace-nowrap text-right font-medium text-slate-700">
                        {fmtAmount(a.glBalance, a.currency)}
                      </td>
                      <td className="table-td"><AccountingChip value={a.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : cashAccounts.error ? (
          <ErrorBanner error={cashAccounts.error} />
        ) : (
          <Spinner />
        )}
      </SectionCard>

      {/* ---- (b) technician clearing ---- */}
      <SectionCard
        title="Technician cash clearing"
        subtitle="Invariant: GL balance of 1150 = technician-collected fees − received remittances"
      >
        {clearing.data ? (
          <>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">GL balance</div>
                <div className="text-sm font-semibold text-slate-700">{fmtAmount(clearing.data.glBalance, "EGP")}</div>
              </div>
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Collected fees</div>
                <div className="text-sm font-semibold text-slate-700">{fmtAmount(clearing.data.collectedTechnicianFees, "EGP")}</div>
              </div>
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Received remittances</div>
                <div className="text-sm font-semibold text-slate-700">{fmtAmount(clearing.data.receivedRemittances, "EGP")}</div>
              </div>
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Expected balance</div>
                <div className="text-sm font-semibold text-slate-700">{fmtAmount(clearing.data.expectedBalance, "EGP")}</div>
              </div>
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Reconciled</div>
                {clearing.data.reconciled ? (
                  <span className="badge bg-emerald-100 text-emerald-700">Reconciled</span>
                ) : (
                  <span className="badge bg-red-100 text-red-700">Out of balance</span>
                )}
              </div>
            </div>
            {clearing.data.perTechnician.length > 0 ? (
              <div className="mt-4 overflow-x-auto border-t border-slate-100 pt-4">
                <table className="min-w-full divide-y divide-slate-200">
                  <thead className="bg-slate-50">
                    <tr>
                      <th className="table-th">Technician</th>
                      <th className="table-th text-right">Collected</th>
                      <th className="table-th text-right">Outstanding</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {clearing.data.perTechnician.map((t) => (
                      <tr key={t.technicianId}>
                        <td className="table-td text-slate-700">{t.technician}</td>
                        <td className="table-td text-right font-medium">{fmtAmount(t.collected, "EGP")}</td>
                        <td className="table-td text-right font-medium text-slate-700">{fmtAmount(t.outstanding, "EGP")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="mt-4 border-t border-slate-100 pt-4 text-sm text-slate-400">
                No technician-collected fees outstanding yet.
              </p>
            )}
          </>
        ) : clearing.error ? (
          <ErrorBanner error={clearing.error} />
        ) : (
          <Spinner />
        )}
      </SectionCard>

      {/* ---- (c) remittances ---- */}
      <SectionCard title="Remittances" subtitle="Technician cash returned to the company">
        <div className="mb-3 flex flex-wrap gap-2">
          <select
            className="input max-w-48"
            value={remittances.filters.technicianId ?? ""}
            onChange={(e) => remittances.setFilters({ ...remittances.filters, technicianId: e.target.value })}
          >
            <option value="">All technicians</option>
            {technicians.map((t) => (
              <option key={t.id} value={t.id}>{t.fullName}</option>
            ))}
          </select>
          <select
            className="input max-w-40"
            value={remittances.filters.status ?? ""}
            onChange={(e) => remittances.setFilters({ ...remittances.filters, status: e.target.value })}
          >
            <option value="">All statuses</option>
            {["DRAFT", "RECEIVED", "CANCELLED"].map((s) => (
              <option key={s} value={s}>{humanize(s)}</option>
            ))}
          </select>
        </div>
        {remittances.data ? (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200">
              <thead className="bg-slate-50">
                <tr>
                  <th className="table-th">Remittance</th>
                  <th className="table-th">Technician</th>
                  <th className="table-th text-right">Amount</th>
                  <th className="table-th">Method</th>
                  <th className="table-th">Fees</th>
                  <th className="table-th">Status</th>
                  <th className="table-th">Received</th>
                  {canRemit ? <th className="table-th text-right">Actions</th> : null}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {remittances.data.items.map((r) => (
                  <tr key={r.id}>
                    <td className="table-td font-mono text-xs font-medium">{r.remittanceNumber}</td>
                    <td className="table-td text-slate-700">{r.technician.fullName}</td>
                    <td className="table-td whitespace-nowrap text-right font-medium text-slate-700">
                      {fmtAmount(r.amount, r.currency)}
                    </td>
                    <td className="table-td text-xs text-slate-500">{humanize(r.method)}</td>
                    <td className="table-td max-w-48 truncate font-mono text-xs text-slate-400" title={r.fees.map((f) => f.fee.feeNumber).join(", ")}>
                      {r.fees.map((f) => f.fee.feeNumber).join(", ") || "—"}
                    </td>
                    <td className="table-td"><AccountingChip value={r.status} /></td>
                    <td className="table-td text-xs text-slate-500">{r.receivedAt ? fmtDateTime(r.receivedAt) : "—"}</td>
                    {canRemit ? (
                      <td className="table-td text-right">
                        <div className="flex justify-end gap-1.5">
                          {r.status === "DRAFT" ? (
                            <>
                              <button className="btn-secondary !px-2.5 !py-1 text-xs" disabled={busy} onClick={() => setReceiveTarget(r)}>
                                Receive
                              </button>
                              <button className="btn-danger !px-2.5 !py-1 text-xs" disabled={busy} onClick={() => setCancelTarget(r)}>
                                Cancel
                              </button>
                            </>
                          ) : (
                            r.journalEntryId ? (
                              <Link className="text-xs text-blue-700 hover:underline" to={`/accounting/journal-entries/${r.journalEntryId}`}>
                                Journal entry →
                              </Link>
                            ) : null
                          )}
                        </div>
                      </td>
                    ) : null}
                  </tr>
                ))}
                {remittances.data.items.length === 0 ? (
                  <EmptyRow colSpan={canRemit ? 8 : 7} label="No remittances recorded yet" />
                ) : null}
              </tbody>
            </table>
            <Pagination page={remittances.page} limit={remittances.data.limit} total={remittances.data.total} onPageChange={remittances.setPage} />
          </div>
        ) : (
          <Spinner />
        )}
      </SectionCard>

      {/* ---- modals ---- */}
      {showNewCash ? (
        <Modal title="New cash/bank account" onClose={() => setShowNewCash(false)}>
          <form onSubmit={createCashAccount}>
            <ErrorBanner error={formError} />
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Kind" hint="CASH links to an isCash GL account (e.g. 1101), BANK to isBank (e.g. 1110)">
                <select
                  className="input"
                  required
                  value={cashForm.kind}
                  onChange={(e) => setCashForm({ ...cashForm, kind: e.target.value as "CASH" | "BANK", accountId: "" })}
                >
                  <option value="CASH">Cash</option>
                  <option value="BANK">Bank</option>
                </select>
              </Field>
              <Field label="Code">
                <input
                  className="input"
                  required
                  maxLength={20}
                  placeholder="e.g. CASH-01"
                  value={cashForm.code}
                  onChange={(e) => setCashForm({ ...cashForm, code: e.target.value })}
                />
              </Field>
            </div>
            <div className="mt-3">
              <Field label="Name (English)">
                <input
                  className="input"
                  required
                  maxLength={120}
                  value={cashForm.nameEn}
                  onChange={(e) => setCashForm({ ...cashForm, nameEn: e.target.value })}
                />
              </Field>
            </div>
            <div className="mt-3">
              <Field label="Name (Arabic, optional)">
                <input
                  className="input"
                  maxLength={120}
                  dir="rtl"
                  value={cashForm.nameAr}
                  onChange={(e) => setCashForm({ ...cashForm, nameAr: e.target.value })}
                />
              </Field>
            </div>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <Field label="Linked GL account">
                <select
                  className="input"
                  required
                  value={cashForm.accountId}
                  onChange={(e) => setCashForm({ ...cashForm, accountId: e.target.value })}
                >
                  <option value="">Select a GL account…</option>
                  {(accounts ?? []).filter((a) => (cashForm.kind === "CASH" ? a.isCash : a.isBank) && a.status === "ACTIVE").map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.code} — {a.nameEn}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Currency">
                <input
                  className="input"
                  maxLength={3}
                  value={cashForm.currency}
                  onChange={(e) => setCashForm({ ...cashForm, currency: e.target.value.toUpperCase() })}
                />
              </Field>
            </div>
            {cashCandidates.length === 0 ? (
              <p className="mt-2 text-xs text-amber-700">
                No {cashForm.kind === "CASH" ? "isCash" : "isBank"} GL account available - link the right kind of account.
              </p>
            ) : null}
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" className="btn-secondary" onClick={() => setShowNewCash(false)} disabled={busy}>
                Cancel
              </button>
              <button type="submit" className="btn-primary" disabled={busy}>
                {busy ? "Saving…" : "Create account"}
              </button>
            </div>
          </form>
        </Modal>
      ) : null}

      {showNewRemittance ? (
        <Modal title="Record technician cash remittance" onClose={() => setShowNewRemittance(false)} wide>
          <form onSubmit={createRemittance}>
            <ErrorBanner error={formError} />
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Technician (ACTIVE)">
                <select
                  className="input"
                  required
                  value={remittanceForm.technicianId}
                  onChange={(e) => {
                    setRemittanceForm({ ...remittanceForm, technicianId: e.target.value });
                    setSelectedFeeIds([]);
                  }}
                >
                  <option value="">Select a technician…</option>
                  {technicians.filter((t) => t.status === "ACTIVE").map((t) => (
                    <option key={t.id} value={t.id}>{t.fullName} ({t.code})</option>
                  ))}
                </select>
              </Field>
              <Field label="Method">
                <select
                  className="input"
                  required
                  value={remittanceForm.method}
                  onChange={(e) => setRemittanceForm({ ...remittanceForm, method: e.target.value as "CASH" | "BANK_TRANSFER" })}
                >
                  <option value="CASH">Cash</option>
                  <option value="BANK_TRANSFER">Bank transfer</option>
                </select>
              </Field>
              <Field label="Amount" hint="Must not exceed the selected fees' outstanding total">
                <input
                  className="input"
                  required
                  inputMode="decimal"
                  step="0.01"
                  min="0"
                  placeholder="e.g. 500.00"
                  value={remittanceForm.amount}
                  onChange={(e) => setRemittanceForm({ ...remittanceForm, amount: e.target.value })}
                />
              </Field>
              <Field label="Currency">
                <input
                  className="input"
                  maxLength={3}
                  value={remittanceForm.currency}
                  onChange={(e) => setRemittanceForm({ ...remittanceForm, currency: e.target.value.toUpperCase() })}
                />
              </Field>
              <Field label="Reference (optional)">
                <input
                  className="input"
                  maxLength={200}
                  value={remittanceForm.reference}
                  onChange={(e) => setRemittanceForm({ ...remittanceForm, reference: e.target.value })}
                />
              </Field>
              <Field label="Notes (optional)">
                <input
                  className="input"
                  maxLength={200}
                  value={remittanceForm.notes}
                  onChange={(e) => setRemittanceForm({ ...remittanceForm, notes: e.target.value })}
                />
              </Field>
            </div>

            <div className="mt-4">
              <label className="label">Outstanding collected fees ({selectedFeeIds.length} selected · {fmtAmount(selectedFeeTotal.toFixed(2), "EGP")})</label>
              {feeLoading ? (
                <Spinner label="Loading outstanding fees…" />
              ) : !remittanceForm.technicianId ? (
                <p className="text-sm text-slate-400">Select a technician to list their outstanding collected fees.</p>
              ) : (feeOptions ?? []).length === 0 ? (
                <p className="text-sm text-slate-400">No outstanding technician-collected fees for this technician.</p>
              ) : (
                <div className="max-h-56 overflow-y-auto rounded border border-slate-200">
                  {(feeOptions ?? []).map((f) => (
                    <label key={f.id} className="flex items-center justify-between gap-2 border-b border-slate-100 px-3 py-2 text-sm last:border-b-0">
                      <span className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={selectedFeeIds.includes(f.id)}
                          onChange={() => toggleFee(f.id)}
                        />
                        <span className="font-mono text-xs">{f.feeNumber}</span>
                      </span>
                      <span className="font-medium text-slate-700">{fmtAmount(f.amount, f.currency)}</span>
                    </label>
                  ))}
                </div>
              )}
              <p className="mt-1 text-xs text-slate-400">
                Only fees already tied to another remittance are rejected by the backend (FEE_ALREADY_REMITTED).
              </p>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button type="button" className="btn-secondary" onClick={() => setShowNewRemittance(false)} disabled={busy}>
                Cancel
              </button>
              <button
                type="submit"
                className="btn-primary"
                disabled={busy || !remittanceForm.technicianId || selectedFeeIds.length === 0 || !(Number(remittanceForm.amount) > 0)}
              >
                {busy ? "Saving…" : "Record remittance"}
              </button>
            </div>
          </form>
        </Modal>
      ) : null}

      {receiveTarget ? (
        <ConfirmDialog
          title={`Receive remittance ${receiveTarget.remittanceNumber}?`}
          message={`${fmtAmount(receiveTarget.amount, receiveTarget.currency)} from ${receiveTarget.technician.fullName} - the event queue posts Dr Cash/Bank / Cr Clearing.`}
          confirmLabel="Receive"
          onConfirm={receiveRemittance}
          onCancel={() => setReceiveTarget(null)}
          busy={busy}
        />
      ) : null}

      {cancelTarget ? (
        <ConfirmDialog
          title={`Cancel remittance ${cancelTarget.remittanceNumber}?`}
          message="Only DRAFT remittances can be cancelled; the selected fees become available again."
          confirmLabel="Cancel remittance"
          danger
          onConfirm={cancelRemittance}
          onCancel={() => setCancelTarget(null)}
          busy={busy}
        />
      ) : null}
    </div>
  );
}
