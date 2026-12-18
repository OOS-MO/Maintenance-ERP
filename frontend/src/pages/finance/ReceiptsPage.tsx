// PART 06 - Customer receipts: company or technician collected cash/bank.
// Posting allocates FIFO (earliest due date) and turns overpayment into a
// customer advance. Manual allocation needs receipts.allocate.override.
import { useCallback, useEffect, useState } from "react";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ErrorBanner, Field, Modal, Pagination, Spinner } from "../../components/ui";
import { EmptyRow, PageHeader, fmtDate } from "../../components/master";
import { Drawer, FinChip, KV, ReasonDialog, customerName, customerOptionLabel, money, useAction, useOptions } from "../../components/finance";

interface ReceiptRow {
  id: string;
  receiptNumber: string;
  status: string;
  collectedBy: "COMPANY" | "TECHNICIAN";
  method: "CASH" | "BANK";
  currency: string;
  amount: string;
  allocatedAmount: string;
  advanceAmount: string;
  receiptDate: string | null;
  reference: string | null;
  notes: string | null;
  customer: { id: string; code: string; firstName: string | null; lastName: string | null; companyName: string | null };
  technician: { id: string; code: string; fullName: string } | null;
  cashBankAccount: { id: string; code: string; nameEn: string } | null;
}

interface Paged {
  items: ReceiptRow[];
  total: number;
  limit: number;
  page: number;
}

const STATUSES = ["DRAFT", "POSTED", "REVERSED"];
const today = () => new Date().toISOString().slice(0, 10);

export default function ReceiptsPage() {
  const { hasPermission } = useAuth();
  const customers = useOptions("/api/customers?limit=100");
  const technicians = useOptions("/api/technicians?limit=100");
  const cashAccounts = useOptions(hasPermission("accounting.cash.view") ? "/api/accounting/cash-accounts" : null);
  const [data, setData] = useState<Paged | null>(null);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("");
  const [customerId, setCustomerId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState<ReceiptRow | null>(null);
  const [reverseFor, setReverseFor] = useState<ReceiptRow | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { busy, error: actionError, run } = useAction();
  const [form, setForm] = useState({ customerId: "", collectedBy: "COMPANY", method: "CASH", technicianId: "", cashBankAccountId: "", amount: "", receiptDate: today(), reference: "", notes: "" });

  const load = useCallback(() => {
    const p = new URLSearchParams({ page: String(page), limit: "20" });
    if (status) p.set("status", status);
    if (customerId) p.set("customerId", customerId);
    api<Paged>(`/api/finance/receipts?${p}`)
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, [page, status, customerId]);
  useEffect(() => {
    load();
  }, [load]);

  const openDetail = async (id: string) => {
    try {
      setSel(await api<ReceiptRow>(`/api/finance/receipts/${id}`));
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const create = async () => {
    const done = await run(() =>
      api("/api/finance/receipts", {
        method: "POST",
        body: JSON.stringify({
          customerId: form.customerId,
          collectedBy: form.collectedBy,
          method: form.method,
          ...(form.collectedBy === "TECHNICIAN" ? { technicianId: form.technicianId } : {}),
          ...(form.cashBankAccountId ? { cashBankAccountId: form.cashBankAccountId } : {}),
          amount: form.amount,
          receiptDate: form.receiptDate,
          ...(form.reference ? { reference: form.reference } : {}),
          ...(form.notes ? { notes: form.notes } : {}),
        }),
      })
    );
    if (done) {
      setOpen(false);
      setForm({ ...form, amount: "", reference: "", notes: "" });
      setNotice("Receipt saved as draft. Post it to allocate to invoices and post cash.");
      load();
    }
  };

  const post = async (r: ReceiptRow) => {
    const done = await run(() => api(`/api/finance/receipts/${r.id}/post`, { method: "POST", body: "{}" }));
    if (done) {
      setNotice(`Receipt ${r.receiptNumber} posted (allocated FIFO; overpayment goes to customer advances).`);
      load();
      openDetail(r.id);
    }
  };

  return (
    <div>
      <PageHeader title="Receipts" subtitle="Customer payments recorded here - company-collected (cash/bank) or technician-collected cash.">
        {hasPermission("receipts.create") ? (
          <button className="btn-primary" onClick={() => setOpen(true)}>
            + New receipt
          </button>
        ) : null}
      </PageHeader>
      {error ? <ErrorBanner error={error} /> : null}
      {actionError ? <ErrorBanner error={actionError} /> : null}
      {notice ? <div className="mb-3 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{notice}</div> : null}
      <div className="mb-4 flex flex-wrap gap-2">
        <select className="input max-w-44" value={status} onChange={(e) => (setPage(1), setStatus(e.target.value))}>
          <option value="">All statuses</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {s.toLowerCase()}
            </option>
          ))}
        </select>
        <select className="input max-w-60" value={customerId} onChange={(e) => (setPage(1), setCustomerId(e.target.value))}>
          <option value="">All customers</option>
          {customers.map((c) => (
            <option key={c.id} value={c.id}>
              {customerOptionLabel(c)}
            </option>
          ))}
        </select>
      </div>
      {data ? (
        <div className="card overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200">
            <thead className="bg-slate-50">
              <tr>
                <th className="table-th">Receipt</th>
                <th className="table-th">Customer</th>
                <th className="table-th">Collected by</th>
                <th className="table-th">Method</th>
                <th className="table-th text-right">Amount</th>
                <th className="table-th text-right">Allocated</th>
                <th className="table-th text-right">Advance</th>
                <th className="table-th">Date</th>
                <th className="table-th">Status</th>
                <th className="table-th"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.items.map((r) => (
                <tr key={r.id} className="cursor-pointer hover:bg-slate-50" onClick={() => openDetail(r.id)}>
                  <td className="table-td font-mono text-xs">{r.receiptNumber}</td>
                  <td className="table-td">{customerName(r.customer)}</td>
                  <td className="table-td text-xs text-slate-600">{r.collectedBy === "TECHNICIAN" ? r.technician?.fullName ?? "Technician" : "Company"}</td>
                  <td className="table-td text-xs">{r.method.toLowerCase()}</td>
                  <td className="table-td text-right font-medium">
                    {money(r.amount)} {r.currency}
                  </td>
                  <td className="table-td text-right">{money(r.allocatedAmount)}</td>
                  <td className="table-td text-right">{money(r.advanceAmount)}</td>
                  <td className="table-td text-slate-600">{fmtDate(r.receiptDate)}</td>
                  <td className="table-td">
                    <FinChip value={r.status} />
                  </td>
                  <td className="table-td text-right" onClick={(e) => e.stopPropagation()}>
                    {r.status === "DRAFT" && hasPermission("receipts.post") ? (
                      <button className="btn-primary !px-3 !py-1 text-xs" disabled={busy} onClick={() => post(r)}>
                        Post
                      </button>
                    ) : null}
                    {r.status === "POSTED" && hasPermission("receipts.reverse") ? (
                      <button className="btn-secondary !px-3 !py-1 text-xs" onClick={() => setReverseFor(r)}>
                        Reverse
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
              {data.items.length === 0 ? <EmptyRow colSpan={10} label="No receipts" /> : null}
            </tbody>
          </table>
          <Pagination page={page} limit={data.limit} total={data.total} onPageChange={setPage} />
        </div>
      ) : !error ? (
        <Spinner />
      ) : null}

      {open ? (
        <Modal title="New customer receipt" onClose={() => setOpen(false)} wide>
          <ErrorBanner error={actionError} />
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <Field label="Customer">
                <select className="input" value={form.customerId} onChange={(e) => setForm({ ...form, customerId: e.target.value })}>
                  <option value="">Select customer...</option>
                  {customers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {customerOptionLabel(c)}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <Field label="Collected by">
              <select className="input" value={form.collectedBy} onChange={(e) => setForm({ ...form, collectedBy: e.target.value, method: e.target.value === "TECHNICIAN" ? "CASH" : form.method })}>
                <option value="COMPANY">Company (office / bank)</option>
                <option value="TECHNICIAN">Technician (cash held)</option>
              </select>
            </Field>
            <Field label="Method">
              <select className="input" value={form.method} disabled={form.collectedBy === "TECHNICIAN"} onChange={(e) => setForm({ ...form, method: e.target.value })}>
                <option value="CASH">Cash</option>
                <option value="BANK">Bank</option>
              </select>
            </Field>
            {form.collectedBy === "TECHNICIAN" ? (
              <div className="sm:col-span-2">
                <Field label="Technician" hint="Debits the technician cash clearing account (1150) until remitted.">
                  <select className="input" value={form.technicianId} onChange={(e) => setForm({ ...form, technicianId: e.target.value })}>
                    <option value="">Select technician...</option>
                    {technicians.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.fullName} ({t.code})
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
            ) : (
              <div className="sm:col-span-2">
                <Field label="Cash / bank account (optional)" hint={cashAccounts.length === 0 ? "Default account is used." : "Default active account of the method is used when empty."}>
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
              </div>
            )}
            <Field label="Amount (EGP)">
              <input className="input" inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
            </Field>
            <Field label="Date">
              <input className="input" type="date" value={form.receiptDate} onChange={(e) => setForm({ ...form, receiptDate: e.target.value })} />
            </Field>
            <Field label="Reference (cheque / transfer no.)">
              <input className="input" value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} />
            </Field>
            <Field label="Notes">
              <input className="input" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
            </Field>
          </div>
          <p className="mt-3 text-xs text-slate-500">On posting the receipt is allocated to the customer's open invoices by earliest due date; any remainder becomes a customer advance.</p>
          <div className="mt-4 flex justify-end gap-2">
            <button className="btn-secondary" onClick={() => setOpen(false)} disabled={busy}>
              Cancel
            </button>
            <button className="btn-primary" disabled={busy || !form.customerId || !form.amount || (form.collectedBy === "TECHNICIAN" && !form.technicianId)} onClick={create}>
              {busy ? "Saving..." : "Save draft receipt"}
            </button>
          </div>
        </Modal>
      ) : null}

      {sel ? (
        <Drawer
          title={`Receipt ${sel.receiptNumber}`}
          onClose={() => setSel(null)}
          wide
        >
          <div className="mb-3 flex items-center gap-2">
            <FinChip value={sel.status} />
            {sel.status === "DRAFT" && hasPermission("receipts.post") ? (
              <button className="btn-primary !py-1 text-xs" disabled={busy} onClick={() => post(sel)}>
                Post receipt
              </button>
            ) : null}
            {sel.status === "POSTED" && hasPermission("receipts.reverse") ? (
              <button className="btn-danger !py-1 text-xs" onClick={() => setReverseFor(sel)}>
                Reverse
              </button>
            ) : null}
          </div>
          <ErrorBanner error={actionError} />
          <KV label="Customer">{customerName(sel.customer)}</KV>
          <KV label="Collected by">{sel.collectedBy === "TECHNICIAN" ? `Technician ${sel.technician?.fullName ?? ""}` : "Company"}</KV>
          <KV label="Method">{sel.method.toLowerCase()}</KV>
          {sel.cashBankAccount ? <KV label="Account">{sel.cashBankAccount.code} {sel.cashBankAccount.nameEn}</KV> : null}
          <KV label="Amount">{money(sel.amount)} {sel.currency}</KV>
          <KV label="Allocated">{money(sel.allocatedAmount)}</KV>
          <KV label="Advance">{money(sel.advanceAmount)}</KV>
          <KV label="Date">{fmtDate(sel.receiptDate)}</KV>
          {sel.reference ? <KV label="Reference">{sel.reference}</KV> : null}
          {sel.notes ? <KV label="Notes">{sel.notes}</KV> : null}
        </Drawer>
      ) : null}

      {reverseFor ? (
        <ReasonDialog
          title={`Reverse receipt ${reverseFor.receiptNumber}`}
          message="Reverses the cash/bank posting with a mirror entry and restores the invoices' balances. Technician-collected receipts cannot be reversed after a remittance was received."
          confirmLabel="Reverse receipt"
          danger
          busy={busy}
          onCancel={() => setReverseFor(null)}
          onConfirm={async (reason) => {
            const r = reverseFor;
            const done = await run(() => api(`/api/finance/receipts/${r.id}/reverse`, { method: "POST", body: JSON.stringify({ reason }) }));
            if (done) {
              setReverseFor(null);
              setSel(null);
              setNotice(`Receipt ${r.receiptNumber} reversed.`);
              load();
            }
          }}
        />
      ) : null}
    </div>
  );
}
