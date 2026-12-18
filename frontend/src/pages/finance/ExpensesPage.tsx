// PART 06 - Operating expenses paid immediately. Draft -> submit (auto-
// approved below the threshold, else four-eyes) -> post. Posting: Dr
// expense account (category) + Dr input VAT / Cr cash/bank. A receipt
// file is required before posting.
import { useEffect, useState } from "react";
import { api, uploadFile } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ErrorBanner, Field, Modal, Pagination, Spinner } from "../../components/ui";
import { EmptyRow, PageHeader, fmtDate } from "../../components/master";
import { AttachmentPanel, Drawer, FinChip, JournalLink, KV, ReasonDialog, money, useAction, useOptions, customerOptionLabel, type OptionRow } from "../../components/finance";

interface ExpenseRow {
  id: string;
  expenseNumber: string;
  categoryId: string;
  payeeType: "SUPPLIER" | "TECHNICIAN" | "OTHER";
  supplierId: string | null;
  technicianId: string | null;
  payeeName: string | null;
  amount: string;
  taxAmount: string;
  total: string;
  currency: string;
  expenseDate: string;
  method: "CASH" | "BANK";
  reference: string | null;
  description: string | null;
  status: string;
  approvalRequired: boolean;
  approvalReason: string | null;
  voidReason: string | null;
  journalEntryId: string | null;
  category?: { code: string; nameEn: string } | null;
  supplier?: { code: string; name: string } | null;
  technician?: { code: string; fullName: string } | null;
}

interface Paged {
  items: ExpenseRow[];
  total: number;
  limit: number;
  page: number;
}

const STATUSES = ["DRAFT", "PENDING_APPROVAL", "APPROVED", "POSTED", "REVERSED", "VOID"];
const today = () => new Date().toISOString().slice(0, 10);

export default function ExpensesPage() {
  const { hasPermission } = useAuth();
  const [categories, setCategories] = useState<OptionRow[]>([]);
  useEffect(() => {
    if (!hasPermission("expenses.view")) return;
    api<OptionRow[]>("/api/finance/expense-categories")
      .then((r) => setCategories(Array.isArray(r) ? r : []))
      .catch(() => setCategories([]));
  }, [hasPermission]);
  const suppliers = useOptions(hasPermission("suppliers.read") ? "/api/suppliers?limit=200" : null);
  const technicians = useOptions(hasPermission("technicians.read") ? "/api/technicians?limit=200" : null);
  const cashAccounts = useOptions(hasPermission("accounting.cash.view") ? "/api/accounting/cash-accounts" : null);
  const [data, setData] = useState<Paged | null>(null);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState<ExpenseRow | null>(null);
  const [reverseFor, setReverseFor] = useState<ExpenseRow | null>(null);
  const [voidFor, setVoidFor] = useState<ExpenseRow | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { busy, error: actionError, run } = useAction();
  const empty = { categoryId: "", payeeType: "OTHER", supplierId: "", technicianId: "", payeeName: "", amount: "", taxAmount: "", expenseDate: today(), method: "CASH", cashBankAccountId: "", reference: "", description: "" };
  const [form, setForm] = useState(empty);
  const [receipt, setReceipt] = useState<{ id: string; originalName: string } | null>(null);
  const [uploading, setUploading] = useState(false);

  useEffect(() => {
    const p = new URLSearchParams({ page: String(page), limit: "20" });
    if (status) p.set("status", status);
    if (categoryId) p.set("categoryId", categoryId);
    api<Paged>(`/api/finance/expenses?${p}`)
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, [page, status, categoryId]);

  const reload = () => setPage((x) => x);

  const categoryLabel = (e: ExpenseRow) => (e.category ? `${e.category.nameEn}` : categories.find((c) => c.id === e.categoryId)?.nameEn ?? "-");
  const payeeLabel = (e: ExpenseRow) => (e.supplier ? e.supplier.name : e.technician ? e.technician.fullName : e.payeeName || "-");

  const openDetail = async (id: string) => {
    try {
      setSel(await api<ExpenseRow>(`/api/finance/expenses/${id}`));
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const create = async () => {
    const body: Record<string, unknown> = {
      categoryId: form.categoryId,
      payeeType: form.payeeType,
      amount: form.amount,
      expenseDate: form.expenseDate,
      method: form.method,
    };
    if (form.payeeType === "SUPPLIER") body.supplierId = form.supplierId;
    if (form.payeeType === "TECHNICIAN") body.technicianId = form.technicianId;
    if (form.payeeType === "OTHER") body.payeeName = form.payeeName;
    if (form.taxAmount) body.taxAmount = form.taxAmount;
    if (form.cashBankAccountId) body.cashBankAccountId = form.cashBankAccountId;
    if (form.reference) body.reference = form.reference;
    if (form.description) body.description = form.description;
    if (receipt) body.attachmentFileId = receipt.id;
    const done = await run(() => api("/api/finance/expenses", { method: "POST", body: JSON.stringify(body) }));
    if (done) {
      setOpen(false);
      setForm(empty);
      setReceipt(null);
      setNotice("Expense saved as draft. Submit it for approval.");
      reload();
    }
  };

  const act = async (e: ExpenseRow, action: string, body: unknown, msg: string) => {
    const done = await run(() => api(`/api/finance/expenses/${e.id}/${action}`, { method: "POST", body: JSON.stringify(body ?? {}) }));
    if (done) {
      setNotice(`${e.expenseNumber}: ${msg}`);
      reload();
      openDetail(e.id);
    }
    return done;
  };

  const canSave = form.categoryId && form.amount && (form.payeeType === "SUPPLIER" ? form.supplierId : form.payeeType === "TECHNICIAN" ? form.technicianId : form.payeeName.trim());

  return (
    <div>
      <PageHeader title="Expenses" subtitle="Operating expenses paid on the spot (rent, fuel, office supplies, tools...). Each needs a receipt before it can be posted.">
        {hasPermission("expenses.create") ? (
          <button className="btn-primary" onClick={() => setOpen(true)}>
            + New expense
          </button>
        ) : null}
      </PageHeader>
      {error ? <ErrorBanner error={error} /> : null}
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
        <select className="input max-w-60" value={categoryId} onChange={(e) => (setPage(1), setCategoryId(e.target.value))}>
          <option value="">All categories</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.nameEn}
            </option>
          ))}
        </select>
      </div>
      {data ? (
        <div className="card overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200">
            <thead className="bg-slate-50">
              <tr>
                <th className="table-th">Expense</th>
                <th className="table-th">Category</th>
                <th className="table-th">Payee</th>
                <th className="table-th">Date</th>
                <th className="table-th">Method</th>
                <th className="table-th text-right">Total</th>
                <th className="table-th">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.items.map((e) => (
                <tr key={e.id} className="cursor-pointer hover:bg-slate-50" onClick={() => openDetail(e.id)}>
                  <td className="table-td font-mono text-xs">{e.expenseNumber}</td>
                  <td className="table-td">{categoryLabel(e)}</td>
                  <td className="table-td">{payeeLabel(e)}</td>
                  <td className="table-td text-slate-600">{fmtDate(e.expenseDate)}</td>
                  <td className="table-td text-xs">{e.method.toLowerCase()}</td>
                  <td className="table-td text-right font-medium">
                    {money(e.total)} {e.currency}
                  </td>
                  <td className="table-td">
                    <FinChip value={e.status} />
                  </td>
                </tr>
              ))}
              {data.items.length === 0 ? <EmptyRow colSpan={7} label="No expenses" /> : null}
            </tbody>
          </table>
          <Pagination page={page} limit={data.limit} total={data.total} onPageChange={setPage} />
        </div>
      ) : !error ? (
        <Spinner />
      ) : null}

      {open ? (
        <Modal title="New expense" onClose={() => setOpen(false)} wide>
          <ErrorBanner error={actionError} />
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Category">
              <select className="input" value={form.categoryId} onChange={(e) => setForm({ ...form, categoryId: e.target.value })}>
                <option value="">Select category...</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.nameEn}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Payee type">
              <select className="input" value={form.payeeType} onChange={(e) => setForm({ ...form, payeeType: e.target.value })}>
                <option value="OTHER">Other</option>
                <option value="SUPPLIER">Supplier</option>
                <option value="TECHNICIAN">Technician</option>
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
            <Field label="Amount (EGP)">
              <input className="input" inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
            </Field>
            <Field label="VAT amount (included)">
              <input className="input" inputMode="decimal" value={form.taxAmount} onChange={(e) => setForm({ ...form, taxAmount: e.target.value })} />
            </Field>
            <Field label="Date">
              <input className="input" type="date" value={form.expenseDate} onChange={(e) => setForm({ ...form, expenseDate: e.target.value })} />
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
            <Field label="Reference">
              <input className="input" value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} />
            </Field>
            <Field label="Description">
              <input className="input" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
            </Field>
            <div className="sm:col-span-2">
              <label className="label">Receipt (photo / PDF)</label>
              <label className="btn-secondary inline-flex cursor-pointer !py-1.5 text-xs">
                {uploading ? "Uploading..." : receipt ? `Replace (${receipt.originalName})` : "+ Attach receipt"}
                <input
                  type="file"
                  className="hidden"
                  disabled={uploading}
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (!f) return;
                    setUploading(true);
                    try {
                      setReceipt(await uploadFile(f));
                    } catch (err) {
                      setNotice(null);
                      setError((err as Error).message);
                    } finally {
                      setUploading(false);
                    }
                  }}
                />
              </label>
              {receipt ? <span className="ml-2 text-xs text-emerald-700">Attached</span> : <span className="ml-2 text-xs text-amber-700">Required before posting</span>}
            </div>
          </div>
          <div className="mt-4 flex justify-end gap-2">
            <button className="btn-secondary" onClick={() => setOpen(false)} disabled={busy}>
              Cancel
            </button>
            <button className="btn-primary" disabled={busy || !canSave} onClick={create}>
              {busy ? "Saving..." : "Save draft expense"}
            </button>
          </div>
        </Modal>
      ) : null}

      {sel ? (
        <Drawer title={`Expense ${sel.expenseNumber}`} onClose={() => setSel(null)} wide>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <FinChip value={sel.status} />
            {sel.status === "DRAFT" && hasPermission("expenses.update") ? (
              <button className="btn-primary !py-1 text-xs" disabled={busy} onClick={() => act(sel, "submit", {}, "submitted.")}>
                Submit
              </button>
            ) : null}
            {sel.status === "PENDING_APPROVAL" && hasPermission("expenses.approve") ? (
              <button className="btn-primary !py-1 text-xs" disabled={busy} onClick={() => act(sel, "approve", {}, "approved.")}>
                Approve
              </button>
            ) : null}
            {sel.status === "APPROVED" && hasPermission("expenses.post") ? (
              <button className="btn-primary !py-1 text-xs" disabled={busy} onClick={() => act(sel, "post", {}, "posted.")}>
                Post expense
              </button>
            ) : null}
            {sel.status === "POSTED" && hasPermission("expenses.reverse") ? (
              <button className="btn-danger !py-1 text-xs" onClick={() => setReverseFor(sel)}>
                Reverse
              </button>
            ) : null}
            {["DRAFT", "PENDING_APPROVAL", "APPROVED"].includes(sel.status) && hasPermission("expenses.update") ? (
              <button className="btn-danger !py-1 text-xs" onClick={() => setVoidFor(sel)}>
                Void
              </button>
            ) : null}
          </div>
          <ErrorBanner error={actionError} />
          <KV label="Category">{categoryLabel(sel)}</KV>
          <KV label="Payee">{payeeLabel(sel)}</KV>
          <KV label="Date">{fmtDate(sel.expenseDate)}</KV>
          <KV label="Method">{sel.method.toLowerCase()}</KV>
          <KV label="Amount">{money(sel.amount)}</KV>
          <KV label="VAT">{money(sel.taxAmount)}</KV>
          <KV label="Total">
            <span className="font-semibold">
              {money(sel.total)} {sel.currency}
            </span>
          </KV>
          {sel.reference ? <KV label="Reference">{sel.reference}</KV> : null}
          {sel.description ? <KV label="Description">{sel.description}</KV> : null}
          <KV label="Approval">{sel.approvalRequired ? "Required (four-eyes)" : "Not required"}</KV>
          {sel.voidReason ? <KV label="Void / reversal reason">{sel.voidReason}</KV> : null}
          {sel.status === "POSTED" ? (
            <KV label="Journal">
              <JournalLink id={sel.journalEntryId} />
            </KV>
          ) : null}
          <h3 className="mb-2 mt-4 text-xs font-semibold uppercase text-slate-500">Receipt attachments</h3>
          <AttachmentPanel entityType="EXPENSE" entityId={sel.id} category="PAYMENT_PROOF" />
        </Drawer>
      ) : null}

      {reverseFor ? (
        <ReasonDialog
          title={`Reverse expense ${reverseFor.expenseNumber}`}
          message="Posts a mirror reversal and keeps the expense as history."
          confirmLabel="Reverse expense"
          danger
          busy={busy}
          onCancel={() => setReverseFor(null)}
          onConfirm={async (reason) => {
            const e = reverseFor;
            const done = await run(() => api(`/api/finance/expenses/${e.id}/reverse`, { method: "POST", body: JSON.stringify({ reason }) }));
            if (done) {
              setReverseFor(null);
              setSel(null);
              setNotice(`Expense ${e.expenseNumber} reversed.`);
              reload();
            }
          }}
        />
      ) : null}

      {voidFor ? (
        <ReasonDialog
          title={`Void expense ${voidFor.expenseNumber}`}
          confirmLabel="Void expense"
          danger
          busy={busy}
          onCancel={() => setVoidFor(null)}
          onConfirm={async (reason) => {
            const e = voidFor;
            const done = await run(() => api(`/api/finance/expenses/${e.id}/void`, { method: "POST", body: JSON.stringify({ reason }) }));
            if (done) {
              setVoidFor(null);
              setSel(null);
              setNotice(`Expense ${e.expenseNumber} voided.`);
              reload();
            }
          }}
        />
      ) : null}
    </div>
  );
}
