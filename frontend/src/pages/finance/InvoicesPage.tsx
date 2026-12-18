// PART 06 - Customer invoices list. Invoices are created only from an
// approved quotation (one invoice per quotation revision).
import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ErrorBanner, Modal, Pagination, Spinner, Field } from "../../components/ui";
import { EmptyRow, PageHeader, fmtDate, useList } from "../../components/master";
import { FinChip, customerName, customerOptionLabel, money, useOptions } from "../../components/finance";

interface InvoiceRow {
  id: string;
  invoiceNumber: string;
  status: string;
  quotationNumber: string;
  revision: number;
  currency: string;
  grandTotal: string;
  balance: string;
  issueDate: string | null;
  dueDate: string | null;
  customer: { id: string; code: string; firstName: string | null; lastName: string | null; companyName: string | null };
  property?: { name: string } | null;
}

interface QuotationOption {
  id: string;
  quotationNumber: string;
  revision: number;
  status: string;
  currency: string;
  grandTotal: string;
  customer: { id: string; code: string; firstName: string | null; lastName: string | null; companyName: string | null };
  property: { name: string };
}

const STATUSES = ["DRAFT", "ISSUED", "PARTIALLY_PAID", "PAID", "CREDITED", "VOID"];

export default function InvoicesPage() {
  const { hasPermission } = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const list = useList<InvoiceRow>("/api/finance/invoices", 20);
  const customers = useOptions(hasPermission("customers.read") ? "/api/customers?limit=100" : null);
  const [open, setOpen] = useState(false);
  const [quotes, setQuotes] = useState<QuotationOption[]>([]);
  const [quotationId, setQuotationId] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // deep links from the dashboard (?status=PENDING_APPROVAL etc.)
  useEffect(() => {
    const s = params.get("status");
    if (s && list.filters.status !== s) {
      list.setFilters({ ...list.filters, status: s });
      const next = new URLSearchParams(params);
      next.delete("status");
      setParams(next, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openCreate = async () => {
    setOpen(true);
    setFormError(null);
    try {
      const [a, b] = await Promise.all([
        api<{ items: QuotationOption[] }>("/api/quotations?status=CUSTOMER_APPROVED&limit=100"),
        api<{ items: QuotationOption[] }>("/api/quotations?status=CONVERTED_TO_WORK_ORDER&limit=100"),
      ]);
      setQuotes([...(a.items ?? []), ...(b.items ?? [])]);
    } catch (e) {
      setFormError((e as Error).message);
    }
  };

  const create = async () => {
    setBusy(true);
    setFormError(null);
    try {
      const inv = await api<{ id: string }>("/api/finance/invoices", {
        method: "POST",
        body: JSON.stringify({ quotationId, ...(dueDate ? { dueDate } : {}), ...(notes ? { notes } : {}) }),
      });
      setOpen(false);
      navigate(`/finance/invoices/${inv.id}`);
    } catch (e) {
      setFormError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <PageHeader title="Invoices" subtitle="Issued invoices post Accounts Receivable. Totals come from the quotation snapshot; corrections go through credit notes.">
        {hasPermission("invoices.create") ? (
          <button className="btn-primary" onClick={openCreate}>
            + Invoice from quotation
          </button>
        ) : null}
      </PageHeader>
      {list.error ? <ErrorBanner error={list.error} /> : null}
      <div className="mb-4 flex flex-wrap gap-2">
        <input className="input max-w-56" placeholder="Search number..." value={list.q} onChange={(e) => list.setQ(e.target.value)} />
        <select className="input max-w-48" value={list.filters.status ?? ""} onChange={(e) => list.setFilters({ ...list.filters, status: e.target.value })}>
          <option value="">All statuses</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {s.replace(/_/g, " ").toLowerCase()}
            </option>
          ))}
        </select>
        <select className="input max-w-56" value={list.filters.customerId ?? ""} onChange={(e) => list.setFilters({ ...list.filters, customerId: e.target.value })}>
          <option value="">All customers</option>
          {customers.map((c) => (
            <option key={c.id} value={c.id}>
              {customerOptionLabel(c)}
            </option>
          ))}
        </select>
        <label className="flex items-center gap-2 text-sm text-slate-600">
          <input type="checkbox" checked={list.filters.overdue === "true"} onChange={(e) => list.setFilters({ ...list.filters, overdue: e.target.checked ? "true" : "" })} />
          Overdue only
        </label>
      </div>
      {list.data ? (
        <div className="card overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200">
            <thead className="bg-slate-50">
              <tr>
                <th className="table-th">Invoice</th>
                <th className="table-th">Customer</th>
                <th className="table-th">Quotation</th>
                <th className="table-th">Status</th>
                <th className="table-th text-right">Total</th>
                <th className="table-th text-right">Balance</th>
                <th className="table-th">Issued</th>
                <th className="table-th">Due</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {list.data.items.map((i) => (
                <tr key={i.id} className="hover:bg-slate-50">
                  <td className="table-td">
                    <Link className="font-mono text-xs font-medium text-blue-700 hover:underline" to={`/finance/invoices/${i.id}`}>
                      {i.invoiceNumber}
                    </Link>
                  </td>
                  <td className="table-td">{customerName(i.customer)}</td>
                  <td className="table-td text-xs text-slate-500">
                    {i.quotationNumber} <span className="text-slate-400">rev {i.revision}</span>
                  </td>
                  <td className="table-td">
                    <FinChip value={i.status} />
                  </td>
                  <td className="table-td text-right font-medium">
                    {money(i.grandTotal)} {i.currency}
                  </td>
                  <td className={`table-td text-right ${Number(i.balance) > 0 && i.status !== "VOID" ? "font-semibold text-red-700" : ""}`}>{money(i.balance)}</td>
                  <td className="table-td text-slate-600">{fmtDate(i.issueDate)}</td>
                  <td className="table-td text-slate-600">{fmtDate(i.dueDate)}</td>
                </tr>
              ))}
              {list.data.items.length === 0 ? <EmptyRow colSpan={8} label="No invoices yet" /> : null}
            </tbody>
          </table>
          <Pagination page={list.page} limit={list.data.limit} total={list.data.total} onPageChange={list.setPage} />
        </div>
      ) : !list.error ? (
        <Spinner />
      ) : null}

      {open ? (
        <Modal title="Invoice from an approved quotation" onClose={() => setOpen(false)} wide>
          <ErrorBanner error={formError} />
          <div className="space-y-3">
            <Field label="Quotation" hint="Only customer-approved quotations (and those converted to a work order) are listed. One invoice per quotation revision.">
              <select className="input" value={quotationId} onChange={(e) => setQuotationId(e.target.value)}>
                <option value="">Select a quotation...</option>
                {quotes.map((q) => (
                  <option key={q.id} value={q.id}>
                    {q.quotationNumber} rev {q.revision} - {customerName(q.customer)} - {money(q.grandTotal)} {q.currency}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Due date (optional)" hint="Default comes from finance settings (14 days from issue).">
              <input className="input" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
            </Field>
            <Field label="Customer-facing notes (optional)">
              <textarea className="input" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
            </Field>
          </div>
          <div className="mt-4 flex justify-end gap-2">
            <button className="btn-secondary" onClick={() => setOpen(false)} disabled={busy}>
              Cancel
            </button>
            <button className="btn-primary" disabled={busy || !quotationId} onClick={create}>
              {busy ? "Creating..." : "Create draft invoice"}
            </button>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
