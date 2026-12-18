// PART 06 - Payments to suppliers, technicians and other payees.
// Payments >= the configured threshold wait in PENDING_APPROVAL and must
// be approved by another user (four-eyes). Posting allocates FIFO to open
// supplier bills / technician items; OTHER payees book an expense.
import { useCallback, useEffect, useState } from "react";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ErrorBanner, Field, Modal, Pagination, Spinner } from "../../components/ui";
import { EmptyRow, PageHeader, fmtDate } from "../../components/master";
import { Drawer, FinChip, KV, ReasonDialog, JournalLink, money, useAction, useOptions, customerOptionLabel } from "../../components/finance";

interface AllocRow {
  id: string;
  targetType: string;
  targetId: string;
  targetNumber: string | null;
  amount: string;
}

interface PaymentRow {
  id: string;
  paymentNumber: string;
  status: string;
  payeeType: "SUPPLIER" | "TECHNICIAN" | "OTHER";
  supplierId: string | null;
  technicianId: string | null;
  payeeName: string | null;
  amount: string;
  currency: string;
  paymentDate: string | null;
  method: "CASH" | "BANK";
  reference: string | null;
  notes: string | null;
  approvalRequired: boolean;
  approvalReason: string | null;
  unallocatedAmount: string | null;
  journalEntryId: string | null;
  rejectionReason: string | null;
  reversalReason: string | null;
  createdAt: string;
  allocations?: AllocRow[];
  supplier?: { id: string; code: string; name: string } | null;
  technician?: { id: string; code: string; fullName: string } | null;
  journalEntryNumber?: string | null;
}

interface Paged {
  items: PaymentRow[];
  total: number;
  limit: number;
  page: number;
}

interface AccountOpt {
  id: string;
  code: string;
  nameEn: string;
}

const STATUSES = ["PENDING_APPROVAL", "APPROVED", "POSTED", "REJECTED", "REVERSED", "DRAFT"];
const today = () => new Date().toISOString().slice(0, 10);

export default function PaymentsPage() {
  const { hasPermission } = useAuth();
  const suppliers = useOptions(hasPermission("suppliers.read") ? "/api/suppliers?limit=200" : null);
  const technicians = useOptions(hasPermission("technicians.read") ? "/api/technicians?limit=200" : null);
  const cashAccounts = useOptions(hasPermission("accounting.cash.view") ? "/api/accounting/cash-accounts" : null);
  const canPickAccount = hasPermission("settings.read");
  const [expenseAccounts, setExpenseAccounts] = useState<AccountOpt[]>([]);
  const [data, setData] = useState<Paged | null>(null);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("");
  const [payeeType, setPayeeType] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState<PaymentRow | null>(null);
  const [reverseFor, setReverseFor] = useState<PaymentRow | null>(null);
  const [rejectFor, setRejectFor] = useState<PaymentRow | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { busy, error: actionError, run } = useAction();
  const empty = { payeeType: "SUPPLIER", supplierId: "", technicianId: "", payeeName: "", expenseAccountCode: "5390", amount: "", method: "CASH", cashBankAccountId: "", paymentDate: today(), reference: "", notes: "", override: false, overrideReason: "" };
  const [form, setForm] = useState(empty);

  useEffect(() => {
    if (!canPickAccount) return;
    api<AccountOpt[]>("/api/finance/accounts-by-type?type=EXPENSE")
      .then(setExpenseAccounts)
      .catch(() => setExpenseAccounts([]));
  }, [canPickAccount]);

  const load = useCallback(() => {
    const p = new URLSearchParams({ page: String(page), limit: "20" });
    if (status) p.set("status", status);
    if (payeeType) p.set("payeeType", payeeType);
    api<Paged>(`/api/finance/payments?${p}`)
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, [page, status, payeeType]);
  useEffect(() => {
    load();
  }, [load]);

  const openDetail = async (id: string) => {
    try {
      setSel(await api<PaymentRow>(`/api/finance/payments/${id}`));
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const payeeLabel = (r: PaymentRow) => {
    if (r.supplier) return `${r.supplier.name} (${r.supplier.code})`;
    if (r.technician) return `${r.technician.fullName} (${r.technician.code})`;
    return r.payeeName || "-";
  };

  const create = async () => {
    const body: Record<string, unknown> = {
      payeeType: form.payeeType,
      amount: form.amount,
      method: form.method,
      paymentDate: form.paymentDate,
    };
    if (form.payeeType === "SUPPLIER") body.supplierId = form.supplierId;
    if (form.payeeType === "TECHNICIAN") body.technicianId = form.technicianId;
    if (form.payeeType === "OTHER") {
      body.payeeName = form.payeeName;
      body.expenseAccountCode = form.expenseAccountCode;
    }
    if (form.cashBankAccountId) body.cashBankAccountId = form.cashBankAccountId;
    if (form.reference) body.reference = form.reference;
    if (form.notes) body.notes = form.notes;
    if (form.override) {
      body.overrideApprovalThreshold = true;
      body.overrideReason = form.overrideReason;
    }
    const done = await run(() => api("/api/finance/payments", { method: "POST", body: JSON.stringify(body) }));
    if (done) {
      setOpen(false);
      setForm(empty);
      setNotice("Payment saved. If its amount reaches the approval threshold it is waiting for a second user's approval before it can be posted.");
      load();
    }
  };

  const act = async (r: PaymentRow, action: string, body: unknown, msg: string) => {
    const done = await run(() => api(`/api/finance/payments/${r.id}/${action}`, { method: "POST", body: JSON.stringify(body ?? {}) }));
    if (done) {
      setNotice(`${r.paymentNumber}: ${msg}`);
      load();
      openDetail(r.id);
    }
    return done;
  };

  const canCreate = form.payeeType === "SUPPLIER" ? !!form.supplierId : form.payeeType === "TECHNICIAN" ? !!form.technicianId : !!form.payeeName.trim();

  return (
    <div>
      <PageHeader title="Payments" subtitle="Supplier, technician and other payments. Large payments need a second approver before posting.">
        {hasPermission("payments.create") ? (
          <button className="btn-primary" onClick={() => setOpen(true)}>
            + New payment
          </button>
        ) : null}
      </PageHeader>
      {error ? <ErrorBanner error={error} /> : null}
      {actionError ? <ErrorBanner error={actionError} /> : null}
      {notice ? <div className="mb-3 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{notice}</div> : null}
      <div className="mb-4 flex flex-wrap gap-2">
        <select className="input max-w-48" value={status} onChange={(e) => (setPage(1), setStatus(e.target.value))}>
          <option value="">All statuses</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {s.replace(/_/g, " ").toLowerCase()}
            </option>
          ))}
        </select>
        <select className="input max-w-44" value={payeeType} onChange={(e) => (setPage(1), setPayeeType(e.target.value))}>
          <option value="">All payee types</option>
          <option value="SUPPLIER">Suppliers</option>
          <option value="TECHNICIAN">Technicians</option>
          <option value="OTHER">Other</option>
        </select>
      </div>
      {data ? (
        <div className="card overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200">
            <thead className="bg-slate-50">
              <tr>
                <th className="table-th">Payment</th>
                <th className="table-th">Payee</th>
                <th className="table-th">Method</th>
                <th className="table-th text-right">Amount</th>
                <th className="table-th">Date</th>
                <th className="table-th">Status</th>
                <th className="table-th"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.items.map((r) => (
                <tr key={r.id} className="cursor-pointer hover:bg-slate-50" onClick={() => openDetail(r.id)}>
                  <td className="table-td font-mono text-xs">{r.paymentNumber}</td>
                  <td className="table-td">
                    <div>{payeeLabel(r)}</div>
                    <div className="text-xs text-slate-400">{r.payeeType.toLowerCase()}</div>
                  </td>
                  <td className="table-td text-xs">{r.method.toLowerCase()}</td>
                  <td className="table-td text-right font-medium">
                    {money(r.amount)} {r.currency}
                  </td>
                  <td className="table-td text-slate-600">{fmtDate(r.paymentDate ?? r.createdAt)}</td>
                  <td className="table-td">
                    <FinChip value={r.status} />
                  </td>
                  <td className="table-td text-right" onClick={(e) => e.stopPropagation()}>
                    {r.status === "PENDING_APPROVAL" && hasPermission("payments.approve") ? (
                      <span className="space-x-1">
                        <button className="btn-primary !px-3 !py-1 text-xs" disabled={busy} onClick={() => act(r, "approve", {}, "approved.")}>
                          Approve
                        </button>
                        <button className="btn-danger !px-3 !py-1 text-xs" onClick={() => setRejectFor(r)}>
                          Reject
                        </button>
                      </span>
                    ) : null}
                    {r.status === "APPROVED" && hasPermission("payments.post") ? (
                      <button className="btn-primary !px-3 !py-1 text-xs" disabled={busy} onClick={() => act(r, "post", {}, "posted.")}>
                        Post
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
              {data.items.length === 0 ? <EmptyRow colSpan={7} label="No payments" /> : null}
            </tbody>
          </table>
          <Pagination page={page} limit={data.limit} total={data.total} onPageChange={setPage} />
        </div>
      ) : !error ? (
        <Spinner />
      ) : null}

      {open ? (
        <Modal title="New payment" onClose={() => setOpen(false)} wide>
          <ErrorBanner error={actionError} />
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Payee type">
              <select className="input" value={form.payeeType} onChange={(e) => setForm({ ...form, payeeType: e.target.value })}>
                <option value="SUPPLIER">Supplier</option>
                <option value="TECHNICIAN">Technician</option>
                <option value="OTHER">Other payee</option>
              </select>
            </Field>
            {form.payeeType === "SUPPLIER" ? (
              <Field label="Supplier">
                <select className="input" value={form.supplierId} onChange={(e) => setForm({ ...form, supplierId: e.target.value })}>
                  <option value="">Select supplier...</option>
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {customerOptionLabel(s)}
                    </option>
                  ))}
                </select>
              </Field>
            ) : form.payeeType === "TECHNICIAN" ? (
              <Field label="Technician">
                <select className="input" value={form.technicianId} onChange={(e) => setForm({ ...form, technicianId: e.target.value })}>
                  <option value="">Select technician...</option>
                  {technicians.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.fullName} ({t.code})
                    </option>
                  ))}
                </select>
              </Field>
            ) : (
              <Field label="Payee name">
                <input className="input" value={form.payeeName} onChange={(e) => setForm({ ...form, payeeName: e.target.value })} />
              </Field>
            )}
            {form.payeeType === "OTHER" ? (
              <Field label="Expense account" hint="Posted as an expense (Dr) against cash/bank (Cr).">
                {expenseAccounts.length ? (
                  <select className="input" value={form.expenseAccountCode} onChange={(e) => setForm({ ...form, expenseAccountCode: e.target.value })}>
                    {expenseAccounts.map((a) => (
                      <option key={a.id} value={a.code}>
                        {a.code} {a.nameEn}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input className="input" value={form.expenseAccountCode} onChange={(e) => setForm({ ...form, expenseAccountCode: e.target.value })} />
                )}
              </Field>
            ) : null}
            <Field label="Amount (EGP)">
              <input className="input" inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
            </Field>
            <Field label="Method">
              <select className="input" value={form.method} onChange={(e) => setForm({ ...form, method: e.target.value })}>
                <option value="CASH">Cash</option>
                <option value="BANK">Bank</option>
              </select>
            </Field>
            {cashAccounts.length ? (
              <Field label="Cash / bank account">
                <select className="input" value={form.cashBankAccountId} onChange={(e) => setForm({ ...form, cashBankAccountId: e.target.value })}>
                  <option value="">Default</option>
                  {cashAccounts
                    .filter((a) => a.kind === form.method)
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.code} {a.nameEn}
                      </option>
                    ))}
                </select>
              </Field>
            ) : null}
            <Field label="Date">
              <input className="input" type="date" value={form.paymentDate} onChange={(e) => setForm({ ...form, paymentDate: e.target.value })} />
            </Field>
            <Field label="Reference">
              <input className="input" value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} />
            </Field>
            <Field label="Notes">
              <input className="input" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
            </Field>
            {hasPermission("payments.override_limit") ? (
              <div className="sm:col-span-2 rounded border border-amber-200 bg-amber-50 p-3 text-sm">
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={form.override} onChange={(e) => setForm({ ...form, override: e.target.checked })} />
                  Skip approval even if above the threshold (audited override)
                </label>
                {form.override ? <textarea className="input mt-2" rows={2} placeholder="Override reason (required)" value={form.overrideReason} onChange={(e) => setForm({ ...form, overrideReason: e.target.value })} /> : null}
              </div>
            ) : null}
          </div>
          <div className="mt-4 flex justify-end gap-2">
            <button className="btn-secondary" onClick={() => setOpen(false)} disabled={busy}>
              Cancel
            </button>
            <button className="btn-primary" disabled={busy || !canCreate || !form.amount || (form.override && form.overrideReason.trim().length < 3)} onClick={create}>
              {busy ? "Saving..." : "Save payment"}
            </button>
          </div>
        </Modal>
      ) : null}

      {sel ? (
        <Drawer title={`Payment ${sel.paymentNumber}`} onClose={() => setSel(null)} wide>
          <div className="mb-3 flex items-center gap-2">
            <FinChip value={sel.status} />
            {sel.status === "PENDING_APPROVAL" && hasPermission("payments.approve") ? (
              <>
                <button className="btn-primary !py-1 text-xs" disabled={busy} onClick={() => act(sel, "approve", {}, "approved.")}>
                  Approve
                </button>
                <button className="btn-danger !py-1 text-xs" onClick={() => setRejectFor(sel)}>
                  Reject
                </button>
              </>
            ) : null}
            {sel.status === "APPROVED" && hasPermission("payments.post") ? (
              <button className="btn-primary !py-1 text-xs" disabled={busy} onClick={() => act(sel, "post", {}, "posted.")}>
                Post payment
              </button>
            ) : null}
            {(sel.status === "POSTED" || sel.status === "APPROVED") && hasPermission("payments.reverse") ? (
              <button className="btn-danger !py-1 text-xs" onClick={() => setReverseFor(sel)}>
                Reverse
              </button>
            ) : null}
          </div>
          <ErrorBanner error={actionError} />
          <KV label="Payee">{payeeLabel(sel)}</KV>
          <KV label="Payee type">{sel.payeeType.toLowerCase()}</KV>
          <KV label="Amount">{money(sel.amount)} {sel.currency}</KV>
          <KV label="Method">{sel.method.toLowerCase()}</KV>
          <KV label="Date">{fmtDate(sel.paymentDate ?? sel.createdAt)}</KV>
          {sel.reference ? <KV label="Reference">{sel.reference}</KV> : null}
          {sel.notes ? <KV label="Notes">{sel.notes}</KV> : null}
          <KV label="Approval">{sel.approvalRequired ? "Required (four-eyes)" : "Not required"}</KV>
          {sel.approvalReason ? <KV label="Override reason">{sel.approvalReason}</KV> : null}
          {sel.rejectionReason ? <KV label="Rejected">{sel.rejectionReason}</KV> : null}
          {sel.reversalReason ? <KV label="Reversal">{sel.reversalReason}</KV> : null}
          <KV label="Journal">{sel.journalEntryId ? <JournalLink id={sel.journalEntryId} /> : sel.status === "POSTED" ? <JournalLink id="x" number="open" /> : "-"}</KV>
          <h3 className="mb-2 mt-4 text-xs font-semibold uppercase text-slate-500">Allocations</h3>
          {sel.allocations && sel.allocations.length ? (
            <table className="min-w-full text-sm">
              <thead>
                <tr>
                  <th className="table-th">Target</th>
                  <th className="table-th">Number</th>
                  <th className="table-th text-right">Amount</th>
                </tr>
              </thead>
              <tbody>
                {sel.allocations.map((a) => (
                  <tr key={a.id}>
                    <td className="table-td">{a.targetType.replace(/_/g, " ").toLowerCase()}</td>
                    <td className="table-td font-mono text-xs">{a.targetNumber ?? a.targetId.slice(0, 8)}</td>
                    <td className="table-td text-right">{money(a.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="text-xs text-slate-400">{sel.status === "POSTED" ? "No allocations." : "Allocated FIFO to open items when posted."}</p>
          )}
        </Drawer>
      ) : null}

      {reverseFor ? (
        <ReasonDialog
          title={`Reverse payment ${reverseFor.paymentNumber}`}
          message="Reverses the journal entry (mirror) and reopens the supplier bills / technician items it paid."
          confirmLabel="Reverse payment"
          danger
          busy={busy}
          onCancel={() => setReverseFor(null)}
          onConfirm={async (reason) => {
            const r = reverseFor;
            const done = await run(() => api(`/api/finance/payments/${r.id}/reverse`, { method: "POST", body: JSON.stringify({ reason }) }));
            if (done) {
              setReverseFor(null);
              setSel(null);
              setNotice(`Payment ${r.paymentNumber} reversed.`);
              load();
            }
          }}
        />
      ) : null}

      {rejectFor ? (
        <ReasonDialog
          title={`Reject payment ${rejectFor.paymentNumber}`}
          confirmLabel="Reject payment"
          danger
          busy={busy}
          onCancel={() => setRejectFor(null)}
          onConfirm={async (reason) => {
            const r = rejectFor;
            const done = await run(() => api(`/api/finance/payments/${r.id}/reject`, { method: "POST", body: JSON.stringify({ reason }) }));
            if (done) {
              setRejectFor(null);
              setSel(null);
              setNotice(`Payment ${r.paymentNumber} rejected.`);
              load();
            }
          }}
        />
      ) : null}
    </div>
  );
}
