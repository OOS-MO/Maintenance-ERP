// PART 04 §16-6: Quotation detail - status machine cockpit. Every action
// calls the real transition endpoint; the print modal renders the
// customer-safe payload only (never internalCost / notesInternal).
import { useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { api, openStoredFile, uploadFile } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ErrorBanner, Field, Modal, Spinner, SuccessBanner } from "../../components/ui";
import { PageHeader, fmtDate, fmtDateTime, humanize } from "../../components/master";
import { CommercialChip, CHANNELS, fmtAmount } from "../../components/commercial";
import { Detail, PriorityChip, ReasonDialog, SectionCard, Timeline, useDetail } from "../../components/ops";

interface PriceSnapshot {
  priceType?: string;
  basePrice?: string | null;
  minPrice?: string | null;
  maxPrice?: string | null;
  technicianFinalPrice?: string | null;
  surchargePercent?: number;
  surchargeMatches?: { code: string; nameEn: string; nameAr: string | null; percent: number; type: string }[];
  pricedUrgent?: boolean;
}

interface QuotationLine {
  id: string;
  lineType: string;
  serviceId: string | null;
  inventoryItemId: string | null;
  inspectionFeeId: string | null;
  description: string;
  quantity: string;
  unitPrice: string;
  lineTotal: string;
  priceSnapshot: PriceSnapshot | null;
  supplierId: string | null;
  supplierInvoiceFileId: string | null;
  internalCost: string | null;
  taxRate: string | null;
  sortOrder: number;
}

interface QuotationEvent {
  id: string;
  type: string;
  notes: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
  user: { id: string; fullName: string } | null;
}

interface QuotationDetail {
  id: string;
  quotationNumber: string;
  revision: number;
  status: string;
  priority: string;
  currency: string;
  exchangeRate: string | null;
  subtotal: string;
  surchargeTotal: string;
  partsTotal: string;
  inspectionFeeTotal: string;
  discountTotal: string;
  taxTotal: string;
  grandTotal: string;
  validUntil: string;
  isExpired: boolean;
  createdAt: string;
  sentAt: string | null;
  scheduledFor: string | null;
  unit: string | null;
  decisionChannel: string | null;
  decisionContactName: string | null;
  decisionReason: string | null;
  decisionEvidenceFileId: string | null;
  decisionRecordedBy: { id: string; fullName: string } | null;
  customerDecisionAt: string | null;
  notesInternal: string | null;
  notesCustomer: string | null;
  terms: string | null;
  warrantyDays: number | null;
  internalApprovalRequired: boolean;
  internalApprovedBy: { id: string; fullName: string } | null;
  supersedes: { id: string; revision: number; status: string } | null;
  addendumOfWorkOrder: { id: string; workOrderNumber: string } | null;
  customer: { id: string; code: string; firstName: string | null; lastName: string | null; companyName: string | null };
  property: { id: string; code: string; name: string };
  category: { id: string; nameEn: string };
  service: { id: string; nameEn: string } | null;
  serviceRequest: { id: string; requestNumber: string } | null;
  workOrder: { id: string; workOrderNumber: string } | null;
  lines: QuotationLine[];
  events: QuotationEvent[];
}

interface PrintPayload {
  company: { nameEn: string; nameAr: string; phone: string; email: string };
  quotationNumber: string;
  revision: number;
  status: string;
  validUntil: string;
  issuedAt: string;
  warrantyDays: number | null;
  notesCustomer: string | null;
  terms: string | null;
  currency: string;
  customer: { firstName: string | null; lastName: string | null; companyName: string | null; primaryPhone: string; email: string };
  property: { name: string; compound: string | null; zone: string | null; unitNumber: string | null; address: string | null };
  category: { nameEn: string; nameAr: string | null };
  service: { nameEn: string; nameAr: string | null } | null;
  lines: { lineType: string; description: string; quantity: string; unitPrice: string; lineTotal: string; taxRate: string | null; priceSnapshot: PriceSnapshot }[];
  totals: {
    subtotal: string;
    surchargeTotal: string;
    partsTotal: string;
    inspectionFeeTotal: string;
    discountTotal: string;
    taxTotal: string;
    grandTotal: string;
  };
}

const customerLabel = (c: { firstName: string | null; lastName: string | null; companyName: string | null }) =>
  c.companyName ?? `${c.firstName ?? ""} ${c.lastName ?? ""}`.trim();

export default function QuotationDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { hasPermission } = useAuth();
  const { data, error, setError, reload } = useDetail<QuotationDetail>(`/api/quotations/${id}`);

  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [convertedWorkOrder, setConvertedWorkOrder] = useState<{ id: string; workOrderNumber: string } | null>(null);
  const [showCancel, setShowCancel] = useState(false);
  const [showRejectInternal, setShowRejectInternal] = useState(false);
  const [showDecision, setShowDecision] = useState(false);
  const [showConvert, setShowConvert] = useState(false);
  const [printData, setPrintData] = useState<PrintPayload | null>(null);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const submitInternal = () =>
    run(async () => {
      await api(`/api/quotations/${id}/submit-internal`, { method: "POST", body: JSON.stringify({}) });
      setNotice("Quotation submitted - the internal approval desk decides next (or it is ready to send).");
      reload();
    });

  const approveInternal = () =>
    run(async () => {
      await api(`/api/quotations/${id}/approve-internal`, { method: "POST", body: JSON.stringify({ approve: true }) });
      setNotice("Quotation approved internally - it is ready to send.");
      reload();
    });

  const rejectInternal = (reason: string) =>
    run(async () => {
      await api(`/api/quotations/${id}/approve-internal`, { method: "POST", body: JSON.stringify({ approve: false, reason }) });
      setShowRejectInternal(false);
      setNotice("Quotation returned to DRAFT by internal rejection.");
      reload();
    });

  const send = () =>
    run(async () => {
      await api(`/api/quotations/${id}/send`, { method: "POST", body: JSON.stringify({}) });
      setNotice("Quotation marked as sent - record the customer decision once received.");
      reload();
    });

  const cancel = (reason: string) =>
    run(async () => {
      await api(`/api/quotations/${id}/cancel`, { method: "POST", body: JSON.stringify({ reason }) });
      setShowCancel(false);
      setNotice("Quotation cancelled.");
      reload();
    });

  const revise = () =>
    run(async () => {
      const created = await api<{ id: string; revision: number }>(`/api/quotations/${id}/revise`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      setNotice(`Revision ${created.revision} created as DRAFT.`);
      navigate(`/commercial/quotations/${created.id}/edit`);
    });

  const openPrint = () =>
    run(async () => {
      const payload = await api<PrintPayload>(`/api/quotations/${id}/print`);
      setPrintData(payload);
    });

  const openInvoiceFile = async (fileId: string) => {
    try {
      await openStoredFile(fileId, "supplier-invoice");
    } catch (e) {
      setError((e as Error).message);
    }
  };

  if (!data) return error ? <ErrorBanner error={error} /> : <Spinner label="Loading quotation…" />;

  const status = data.status;
  const can = {
    submit: hasPermission("quotations.submit_internal"),
    approve: hasPermission("quotations.approve_internal"),
    send: hasPermission("quotations.send"),
    decision: hasPermission("quotations.customer_decision.record"),
    revise: hasPermission("quotations.revise"),
    cancel: hasPermission("quotations.cancel"),
    convert: hasPermission("quotations.convert"),
    print: hasPermission("quotations.export"),
    edit: hasPermission("quotations.update"),
  };

  return (
    <div className="space-y-6">
      <PageHeader title={`Quotation ${data.quotationNumber} rev ${data.revision}`} subtitle={`${customerLabel(data.customer)} · ${data.property.name}`}>
        <div className="flex flex-wrap items-center gap-2">
          <CommercialChip value={status} />
          <PriorityChip value={data.priority} />
          {data.isExpired ? <span className="badge bg-amber-100 text-amber-700">Expired</span> : null}
          <Link className="btn-secondary" to="/commercial/quotations">Back</Link>
        </div>
      </PageHeader>

      {notice ? <SuccessBanner>{notice}</SuccessBanner> : null}
      {convertedWorkOrder ? (
        <div className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          Converted to work order{" "}
          <Link className="font-medium text-blue-700 hover:underline" to={`/operations/work-orders/${convertedWorkOrder.id}`}>
            {convertedWorkOrder.workOrderNumber}
          </Link>
          .
        </div>
      ) : null}
      {error ? <ErrorBanner error={error} /> : null}

      {data.supersedes ? (
        <p className="text-sm text-slate-500">
          Supersedes{" "}
          <Link className="text-blue-700 hover:underline" to={`/commercial/quotations/${data.supersedes.id}`}>
            revision {data.supersedes.revision}
          </Link>{" "}
          (<CommercialChip value={data.supersedes.status} />)
        </p>
      ) : null}

      <div className="card p-4">
        <div className="flex flex-wrap gap-2">
          {status === "DRAFT" && can.submit ? (
            <button className="btn-primary" onClick={submitInternal} disabled={busy}>Submit for internal approval</button>
          ) : null}
          {status === "PENDING_INTERNAL_APPROVAL" && can.approve ? (
            <>
              <button className="btn-primary" onClick={approveInternal} disabled={busy}>Approve internally</button>
              <button className="btn-danger" onClick={() => setShowRejectInternal(true)} disabled={busy}>Reject</button>
            </>
          ) : null}
          {status === "READY_TO_SEND" && can.send ? (
            <button className="btn-primary" onClick={send} disabled={busy}>Mark as sent</button>
          ) : null}
          {status === "SENT" && can.decision ? (
            <button className="btn-primary" onClick={() => setShowDecision(true)} disabled={busy}>Record customer decision</button>
          ) : null}
          {["SENT", "CUSTOMER_APPROVED", "CUSTOMER_REJECTED", "EXPIRED"].includes(status) && can.revise ? (
            <button className="btn-secondary" onClick={revise} disabled={busy}>Revise (new revision)</button>
          ) : null}
          {status === "CUSTOMER_APPROVED" && can.convert ? (
            <button className="btn-primary" onClick={() => setShowConvert(true)} disabled={busy}>Convert to work order</button>
          ) : null}
          {["DRAFT", "PENDING_INTERNAL_APPROVAL"].includes(status) && can.edit ? (
            <Link className="btn-secondary" to={`/commercial/quotations/${data.id}/edit`}>Edit</Link>
          ) : null}
          {can.cancel && !["CANCELLED", "SUPERSEDED", "CONVERTED_TO_WORK_ORDER"].includes(status) ? (
            <button className="btn-danger" onClick={() => setShowCancel(true)} disabled={busy}>Cancel</button>
          ) : null}
          {can.print ? (
            <button className="btn-secondary" onClick={openPrint} disabled={busy}>Print view</button>
          ) : null}
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <SectionCard title="Quotation information">
            <div className="grid gap-4 sm:grid-cols-3">
              <Detail label="Customer">
                <Link className="text-blue-700 hover:underline" to={`/customers/${data.customer.id}`}>
                  {customerLabel(data.customer)}
                </Link>
              </Detail>
              <Detail label="Property">
                <Link className="text-blue-700 hover:underline" to={`/properties/${data.property.id}`}>
                  {data.property.name}
                </Link>
                {data.unit ? ` · ${data.unit}` : ""}
              </Detail>
              <Detail label="Category">{data.category.nameEn}</Detail>
              <Detail label="Service">{data.service?.nameEn ?? "—"}</Detail>
              <Detail label="Scheduled for">{fmtDateTime(data.scheduledFor)}</Detail>
              <Detail label="Valid until">{fmtDateTime(data.validUntil)}</Detail>
              <Detail label="Currency">
                {data.currency}
                {data.exchangeRate ? ` (rate ${data.exchangeRate})` : ""}
              </Detail>
              <Detail label="Warranty">{data.warrantyDays !== null ? `${data.warrantyDays} days` : "—"}</Detail>
              <Detail label="Internal approval required">{data.internalApprovalRequired ? "Yes" : "No"}</Detail>
              <Detail label="Internally approved by">{data.internalApprovedBy?.fullName ?? "—"}</Detail>
              {data.serviceRequest ? (
                <Detail label="Service request">
                  <Link className="text-blue-700 hover:underline" to={`/operations/requests/${data.serviceRequest.id}`}>
                    {data.serviceRequest.requestNumber}
                  </Link>
                </Detail>
              ) : null}
              {data.workOrder ? (
                <Detail label="Work order">
                  <Link className="text-blue-700 hover:underline" to={`/operations/work-orders/${data.workOrder.id}`}>
                    {data.workOrder.workOrderNumber}
                  </Link>
                </Detail>
              ) : null}
              {data.addendumOfWorkOrder ? (
                <Detail label="Addendum of WO">
                  <Link className="text-blue-700 hover:underline" to={`/operations/work-orders/${data.addendumOfWorkOrder.id}`}>
                    {data.addendumOfWorkOrder.workOrderNumber}
                  </Link>
                </Detail>
              ) : null}
            </div>
            <div className="mt-4 grid gap-4 sm:grid-cols-3">
              <Detail label="Decision channel">{data.decisionChannel ? humanize(data.decisionChannel) : "—"}</Detail>
              <Detail label="Decision contact">{data.decisionContactName ?? "—"}</Detail>
              <Detail label="Customer decision at">{fmtDateTime(data.customerDecisionAt)}</Detail>
              <Detail label="Decision recorded by">{data.decisionRecordedBy?.fullName ?? "—"}</Detail>
              <Detail label="Evidence">
                {data.decisionEvidenceFileId ? (
                  <button
                    type="button"
                    className="text-blue-700 hover:underline"
                    onClick={() => void openStoredFile(data.decisionEvidenceFileId!, "decision-evidence")}
                  >
                    Open evidence file
                  </button>
                ) : (
                  "—"
                )}
              </Detail>
              <Detail label="Sent at">{fmtDateTime(data.sentAt)}</Detail>
              <Detail label="Created at">{fmtDateTime(data.createdAt)}</Detail>
            </div>
            {data.decisionReason ? (
              <p className="mt-4 text-sm text-slate-500"><strong>Decision reason:</strong> {data.decisionReason}</p>
            ) : null}
          </SectionCard>

          <SectionCard title="Lines" subtitle={`${data.lines.length} line(s) - prices snapshotted at save time`}>
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200">
                <thead className="bg-slate-50">
                  <tr>
                    <th className="table-th">Type</th>
                    <th className="table-th">Description</th>
                    <th className="table-th">Qty</th>
                    <th className="table-th">Unit price</th>
                    <th className="table-th">Line total</th>
                    <th className="table-th">Tax %</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.lines.map((line) => (
                    <tr key={line.id}>
                      <td className="table-td"><CommercialChip value={line.lineType} /></td>
                      <td className="table-td">
                        <div className="font-medium text-slate-800">{line.description}</div>
                        {line.lineType === "SERVICE" && line.priceSnapshot ? (
                          <div className="text-xs text-slate-400">
                            {line.priceSnapshot.surchargePercent
                              ? `Surcharge +${line.priceSnapshot.surchargePercent}% (${(line.priceSnapshot.surchargeMatches ?? []).map((m) => m.nameEn).join(", ") || "none"})`
                              : "No surcharge"}
                            {line.priceSnapshot.priceType ? ` · ${line.priceSnapshot.priceType.toLowerCase()}` : ""}
                            {line.priceSnapshot.technicianFinalPrice ? ` · technician ${fmtAmount(line.priceSnapshot.technicianFinalPrice, data.currency)}` : ""}
                          </div>
                        ) : null}
                        {line.supplierInvoiceFileId ? (
                          <button
                            type="button"
                            className="text-xs text-blue-700 hover:underline"
                            onClick={() => void openInvoiceFile(line.supplierInvoiceFileId!)}
                          >
                            Supplier invoice (open file)
                          </button>
                        ) : null}
                      </td>
                      <td className="table-td">{line.quantity}</td>
                      <td className="table-td">{fmtAmount(line.unitPrice, data.currency)}</td>
                      <td className="table-td font-medium">{fmtAmount(line.lineTotal, data.currency)}</td>
                      <td className="table-td">{line.taxRate ?? "—"}</td>
                    </tr>
                  ))}
                  {data.lines.length === 0 ? (
                    <tr><td className="table-td py-8 text-center text-slate-400" colSpan={6}>No lines recorded.</td></tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </SectionCard>

          <SectionCard title="Status timeline" subtitle="Immutable quotation events">
            <Timeline
              items={data.events.map((ev) => ({
                id: ev.id,
                at: ev.createdAt,
                title: `${humanize(ev.type)}${ev.user ? ` — ${ev.user.fullName}` : ""}`,
                body: ev.notes ?? (ev.metadata ? JSON.stringify(ev.metadata) : null),
              }))}
            />
          </SectionCard>
        </div>

        <div className="space-y-6">
          <SectionCard title="Totals" subtitle="Computed by the server (Decimal)">
            <dl className="space-y-1.5 text-sm">
              <TotalRow label="Subtotal" value={data.subtotal} currency={data.currency} />
              <TotalRow label="Surcharge total" value={data.surchargeTotal} currency={data.currency} />
              <TotalRow label="Parts total" value={data.partsTotal} currency={data.currency} />
              <TotalRow label="Inspection fee total" value={data.inspectionFeeTotal} currency={data.currency} />
              <TotalRow label="Discount total" value={data.discountTotal} currency={data.currency} />
              <TotalRow label="Tax total" value={data.taxTotal} currency={data.currency} />
              <div className="mt-2 flex items-center justify-between border-t border-slate-200 pt-2 text-base font-semibold text-slate-800">
                <span>Grand total</span>
                <span>{fmtAmount(data.grandTotal, data.currency)}</span>
              </div>
            </dl>
            <div className="mt-4 space-y-2 text-sm text-slate-600">
              {data.warrantyDays !== null ? <p><strong>Warranty:</strong> {data.warrantyDays} days</p> : null}
              {data.notesCustomer ? (
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Customer notes (printed)</div>
                  <p className="whitespace-pre-wrap">{data.notesCustomer}</p>
                </div>
              ) : null}
              {data.terms ? (
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Terms</div>
                  <p className="whitespace-pre-wrap">{data.terms}</p>
                </div>
              ) : null}
            </div>
          </SectionCard>

          <SectionCard title="Internal" subtitle="Internal - never printed">
            {data.notesInternal ? (
              <p className="whitespace-pre-wrap text-sm text-slate-700">{data.notesInternal}</p>
            ) : (
              <p className="text-sm text-slate-400">No internal notes.</p>
            )}
          </SectionCard>
        </div>
      </div>

      {/* ---------------- dialogs ---------------- */}

      {showCancel ? (
        <ReasonDialog
          title="Cancel quotation"
          message="Cancellation stores a mandatory reason and returns a pending request to the review desk if linked."
          confirmLabel="Cancel quotation"
          reasonLabel="Reason"
          danger
          onConfirm={cancel}
          onCancel={() => setShowCancel(false)}
          busy={busy}
        />
      ) : null}

      {showRejectInternal ? (
        <ReasonDialog
          title="Reject internally"
          message="Internal rejection returns the quotation to DRAFT. A reason is required."
          confirmLabel="Reject"
          reasonLabel="Reason"
          danger
          onConfirm={rejectInternal}
          onCancel={() => setShowRejectInternal(false)}
          busy={busy}
        />
      ) : null}

      {showDecision ? (
        <DecisionDialog
          onSubmit={(payload) =>
            run(async () => {
              await api(`/api/quotations/${id}/decision`, { method: "POST", body: JSON.stringify(payload) });
              setShowDecision(false);
              setNotice("Customer decision recorded.");
              reload();
            })
          }
          onClose={() => setShowDecision(false)}
          busy={busy}
          error={error}
        />
      ) : null}

      {showConvert ? (
        <ConvertDialog
          onSubmit={(payload) =>
            run(async () => {
              const result = await api<{ workOrder: { id: string; workOrderNumber: string } }>(`/api/quotations/${id}/convert`, {
                method: "POST",
                body: JSON.stringify(payload),
              });
              setShowConvert(false);
              setConvertedWorkOrder(result.workOrder);
              setNotice(`Work order ${result.workOrder.workOrderNumber} created/linked from this quotation.`);
              reload();
            })
          }
          onClose={() => setShowConvert(false)}
          busy={busy}
          error={error}
        />
      ) : null}

      {printData ? (
        <Modal title={`Print view - ${printData.quotationNumber} rev ${printData.revision}`} onClose={() => setPrintData(null)} wide>
          <div className="mb-4 flex items-center justify-between">
            <div>
              <div className="text-lg font-semibold">{printData.company.nameEn}</div>
              <div dir="rtl" className="text-sm text-slate-500">{printData.company.nameAr}</div>
              <div className="text-xs text-slate-400">{printData.company.phone} · {printData.company.email}</div>
            </div>
            <button className="btn-secondary !py-1.5" onClick={() => window.print()}>Print</button>
          </div>
          <div className="mb-4 grid gap-2 text-sm sm:grid-cols-2">
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Customer</div>
              <div>{customerLabel(printData.customer)}</div>
              <div className="text-xs text-slate-500">{printData.customer.primaryPhone}{printData.customer.email ? ` · ${printData.customer.email}` : ""}</div>
            </div>
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Property</div>
              <div>{printData.property.name}</div>
              <div className="text-xs text-slate-500">
                {[printData.property.compound, printData.property.zone, printData.property.unitNumber, printData.property.address].filter(Boolean).join(" · ")}
              </div>
            </div>
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Quotation</div>
              <div>{printData.quotationNumber} rev {printData.revision} · valid until {fmtDate(printData.validUntil)}</div>
            </div>
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Service</div>
              <div>
                {printData.service ? printData.service.nameEn : printData.category.nameEn} <span dir="rtl" className="text-slate-500"> / {printData.service?.nameAr ?? printData.category.nameAr}</span>
              </div>
            </div>
          </div>
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50">
              <tr>
                <th className="table-th">Description</th>
                <th className="table-th">Qty</th>
                <th className="table-th">Unit price</th>
                <th className="table-th">Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {printData.lines.map((l, i) => (
                <tr key={i}>
                  <td className="table-td">{l.description}</td>
                  <td className="table-td">{l.quantity}</td>
                  <td className="table-td">{fmtAmount(l.unitPrice, printData.currency)}</td>
                  <td className="table-td">{fmtAmount(l.lineTotal, printData.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <dl className="mt-4 space-y-1 text-sm">
            <TotalRow label="Subtotal" value={printData.totals.subtotal} currency={printData.currency} />
            <TotalRow label="Surcharge total" value={printData.totals.surchargeTotal} currency={printData.currency} />
            <TotalRow label="Parts total" value={printData.totals.partsTotal} currency={printData.currency} />
            <TotalRow label="Inspection fee total" value={printData.totals.inspectionFeeTotal} currency={printData.currency} />
            <TotalRow label="Discount total" value={printData.totals.discountTotal} currency={printData.currency} />
            <TotalRow label="Tax total" value={printData.totals.taxTotal} currency={printData.currency} />
            <div className="flex items-center justify-between border-t border-slate-200 pt-2 text-base font-semibold text-slate-800">
              <span>Grand total</span>
              <span>{fmtAmount(printData.totals.grandTotal, printData.currency)}</span>
            </div>
          </dl>
          {printData.warrantyDays !== null ? <p className="mt-2 text-xs text-slate-500">Warranty: {printData.warrantyDays} days</p> : null}
          {printData.notesCustomer ? <p className="mt-2 whitespace-pre-wrap text-sm text-slate-600">{printData.notesCustomer}</p> : null}
          {printData.terms ? <p className="mt-2 whitespace-pre-wrap text-xs text-slate-500">{printData.terms}</p> : null}
        </Modal>
      ) : null}
    </div>
  );
}

function TotalRow({ label, value, currency }: { label: string; value: string; currency: string }) {
  return (
    <div className="flex items-center justify-between text-slate-600">
      <dt>{label}</dt>
      <dd>{fmtAmount(value, currency)}</dd>
    </div>
  );
}

function DecisionDialog({
  onSubmit,
  onClose,
  busy,
  error,
}: {
  onSubmit: (payload: Record<string, unknown>) => void;
  onClose: () => void;
  busy: boolean;
  error: string | null;
}) {
  const [form, setForm] = useState({
    decision: "APPROVED" as "APPROVED" | "REJECTED",
    channel: "PHONE" as (typeof CHANNELS)[number],
    contactName: "",
    reason: "",
    evidenceFileId: "",
    evidenceFileName: "",
  });
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (form.decision === "REJECTED" && !form.reason.trim()) return; // required
    const payload: Record<string, unknown> = { decision: form.decision, channel: form.channel };
    if (form.contactName.trim()) payload.contactName = form.contactName.trim();
    if (form.reason.trim()) payload.reason = form.reason.trim();
    if (form.evidenceFileId) payload.evidenceFileId = form.evidenceFileId;
    onSubmit(payload);
  };

  return (
    <Modal title="Record customer decision / قرار العميل" onClose={onClose}>
      <form onSubmit={submit}>
        <ErrorBanner error={uploadError ?? error} />
        <div className="grid grid-cols-2 gap-3">
          <Field label="Decision">
            <select className="input" value={form.decision} onChange={(e) => setForm({ ...form, decision: e.target.value as "APPROVED" | "REJECTED" })}>
              <option value="APPROVED">Approved</option>
              <option value="REJECTED">Rejected</option>
            </select>
          </Field>
          <Field label="Channel">
            <select className="input" value={form.channel} onChange={(e) => setForm({ ...form, channel: e.target.value as (typeof CHANNELS)[number] })}>
              {CHANNELS.map((c) => (
                <option key={c} value={c}>{humanize(c)}</option>
              ))}
            </select>
          </Field>
        </div>
        <div className="mt-3">
          <Field label="Contact name (optional)">
            <input className="input" value={form.contactName} onChange={(e) => setForm({ ...form, contactName: e.target.value })} />
          </Field>
        </div>
        <div className="mt-3">
          <Field label={form.decision === "REJECTED" ? "Reason (required for rejection)" : "Reason (optional)"}>
            <textarea className="input" rows={2} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} />
          </Field>
        </div>
        <div className="mt-3">
          <Field label="Evidence (optional - screenshot / message export)">
            {form.evidenceFileId ? (
              <div className="flex items-center gap-2 text-sm text-slate-600">
                <span className="truncate">{form.evidenceFileName}</span>
                <button type="button" className="btn-secondary !px-2 !py-0.5 text-xs" onClick={() => setForm({ ...form, evidenceFileId: "", evidenceFileName: "" })}>
                  Remove
                </button>
              </div>
            ) : (
              <input
                type="file"
                className="text-sm"
                disabled={uploading}
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (!f) return;
                  setUploading(true);
                  setUploadError(null);
                  try {
                    const uploaded = await uploadFile(f);
                    setForm((prev) => ({ ...prev, evidenceFileId: uploaded.id, evidenceFileName: uploaded.originalName }));
                  } catch (err) {
                    setUploadError((err as Error).message);
                  } finally {
                    setUploading(false);
                  }
                }}
              />
            )}
          </Field>
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={busy || uploading || (form.decision === "REJECTED" && !form.reason.trim())}>
            {busy ? "Recording…" : "Record decision"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function ConvertDialog({
  onSubmit,
  onClose,
  busy,
  error,
}: {
  onSubmit: (payload: Record<string, unknown>) => void;
  onClose: () => void;
  busy: boolean;
  error: string | null;
}) {
  const [form, setForm] = useState({
    workOrderId: "",
    workOrderType: "CORRECTIVE_MAINTENANCE",
    jobDescription: "",
    plannedStartDate: "",
    plannedCompletionDate: "",
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const payload: Record<string, unknown> = {};
    if (form.workOrderId.trim()) payload.workOrderId = form.workOrderId.trim();
    payload.workOrderType = form.workOrderType;
    if (form.jobDescription.trim()) payload.jobDescription = form.jobDescription.trim();
    if (form.plannedStartDate) payload.plannedStartDate = new Date(form.plannedStartDate).toISOString();
    if (form.plannedCompletionDate) payload.plannedCompletionDate = new Date(form.plannedCompletionDate).toISOString();
    onSubmit(payload);
  };

  return (
    <Modal title="Convert to work order" onClose={onClose}>
      <form onSubmit={submit}>
        <ErrorBanner error={error} />
        <Field label="Existing work order id (optional)" hint="Leave empty to create a new work order from this quotation.">
          <input className="input" placeholder="Work order id to link (emergency exception)" value={form.workOrderId} onChange={(e) => setForm({ ...form, workOrderId: e.target.value })} />
        </Field>
        <div className="mt-3 grid grid-cols-2 gap-3">
          <Field label="Work order type">
            <select className="input" value={form.workOrderType} onChange={(e) => setForm({ ...form, workOrderType: e.target.value })}>
              {["INSPECTION", "CORRECTIVE_MAINTENANCE", "PREVENTIVE_MAINTENANCE", "EMERGENCY", "FOLLOW_UP"].map((t) => (
                <option key={t} value={t}>{humanize(t)}</option>
              ))}
            </select>
          </Field>
          <Field label="Job description (optional)">
            <input className="input" placeholder="Defaults to the quotation notes" value={form.jobDescription} onChange={(e) => setForm({ ...form, jobDescription: e.target.value })} />
          </Field>
          <Field label="Planned start">
            <input className="input" type="datetime-local" value={form.plannedStartDate} onChange={(e) => setForm({ ...form, plannedStartDate: e.target.value })} />
          </Field>
          <Field label="Planned completion">
            <input className="input" type="datetime-local" value={form.plannedCompletionDate} onChange={(e) => setForm({ ...form, plannedCompletionDate: e.target.value })} />
          </Field>
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={busy}>{busy ? "Converting…" : "Convert"}</button>
        </div>
      </form>
    </Modal>
  );
}
