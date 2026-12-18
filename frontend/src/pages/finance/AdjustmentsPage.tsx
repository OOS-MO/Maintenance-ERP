// PART 06 - Credit notes and refunds. Posted invoices are never edited:
// a credit note (four-eyes approval) reduces the invoice balance; a refund
// pays back an unapplied customer advance.
import { useEffect, useState } from "react";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ErrorBanner, Field, Modal, Spinner } from "../../components/ui";
import { EmptyRow, PageHeader, fmtDate } from "../../components/master";
import { Drawer, FinChip, JournalLink, KV, ReasonDialog, money, useAction, useOptions, customerOptionLabel } from "../../components/finance";

interface Row {
  id: string;
  number: string;
  party: string;
  ref: string;
  amount: string;
  currency: string;
  date: string | null;
  status: string;
  journalEntryId: string | null;
  reason?: string | null;
  reversalReason?: string | null;
  method?: string;
}

interface InvoiceOpt {
  id: string;
  invoiceNumber: string;
  status: string;
  currency: string;
  balance: string;
  grandTotal: string;
  customer: { id: string; code: string; firstName: string | null; lastName: string | null; companyName: string | null };
}

interface Advance {
  id: string;
  receiptId: string;
  amount: string;
  remaining: string;
  currency: string;
  status: string;
}

const CN_STATUS = ["DRAFT", "PENDING_APPROVAL", "APPROVED", "POSTED", "REVERSED"];
const today = () => new Date().toISOString().slice(0, 10);

export default function AdjustmentsPage() {
  const { hasPermission } = useAuth();
  const [tab, setTab] = useState<"credit-notes" | "refunds">("credit-notes");
  const [status, setStatus] = useState("");
  const [items, setItems] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState<Row | null>(null);
  const [reverseFor, setReverseFor] = useState<Row | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { busy, error: actionError, run } = useAction();
  const customers = useOptions(hasPermission("customers.read") ? "/api/customers?limit=200" : null);
  const [open, setOpen] = useState(false);
  // credit note form
  const [invoices, setInvoices] = useState<InvoiceOpt[]>([]);
  const [cn, setCn] = useState({ invoiceId: "", amount: "", taxAmount: "", reason: "" });
  // refund form
  const [refundCustomer, setRefundCustomer] = useState("");
  const [advances, setAdvances] = useState<Advance[]>([]);
  const [rf, setRf] = useState({ advanceId: "", amount: "", method: "CASH", refundDate: today(), reason: "" });

  const base = `/api/finance/${tab}`;
  const reload = () => {
    const p = new URLSearchParams({ limit: "100" });
    if (status) p.set("status", status);
    api<{ items: Record<string, unknown>[] }>(`${base}?${p}`)
      .then((d) => {
        setItems(
          d.items.map((x) => ({
            id: x.id as string,
            number: (tab === "credit-notes" ? x.creditNoteNumber : x.refundNumber) as string,
            party: "",
            ref: tab === "credit-notes" ? `Invoice ${(x.invoiceId as string).slice(0, 8)}` : `Advance ${(x.advanceId as string).slice(0, 8)}`,
            amount: x.total !== undefined ? (x.total as string) : (x.amount as string),
            currency: x.currency as string,
            date: ((tab === "credit-notes" ? x.creditDate : x.refundDate) as string | null) ?? (x.createdAt as string),
            status: x.status as string,
            journalEntryId: (x.journalEntryId as string | null) ?? null,
            reason: (x.reason as string | null) ?? null,
            reversalReason: (x.reversalReason as string | null) ?? null,
            method: x.method as string | undefined,
          })),
        );
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  };
  useEffect(() => {
    setItems(null);
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, status]);

  const openCreate = async () => {
    setOpen(true);
    if (tab === "credit-notes") {
      try {
        const a = await api<{ items: InvoiceOpt[] }>("/api/finance/invoices?limit=100");
        setInvoices(a.items.filter((i) => ["ISSUED", "PARTIALLY_PAID", "PAID", "CREDITED"].includes(i.status)));
      } catch (e) {
        setError((e as Error).message);
      }
    }
  };

  useEffect(() => {
    if (!refundCustomer) {
      setAdvances([]);
      return;
    }
    api<Advance[]>(`/api/finance/customers/${refundCustomer}/advances`)
      .then(setAdvances)
      .catch(() => setAdvances([]));
  }, [refundCustomer]);

  const detail = async (id: string) => {
    try {
      const d = await api<Record<string, unknown>>(`${base}/${id}`);
      if (tab === "credit-notes") {
        const inv = d.invoice as { invoiceNumber?: string } | null;
        setSel({ ...(items?.find((x) => x.id === id) as Row), reason: d.reason as string, ref: `Invoice ${inv?.invoiceNumber ?? "-"}`, journalEntryId: (d.journalEntryId as string) ?? null, reversalReason: (d.reversalReason as string) ?? null });
      } else {
        const c = d.customer as { firstName?: string; lastName?: string; companyName?: string; code?: string } | null;
        const adv = d.advance as { receiptId?: string } | null;
        setSel({
          ...(items?.find((x) => x.id === id) as Row),
          party: customerOptionLabel(c ? { id: "", ...c } : null as never).replace(" (undefined)", ""),
          ref: `Advance of receipt ${adv?.receiptId?.slice(0, 8) ?? "-"}`,
          reason: (d.reason as string) ?? null,
          method: d.method as string,
          journalEntryId: (d.journalEntryId as string) ?? null,
          reversalReason: (d.reversalReason as string) ?? null,
        });
      }
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const act = async (r: Row, action: string, body: unknown, msg: string) => {
    const done = await run(() => api(`${base}/${r.id}/${action}`, { method: "POST", body: JSON.stringify(body ?? {}) }));
    if (done) {
      setNotice(`${r.number}: ${msg}`);
      reload();
      detail(r.id);
    }
    return done;
  };

  const createCn = async () => {
    const body = { invoiceId: cn.invoiceId, reason: cn.reason, amount: cn.amount, ...(cn.taxAmount ? { taxAmount: cn.taxAmount } : {}) };
    const done = await run(() => api("/api/finance/credit-notes", { method: "POST", body: JSON.stringify(body) }));
    if (done) {
      setOpen(false);
      setCn({ invoiceId: "", amount: "", taxAmount: "", reason: "" });
      setNotice("Credit note saved as draft. Submit it, then a second user approves before it is posted.");
      reload();
    }
  };

  const createRf = async () => {
    const body = { advanceId: rf.advanceId, amount: rf.amount, method: rf.method, refundDate: rf.refundDate, ...(rf.reason ? { reason: rf.reason } : {}) };
    const done = await run(() => api("/api/finance/refunds", { method: "POST", body: JSON.stringify(body) }));
    if (done) {
      setOpen(false);
      setRf({ advanceId: "", amount: "", method: "CASH", refundDate: today(), reason: "" });
      setNotice("Refund saved as draft. Submit and approve it to release the money.");
      reload();
    }
  };

  const perm = (p: string) => hasPermission(tab === "credit-notes" ? `credit_notes.${p}` : `refunds.${p}`);
  const createPerm = tab === "credit-notes" ? hasPermission("credit_notes.create") : hasPermission("refunds.create");
  const approvePerm = tab === "credit-notes" ? hasPermission("credit_notes.approve") : hasPermission("refunds.approve");
  const postPerm = tab === "credit-notes" ? hasPermission("credit_notes.post") : hasPermission("refunds.post");
  const selectedInvoice = invoices.find((i) => i.id === cn.invoiceId);
  const selectedAdvance = advances.find((a) => a.id === rf.advanceId);

  return (
    <div>
      <PageHeader title="Credit notes & refunds" subtitle="Credit notes correct issued invoices (approval required). Refunds return unapplied customer advances.">
        {createPerm ? (
          <button className="btn-primary" onClick={openCreate}>
            {tab === "credit-notes" ? "+ New credit note" : "+ New refund"}
          </button>
        ) : null}
      </PageHeader>
      <div className="mb-4 flex gap-2 border-b border-slate-200">
        {(["credit-notes", "refunds"] as const).map((t) => (
          <button key={t} className={`-mb-px border-b-2 px-3 py-2 text-sm ${tab === t ? "border-blue-600 font-medium text-blue-700" : "border-transparent text-slate-500 hover:text-slate-700"}`} onClick={() => setTab(t)}>
            {t === "credit-notes" ? "Credit notes" : "Refunds"}
          </button>
        ))}
      </div>
      {error ? <ErrorBanner error={error} /> : null}
      {notice ? <div className="mb-3 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{notice}</div> : null}
      <div className="mb-4 flex gap-2">
        <select className="input max-w-48" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All statuses</option>
          {CN_STATUS.map((s) => (
            <option key={s} value={s}>
              {s.replace(/_/g, " ").toLowerCase()}
            </option>
          ))}
        </select>
      </div>
      {items ? (
        <div className="card overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200">
            <thead className="bg-slate-50">
              <tr>
                <th className="table-th">{tab === "credit-notes" ? "Credit note" : "Refund"}</th>
                <th className="table-th">Against</th>
                <th className="table-th">Date</th>
                <th className="table-th text-right">Amount</th>
                <th className="table-th">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((r) => (
                <tr key={r.id} className="cursor-pointer hover:bg-slate-50" onClick={() => detail(r.id)}>
                  <td className="table-td font-mono text-xs">{r.number}</td>
                  <td className="table-td text-xs text-slate-500">{r.ref}</td>
                  <td className="table-td text-slate-600">{fmtDate(r.date)}</td>
                  <td className="table-td text-right font-medium">
                    {money(r.amount)} {r.currency}
                  </td>
                  <td className="table-td">
                    <FinChip value={r.status} />
                  </td>
                </tr>
              ))}
              {items.length === 0 ? <EmptyRow colSpan={5} label="Nothing yet" /> : null}
            </tbody>
          </table>
        </div>
      ) : !error ? (
        <Spinner />
      ) : null}

      {open && tab === "credit-notes" ? (
        <Modal title="New credit note" onClose={() => setOpen(false)} wide>
          <ErrorBanner error={actionError} />
          <Field label="Invoice" hint="Only issued / partially paid / paid invoices are listed. The credit cannot exceed the invoice balance.">
            <select className="input" value={cn.invoiceId} onChange={(e) => setCn({ ...cn, invoiceId: e.target.value })}>
              <option value="">Select invoice...</option>
              {invoices.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.invoiceNumber} - {customerOptionLabel(i.customer)} - balance {money(i.balance)} {i.currency}
                </option>
              ))}
            </select>
          </Field>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <Field label="Net amount">
              <input className="input" inputMode="decimal" value={cn.amount} onChange={(e) => setCn({ ...cn, amount: e.target.value })} />
            </Field>
            <Field label="VAT amount">
              <input className="input" inputMode="decimal" value={cn.taxAmount} onChange={(e) => setCn({ ...cn, taxAmount: e.target.value })} />
            </Field>
          </div>
          <Field label="Reason (shown to the customer)">
            <textarea className="input mt-3" rows={2} value={cn.reason} onChange={(e) => setCn({ ...cn, reason: e.target.value })} />
          </Field>
          {selectedInvoice ? (
            <p className="mt-2 text-xs text-slate-500">
              Total credit {money(Number(cn.amount || 0) + Number(cn.taxAmount || 0))} {selectedInvoice.currency} of invoice balance {money(selectedInvoice.balance)}.
            </p>
          ) : null}
          <div className="mt-4 flex justify-end gap-2">
            <button className="btn-secondary" onClick={() => setOpen(false)} disabled={busy}>
              Cancel
            </button>
            <button className="btn-primary" disabled={busy || !cn.invoiceId || !cn.amount || cn.reason.trim().length < 3} onClick={createCn}>
              {busy ? "Saving..." : "Save draft credit note"}
            </button>
          </div>
        </Modal>
      ) : null}

      {open && tab === "refunds" ? (
        <Modal title="New refund" onClose={() => setOpen(false)} wide>
          <ErrorBanner error={actionError} />
          <Field label="Customer" hint="Refunds can only return money held as an unapplied advance.">
            <select className="input" value={refundCustomer} onChange={(e) => (setRefundCustomer(e.target.value), setRf({ ...rf, advanceId: "" }))}>
              <option value="">Select customer...</option>
              {customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {customerOptionLabel(c)}
                </option>
              ))}
            </select>
          </Field>
          {refundCustomer ? (
            <Field label="Advance">
              <select className="input" value={rf.advanceId} onChange={(e) => setRf({ ...rf, advanceId: e.target.value })}>
                <option value="">Select advance...</option>
                {advances.map((a) => (
                  <option key={a.id} value={a.id}>
                    Remaining {money(a.remaining)} {a.currency}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            <Field label="Amount">
              <input className="input" inputMode="decimal" value={rf.amount} onChange={(e) => setRf({ ...rf, amount: e.target.value })} />
            </Field>
            <Field label="Method">
              <select className="input" value={rf.method} onChange={(e) => setRf({ ...rf, method: e.target.value })}>
                <option value="CASH">Cash</option>
                <option value="BANK">Bank</option>
              </select>
            </Field>
            <Field label="Date">
              <input className="input" type="date" value={rf.refundDate} onChange={(e) => setRf({ ...rf, refundDate: e.target.value })} />
            </Field>
          </div>
          <Field label="Reason">
            <textarea className="input mt-3" rows={2} value={rf.reason} onChange={(e) => setRf({ ...rf, reason: e.target.value })} />
          </Field>
          {selectedAdvance ? <p className="mt-2 text-xs text-slate-500">Advance remaining: {money(selectedAdvance.remaining)} {selectedAdvance.currency}</p> : null}
          <div className="mt-4 flex justify-end gap-2">
            <button className="btn-secondary" onClick={() => setOpen(false)} disabled={busy}>
              Cancel
            </button>
            <button className="btn-primary" disabled={busy || !rf.advanceId || !rf.amount} onClick={createRf}>
              {busy ? "Saving..." : "Save draft refund"}
            </button>
          </div>
        </Modal>
      ) : null}

      {sel ? (
        <Drawer title={`${tab === "credit-notes" ? "Credit note" : "Refund"} ${sel.number}`} onClose={() => setSel(null)} wide>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <FinChip value={sel.status} />
            {sel.status === "DRAFT" && perm("create") ? (
              <button className="btn-primary !py-1 text-xs" disabled={busy} onClick={() => act(sel, "submit", {}, "submitted.")}>
                Submit
              </button>
            ) : null}
            {sel.status === "PENDING_APPROVAL" && approvePerm ? (
              <button className="btn-primary !py-1 text-xs" disabled={busy} onClick={() => act(sel, "approve", {}, "approved.")}>
                Approve
              </button>
            ) : null}
            {sel.status === "APPROVED" && postPerm ? (
              <button className="btn-primary !py-1 text-xs" disabled={busy} onClick={() => act(sel, "post", {}, "posted.")}>
                Post
              </button>
            ) : null}
            {sel.status === "POSTED" && approvePerm ? (
              <button className="btn-danger !py-1 text-xs" onClick={() => setReverseFor(sel)}>
                Reverse
              </button>
            ) : null}
          </div>
          <ErrorBanner error={actionError} />
          {sel.party ? <KV label="Customer">{sel.party}</KV> : null}
          <KV label="Against">{sel.ref}</KV>
          {sel.method ? <KV label="Method">{sel.method.toLowerCase()}</KV> : null}
          <KV label="Amount">
            <span className="font-semibold">
              {money(sel.amount)} {sel.currency}
            </span>
          </KV>
          {sel.reason ? <KV label="Reason">{sel.reason}</KV> : null}
          {sel.reversalReason ? <KV label="Reversal">{sel.reversalReason}</KV> : null}
          {sel.status === "POSTED" ? (
            <KV label="Journal">
              <JournalLink id={sel.journalEntryId} />
            </KV>
          ) : null}
          {sel.status === "PENDING_APPROVAL" ? <p className="mt-3 text-xs text-slate-500">Approval must come from a different user than the creator.</p> : null}
        </Drawer>
      ) : null}

      {reverseFor ? (
        <ReasonDialog
          title={`Reverse ${reverseFor.number}`}
          confirmLabel="Reverse"
          danger
          busy={busy}
          onCancel={() => setReverseFor(null)}
          onConfirm={async (reason) => {
            const r = reverseFor;
            const done = await run(() => api(`${base}/${r.id}/reverse`, { method: "POST", body: JSON.stringify({ reason }) }));
            if (done) {
              setReverseFor(null);
              setSel(null);
              setNotice(`${r.number} reversed.`);
              reload();
            }
          }}
        />
      ) : null}
    </div>
  );
}
