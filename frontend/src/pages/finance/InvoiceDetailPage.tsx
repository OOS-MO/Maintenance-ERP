// PART 06 - Invoice detail: issue (posts AR), approve (four-eyes),
// override (permission + reason), void (reversal), printable view.
import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ErrorBanner, Field, Spinner } from "../../components/ui";
import { PageHeader, fmtDate } from "../../components/master";
import { AttachmentPanel, FinChip, JournalLink, KV, ReasonDialog, customerName, money, useAction } from "../../components/finance";

interface Inv {
  id: string;
  invoiceNumber: string;
  status: string;
  quotationId: string;
  quotationNumber: string;
  revision: number;
  currency: string;
  issueDate: string | null;
  dueDate: string | null;
  subtotal: string;
  surchargeTotal: string;
  partsTotal: string;
  discountTotal: string;
  taxTotal: string;
  inspectionFeeDeduction: string;
  grandTotal: string;
  amountPaid: string;
  creditedTotal: string;
  balance: string;
  notes: string | null;
  internalNotes: string | null;
  approvalRequired: boolean;
  approvedAt: string | null;
  journalEntryId: string | null;
  lines: { id: string; lineType: string; description: string; quantity: string; unitPrice: string; lineTotal: string; taxRate: string | null; taxAmount: string; isInformational: boolean }[];
  customer: { id: string; code: string; firstName: string | null; lastName: string | null; companyName: string | null; primaryPhone: string | null } | null;
  property: { id: string; code: string; name: string } | null;
  workOrder: { id: string; workOrderNumber: string; status: string } | null;
  receipts: { id: string; amount: string; receipt: { id: string; receiptNumber: string; status: string; collectedBy: string; receiptDate: string | null; method: string } }[];
  creditNotes: { id: string; creditNoteNumber: string; status: string; total: string; reason: string }[];
}

interface PrintData {
  invoice: Omit<Inv, "internalNotes"> & { internalNotes?: undefined };
  lines: { lineNo: number; description: string; quantity: string; unitPrice: string; lineTotal: string; taxRate: string | null; isInformational: boolean }[];
  customer: { name: string; code: string; phone: string | null; email: string | null; address: string | null } | null;
  property: { code: string; name: string; address: string | null } | null;
  company: { name: string; legalName: string; taxNumber: string; phone: string; email: string; address: string };
  branding: { primaryColor: string };
}

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

function printInvoice(p: PrintData) {
  const i = p.invoice;
  const rows = p.lines
    .map(
      (l) =>
        `<tr><td>${l.lineNo}</td><td>${esc(l.description)}</td><td class="r">${l.isInformational ? "-" : Number(l.quantity)}</td><td class="r">${l.isInformational ? "-" : money(l.unitPrice)}</td><td class="r">${l.isInformational ? "-" : money(l.lineTotal)}</td></tr>`
    )
    .join("");
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(i.invoiceNumber)}</title>
<style>
body{font-family:Segoe UI,Arial,sans-serif;color:#1e293b;margin:32px;font-size:13px}
h1{font-size:20px;margin:0;color:${esc(p.branding.primaryColor)}}
table{width:100%;border-collapse:collapse;margin-top:16px}
th,td{border-bottom:1px solid #e2e8f0;padding:6px 8px;text-align:left}
th{background:#f8fafc;font-size:11px;text-transform:uppercase;color:#64748b}
.r{text-align:right}.tot td{border:none;padding:3px 8px}.tot .lbl{color:#64748b}
.head{display:flex;justify-content:space-between;gap:24px}
@media print{.no-print{display:none}}
</style></head><body>
<div class="head"><div><h1>${esc(p.company.name || p.company.legalName)}</h1>
<div>${esc(p.company.address)}</div><div>${esc(p.company.phone)} ${esc(p.company.email)}</div>
${p.company.taxNumber ? `<div>Tax ID: ${esc(p.company.taxNumber)}</div>` : ""}</div>
<div style="text-align:right"><div style="font-size:18px;font-weight:600">TAX INVOICE</div>
<div>${esc(i.invoiceNumber)}</div><div>Issue date: ${esc(fmtDate(i.issueDate))}</div><div>Due date: ${esc(fmtDate(i.dueDate))}</div>
<div>Quotation ${esc(i.quotationNumber)} rev ${i.revision}</div></div></div>
<div class="head" style="margin-top:20px"><div><b>Bill to</b><br>${esc(p.customer?.name)} (${esc(p.customer?.code)})<br>${esc(p.customer?.phone)} ${esc(p.customer?.email)}<br>${esc(p.customer?.address)}</div>
<div style="text-align:right"><b>Property</b><br>${esc(p.property?.name)} (${esc(p.property?.code)})<br>${esc(p.property?.address)}</div></div>
<table><thead><tr><th>#</th><th>Description</th><th class="r">Qty</th><th class="r">Unit price</th><th class="r">Amount</th></tr></thead><tbody>${rows}</tbody></table>
<table class="tot" style="width:320px;margin-left:auto">
<tr><td class="lbl">Subtotal</td><td class="r">${money(i.subtotal)}</td></tr>
${Number(i.surchargeTotal) ? `<tr><td class="lbl">Surcharges</td><td class="r">${money(i.surchargeTotal)}</td></tr>` : ""}
${Number(i.discountTotal) ? `<tr><td class="lbl">Discounts</td><td class="r">-${money(i.discountTotal)}</td></tr>` : ""}
${Number(i.inspectionFeeDeduction) ? `<tr><td class="lbl">Inspection fee deduction</td><td class="r">-${money(i.inspectionFeeDeduction)}</td></tr>` : ""}
<tr><td class="lbl">VAT</td><td class="r">${money(i.taxTotal)}</td></tr>
<tr><td class="lbl"><b>Total (${esc(i.currency)})</b></td><td class="r"><b>${money(i.grandTotal)}</b></td></tr>
<tr><td class="lbl">Paid</td><td class="r">${money(i.amountPaid)}</td></tr>
<tr><td class="lbl">Credited</td><td class="r">${money(i.creditedTotal)}</td></tr>
<tr><td class="lbl"><b>Balance due</b></td><td class="r"><b>${money(i.balance)}</b></td></tr></table>
${i.notes ? `<p style="margin-top:20px"><b>Notes:</b> ${esc(i.notes)}</p>` : ""}
<p style="margin-top:28px;color:#94a3b8;font-size:11px">Thank you for choosing ${esc(p.company.name || p.company.legalName)}.</p>
<p class="no-print"><button onclick="window.print()" style="padding:8px 14px;background:${esc(p.branding.primaryColor)};color:#fff;border:0;border-radius:6px;cursor:pointer">Print</button></p>
</body></html>`;
  const w = window.open("", "_blank", "noopener");
  if (!w) return false;
  w.document.write(html);
  w.document.close();
  return true;
}

export default function InvoiceDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { hasPermission } = useAuth();
  const [inv, setInv] = useState<Inv | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { busy, error: actionError, run } = useAction();
  const [dialog, setDialog] = useState<"void" | "issue" | null>(null);
  const [overrideAmount, setOverrideAmount] = useState("");
  const [overrideReason, setOverrideReason] = useState("");
  const [overrideBusy, setOverrideBusy] = useState(false);
  const [overrideError, setOverrideError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(() => {
    api<Inv>(`/api/finance/invoices/${id}`)
      .then((d) => {
        setInv(d);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, [id]);
  useEffect(() => {
    load();
  }, [load]);

  if (error) return <ErrorBanner error={error} />;
  if (!inv) return <Spinner />;

  const act = (path: string, body?: unknown, ok?: string) =>
    run(() => api(path, { method: "POST", body: JSON.stringify(body ?? {}) })).then((done) => {
      if (done) {
        setNotice(ok ?? null);
        load();
      }
      return done;
    });

  const canIssue = ["DRAFT", "PENDING_APPROVAL"].includes(inv.status) && hasPermission("invoices.issue");
  const canApprove = ["DRAFT", "PENDING_APPROVAL"].includes(inv.status) && hasPermission("invoices.approve");
  const canVoid = ["DRAFT", "PENDING_APPROVAL", "ISSUED"].includes(inv.status) && hasPermission("invoices.void");
  const canOverride = inv.status === "DRAFT" && hasPermission("invoices.override_amount");

  const doOverride = async () => {
    setOverrideBusy(true);
    setOverrideError(null);
    try {
      await api(`/api/finance/invoices/${inv.id}`, { method: "PATCH", body: JSON.stringify({ totalOverride: overrideAmount, overrideReason }) });
      setOverrideAmount("");
      setOverrideReason("");
      setNotice("Invoice amount overridden (audited).");
      load();
    } catch (e) {
      setOverrideError((e as Error).message);
    } finally {
      setOverrideBusy(false);
    }
  };

  const doPrint = async () => {
    try {
      const p = await api<PrintData>(`/api/finance/invoices/${inv.id}/print`);
      if (!printInvoice(p)) setError("Pop-up blocked - allow pop-ups to print the invoice.");
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div>
      <PageHeader title={`Invoice ${inv.invoiceNumber}`} subtitle={`Quotation ${inv.quotationNumber} rev ${inv.revision}${inv.workOrder ? ` - work order ${inv.workOrder.workOrderNumber}` : ""}`}>
        <div className="flex flex-wrap gap-2">
          <FinChip value={inv.status} />
          {hasPermission("invoices.print") && inv.status !== "DRAFT" ? (
            <button className="btn-secondary" onClick={doPrint}>
              Print / PDF
            </button>
          ) : null}
          {canApprove ? (
            <button className="btn-secondary" disabled={busy} onClick={() => act(`/api/finance/invoices/${inv.id}/approve`, {}, "Invoice approved.")}>
              Approve
            </button>
          ) : null}
          {canIssue ? (
            <button className="btn-primary" disabled={busy} onClick={() => setDialog("issue")}>
              Issue invoice
            </button>
          ) : null}
          {canVoid ? (
            <button className="btn-danger" disabled={busy} onClick={() => setDialog("void")}>
              Void
            </button>
          ) : null}
        </div>
      </PageHeader>
      {notice ? <div className="mb-3 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{notice}</div> : null}
      <ErrorBanner error={actionError} />
      {inv.approvalRequired && !inv.approvedAt && ["DRAFT", "PENDING_APPROVAL"].includes(inv.status) ? (
        <div className="mb-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">Approval by another user is required before this invoice can be issued (four-eyes).</div>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="card overflow-x-auto lg:col-span-2">
          <table className="min-w-full divide-y divide-slate-200">
            <thead className="bg-slate-50">
              <tr>
                <th className="table-th">#</th>
                <th className="table-th">Description</th>
                <th className="table-th">Type</th>
                <th className="table-th text-right">Qty</th>
                <th className="table-th text-right">Unit price</th>
                <th className="table-th text-right">VAT %</th>
                <th className="table-th text-right">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {inv.lines.map((l, idx) => (
                <tr key={l.id}>
                  <td className="table-td">{idx + 1}</td>
                  <td className="table-td">
                    {l.description}
                    {l.isInformational ? <span className="ml-2 badge bg-slate-100 text-slate-500">informational</span> : null}
                  </td>
                  <td className="table-td text-xs text-slate-500">{l.lineType.replace(/_/g, " ").toLowerCase()}</td>
                  <td className="table-td text-right">{Number(l.quantity)}</td>
                  <td className="table-td text-right">{money(l.unitPrice)}</td>
                  <td className="table-td text-right">{l.taxRate === null ? "-" : `${Number(l.taxRate)}%`}</td>
                  <td className="table-td text-right">{l.isInformational ? `(${money(l.lineTotal)})` : money(l.lineTotal)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="border-t border-slate-200 px-4 py-3 text-sm">
            <div className="ml-auto max-w-xs space-y-1">
              <KV label="Subtotal">{money(inv.subtotal)}</KV>
              {Number(inv.surchargeTotal) ? <KV label="Surcharges">{money(inv.surchargeTotal)}</KV> : null}
              {Number(inv.discountTotal) ? <KV label="Discounts">-{money(inv.discountTotal)}</KV> : null}
              {Number(inv.inspectionFeeDeduction) ? <KV label="Inspection fee deduction">-{money(inv.inspectionFeeDeduction)}</KV> : null}
              <KV label="VAT">{money(inv.taxTotal)}</KV>
              <KV label={<b>Total ({inv.currency})</b>}>
                <b>{money(inv.grandTotal)}</b>
              </KV>
              <KV label="Paid">{money(inv.amountPaid)}</KV>
              <KV label="Credited">{money(inv.creditedTotal)}</KV>
              <KV label={<b>Balance</b>}>
                <b className="text-red-700">{money(inv.balance)}</b>
              </KV>
            </div>
          </div>
        </div>

        <div className="space-y-4">
          <div className="card p-4 text-sm">
            <h2 className="mb-2 text-sm font-semibold text-slate-700">Details</h2>
            <KV label="Customer">
              {inv.customer ? (
                <Link className="text-blue-700 hover:underline" to={`/customers/${inv.customer.id}`}>
                  {customerName(inv.customer)}
                </Link>
              ) : (
                "-"
              )}
            </KV>
            <KV label="Property">{inv.property?.name ?? "-"}</KV>
            <KV label="Issue date">{fmtDate(inv.issueDate)}</KV>
            <KV label="Due date">{fmtDate(inv.dueDate)}</KV>
            <KV label="Journal">
              <JournalLink id={inv.journalEntryId} />
            </KV>
            {inv.notes ? <KV label="Notes (customer)">{inv.notes}</KV> : null}
            {inv.internalNotes ? <KV label="Internal notes">{inv.internalNotes}</KV> : null}
          </div>

          {canOverride ? (
            <div className="card p-4">
              <h2 className="mb-2 text-sm font-semibold text-slate-700">Override total</h2>
              <p className="mb-2 text-xs text-slate-500">Changing the amount away from the quotation snapshot is audited and needs a reason.</p>
              <ErrorBanner error={overrideError} />
              <div className="space-y-2">
                <Field label="New total">
                  <input className="input" inputMode="decimal" value={overrideAmount} onChange={(e) => setOverrideAmount(e.target.value)} placeholder={inv.grandTotal} />
                </Field>
                <Field label="Reason">
                  <input className="input" value={overrideReason} onChange={(e) => setOverrideReason(e.target.value)} />
                </Field>
                <button className="btn-secondary" disabled={overrideBusy || !overrideAmount || overrideReason.trim().length < 3} onClick={doOverride}>
                  {overrideBusy ? "Saving..." : "Save override"}
                </button>
              </div>
            </div>
          ) : null}

          <div className="card p-4 text-sm">
            <h2 className="mb-2 text-sm font-semibold text-slate-700">Receipts</h2>
            {inv.receipts.length === 0 ? <p className="text-xs text-slate-400">No receipts allocated.</p> : null}
            <ul className="divide-y divide-slate-100">
              {inv.receipts.map((r) => (
                <li key={r.id} className="flex items-center justify-between py-1.5">
                  <span className="font-mono text-xs">{r.receipt.receiptNumber}</span>
                  <span className="text-xs text-slate-500">{r.receipt.collectedBy === "TECHNICIAN" ? "by technician" : r.receipt.method.toLowerCase()} - {fmtDate(r.receipt.receiptDate)}</span>
                  <span>{money(r.amount)}</span>
                  <FinChip value={r.receipt.status} />
                </li>
              ))}
            </ul>
            <h2 className="mb-2 mt-4 text-sm font-semibold text-slate-700">Credit notes</h2>
            {inv.creditNotes.length === 0 ? <p className="text-xs text-slate-400">No credit notes.</p> : null}
            <ul className="divide-y divide-slate-100">
              {inv.creditNotes.map((c) => (
                <li key={c.id} className="flex items-center justify-between py-1.5">
                  <span className="font-mono text-xs">{c.creditNoteNumber}</span>
                  <span className="max-w-40 truncate text-xs text-slate-500">{c.reason}</span>
                  <span>{money(c.total)}</span>
                  <FinChip value={c.status} />
                </li>
              ))}
            </ul>
          </div>

          <div className="card p-4">
            <h2 className="mb-2 text-sm font-semibold text-slate-700">Attachments</h2>
            <AttachmentPanel entityType="INVOICE" entityId={inv.id} category="DOCUMENT" />
          </div>
        </div>
      </div>

      {dialog === "issue" ? (
        <ReasonDialog
          title="Issue invoice"
          message="Issuing posts Accounts Receivable (Dr 1200 / Cr revenue / Cr VAT) in today's open period. A reason is only required when the accounting period is soft-closed."
          confirmLabel="Issue"
          busy={busy}
          onCancel={() => setDialog(null)}
          onConfirm={async (reason) => {
            const done = await act(`/api/finance/invoices/${inv.id}/issue`, { overrideReason: reason }, "Invoice issued and posted to Accounts Receivable.");
            if (done) setDialog(null);
          }}
        />
      ) : null}
      {dialog === "void" ? (
        <ReasonDialog
          title="Void invoice"
          message="An issued invoice without receipts or credit notes is reversed with a mirror journal entry; its AR item is cancelled."
          confirmLabel="Void invoice"
          danger
          busy={busy}
          onCancel={() => setDialog(null)}
          onConfirm={async (reason) => {
            const done = await act(`/api/finance/invoices/${inv.id}/void`, { reason }, "Invoice voided.");
            if (done) setDialog(null);
          }}
        />
      ) : null}
    </div>
  );
}
