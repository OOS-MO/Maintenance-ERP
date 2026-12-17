// PART 04 §16-3: Inspection Fees - layer 1 of the Gouna price model
// (ma'ayana). Amounts come from Settings > Pricing; collection is
// recorded by a human (company or technician holding company cash).
import { useState, type FormEvent } from "react";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ErrorBanner, Field, Modal, Pagination, Spinner } from "../../components/ui";
import { EmptyRow, PageHeader, fmtDateTime, useCatalog, useList } from "../../components/master";
import { CommercialChip, fmtAmount } from "../../components/commercial";
import { ReasonDialog } from "../../components/ops";
import { AccountingEventsPanel, type AccountingEventRef } from "../../components/accounting";

interface InspectionFeeRow {
  id: string;
  feeNumber: string;
  amount: string;
  currency: string;
  status: "PENDING" | "COLLECTED" | "DEDUCTED" | "WAIVED" | "CANCELLED";
  collectedBy: "COMPANY" | "TECHNICIAN" | null;
  collectedAt: string | null;
  collectionReference: string | null;
  notes: string | null;
  technician: { id: string; code: string; fullName: string } | null;
  customer: { id: string; code: string; firstName: string | null; lastName: string | null; companyName: string | null };
  property: { id: string; code: string; name: string };
  category: { id: string; nameEn: string };
  service: { id: string; nameEn: string } | null;
  serviceRequest: { id: string; requestNumber: string } | null;
  inspection: { id: string; inspectionNumber: string } | null;
  workOrder: { id: string; workOrderNumber: string; workOrderType: string } | null;
}

interface Customer {
  id: string;
  code: string;
  firstName: string | null;
  lastName: string | null;
  companyName: string | null;
  customerType: string;
}

interface Property {
  id: string;
  code: string;
  name: string;
  customerId: string;
}

interface Category {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string | null;
}

interface Service {
  id: string;
  code: string;
  nameEn: string;
  categoryId: string;
}

interface ServiceRequest {
  id: string;
  requestNumber: string;
  customerId: string;
  propertyId: string;
  status: string;
  categoryId: string;
  priority: string;
}

interface Technician {
  id: string;
  code: string;
  fullName: string;
  status: string;
}

interface InspectionFeeDetail extends InspectionFeeRow {
  accounting: AccountingEventRef[];
}

const customerLabel = (c: { firstName: string | null; lastName: string | null; companyName: string | null }) =>
  c.companyName ?? `${c.firstName ?? ""} ${c.lastName ?? ""}`.trim();

const FEE_STATUSES = ["PENDING", "COLLECTED", "DEDUCTED", "WAIVED", "CANCELLED"] as const;

const emptyNewForm = {
  customerId: "",
  propertyId: "",
  categoryId: "",
  serviceId: "",
  serviceRequestId: "",
  notes: "",
};

const emptyCollectForm = {
  collectedBy: "COMPANY" as "COMPANY" | "TECHNICIAN",
  technicianId: "",
  collectionReference: "",
  collectedAt: "",
};

export default function InspectionFeesPage() {
  const { hasPermission } = useAuth();
  const canRecord = hasPermission("inspection_fees.record_collection");
  const canWaive = hasPermission("inspection_fees.waive");
  const list = useList<InspectionFeeRow>("/api/inspection-fees", 20);

  const customers = useCatalog<Customer>("/api/customers?limit=100");
  const properties = useCatalog<Property>("/api/properties?limit=100");
  const categories = useCatalog<Category>("/api/services/categories?limit=100");
  const services = useCatalog<Service>("/api/services?limit=100");
  const requests = useCatalog<ServiceRequest>("/api/service-requests?limit=100");
  const technicians = useCatalog<Technician>("/api/technicians?limit=100");

  const [error, setError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [newForm, setNewForm] = useState(emptyNewForm);
  const [collectTarget, setCollectTarget] = useState<InspectionFeeRow | null>(null);
  const [collectForm, setCollectForm] = useState(emptyCollectForm);
  const [waiveTarget, setWaiveTarget] = useState<InspectionFeeRow | null>(null);
  const [cancelTarget, setCancelTarget] = useState<InspectionFeeRow | null>(null);
  // PART 05: fee detail panel (summary + accounting events)
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detail, setDetail] = useState<InspectionFeeDetail | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailBusy, setDetailBusy] = useState(false);

  const openDetail = async (id: string) => {
    setDetailId(id);
    setDetail(null);
    setDetailError(null);
    setDetailBusy(true);
    try {
      const fee = await api<InspectionFeeDetail>(`/api/inspection-fees/${id}`);
      setDetail(fee);
    } catch (err) {
      setDetailError((err as Error).message);
    } finally {
      setDetailBusy(false);
    }
  };

  const closeDetail = () => {
    setDetailId(null);
    setDetail(null);
    setDetailError(null);
  };

  const createFee = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setBusy(true);
    try {
      const payload: Record<string, unknown> = {
        customerId: newForm.customerId,
        propertyId: newForm.propertyId,
        categoryId: newForm.categoryId,
        notes: newForm.notes || undefined,
      };
      if (newForm.serviceId) payload.serviceId = newForm.serviceId;
      if (newForm.serviceRequestId) payload.serviceRequestId = newForm.serviceRequestId;
      await api("/api/inspection-fees", { method: "POST", body: JSON.stringify(payload) });
      setShowNew(false);
      setNewForm(emptyNewForm);
      list.reload();
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const recordCollection = async (e: FormEvent) => {
    e.preventDefault();
    if (!collectTarget) return;
    setFormError(null);
    setBusy(true);
    try {
      const payload: Record<string, unknown> = { collectedBy: collectForm.collectedBy };
      if (collectForm.collectedBy === "TECHNICIAN") payload.technicianId = collectForm.technicianId;
      if (collectForm.collectionReference) payload.collectionReference = collectForm.collectionReference;
      if (collectForm.collectedAt) payload.collectedAt = new Date(collectForm.collectedAt).toISOString();
      await api(`/api/inspection-fees/${collectTarget.id}/collect`, { method: "POST", body: JSON.stringify(payload) });
      setCollectTarget(null);
      setCollectForm(emptyCollectForm);
      list.reload();
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const waiveFee = async (reason: string) => {
    if (!waiveTarget) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/inspection-fees/${waiveTarget.id}/waive`, { method: "POST", body: JSON.stringify({ reason }) });
      setWaiveTarget(null);
      list.reload();
    } catch (err) {
      setError((err as Error).message);
      setWaiveTarget(null);
    } finally {
      setBusy(false);
    }
  };

  const cancelFee = async (reason: string) => {
    if (!cancelTarget) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/inspection-fees/${cancelTarget.id}/cancel`, { method: "POST", body: JSON.stringify({ reason }) });
      setCancelTarget(null);
      list.reload();
    } catch (err) {
      setError((err as Error).message);
      setCancelTarget(null);
    } finally {
      setBusy(false);
    }
  };

  const customerProperties = properties.filter((p) => !newForm.customerId || p.customerId === newForm.customerId);
  const customerRequests = requests.filter((r) => newForm.customerId && r.customerId === newForm.customerId);
  const categoryServices = services.filter((s) => !newForm.categoryId || s.categoryId === newForm.categoryId);

  return (
    <div>
      <PageHeader
        title="Inspection Fees / رسوم المعاينة"
        subtitle="Visit fees (ma'ayana) collected in cash - company revenue regardless of who collects it. Amounts come from Settings > Pricing."
      >
        {canRecord ? (
          <button className="btn-primary" onClick={() => setShowNew(true)}>+ New fee</button>
        ) : null}
      </PageHeader>

      <ErrorBanner error={error} />
      {list.error ? <ErrorBanner error={list.error} /> : null}

      <div className="mb-4 flex flex-wrap gap-2">
        <input
          className="input max-w-56"
          placeholder="Search fee number / customer…"
          value={list.q}
          onChange={(e) => list.setQ(e.target.value)}
        />
        <select
          className="input max-w-44"
          value={list.filters.status ?? ""}
          onChange={(e) => list.setFilters({ ...list.filters, status: e.target.value })}
        >
          <option value="">All statuses</option>
          {FEE_STATUSES.map((s) => (
            <option key={s} value={s}>{s.replace(/_/g, " ").toLowerCase()}</option>
          ))}
        </select>
      </div>

      {list.data ? (
        <div className="card overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200">
            <thead className="bg-slate-50">
              <tr>
                <th className="table-th">Fee</th>
                <th className="table-th">Customer</th>
                <th className="table-th">Property</th>
                <th className="table-th">Category</th>
                <th className="table-th">Amount</th>
                <th className="table-th">Status</th>
                <th className="table-th">Collected</th>
                <th className="table-th">Linked to</th>
                <th className="table-th">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {list.data.items.map((fee) => (
                <tr key={fee.id}>
                  <td className="table-td font-mono text-xs font-medium">
                    <button
                      className="text-blue-700 hover:underline"
                      onClick={() => openDetail(fee.id)}
                      title="View fee detail + accounting"
                    >
                      {fee.feeNumber}
                    </button>
                  </td>
                  <td className="table-td">{customerLabel(fee.customer)}</td>
                  <td className="table-td">{fee.property.name}</td>
                  <td className="table-td">{fee.category.nameEn}</td>
                  <td className="table-td font-medium">{fmtAmount(fee.amount, fee.currency)}</td>
                  <td className="table-td"><CommercialChip value={fee.status} /></td>
                  <td className="table-td text-xs text-slate-500">
                    {fee.collectedBy ? (
                      <>
                        {fee.collectedBy === "TECHNICIAN" && fee.technician ? `${fee.technician.fullName} (technician)` : "Company"}
                        {fee.collectedAt ? <div>{fmtDateTime(fee.collectedAt)}</div> : null}
                      </>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="table-td text-xs text-slate-500">
                    {fee.serviceRequest ? <div>Request {fee.serviceRequest.requestNumber}</div> : null}
                    {fee.inspection ? <div>Inspection {fee.inspection.inspectionNumber}</div> : null}
                    {fee.workOrder ? <div>WO {fee.workOrder.workOrderNumber}</div> : null}
                    {!fee.serviceRequest && !fee.inspection && !fee.workOrder ? "—" : null}
                  </td>
                  <td className="table-td">
                    <div className="flex flex-wrap gap-1.5">
                      {canRecord && fee.status === "PENDING" ? (
                        <button
                          className="btn-secondary !px-2.5 !py-1 text-xs"
                          disabled={busy}
                          onClick={() => {
                            setCollectTarget(fee);
                            setCollectForm(emptyCollectForm);
                            setFormError(null);
                          }}
                        >
                          Record collection
                        </button>
                      ) : null}
                      {canWaive && (fee.status === "PENDING" || fee.status === "COLLECTED") ? (
                        <button className="btn-secondary !px-2.5 !py-1 text-xs" disabled={busy} onClick={() => setWaiveTarget(fee)}>
                          Waive
                        </button>
                      ) : null}
                      {canWaive && fee.status !== "DEDUCTED" && fee.status !== "CANCELLED" ? (
                        <button className="btn-danger !px-2.5 !py-1 text-xs" disabled={busy} onClick={() => setCancelTarget(fee)}>
                          Cancel
                        </button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
              {list.data.items.length === 0 ? <EmptyRow colSpan={9} label="No inspection fees recorded yet" /> : null}
            </tbody>
          </table>
          <Pagination page={list.page} limit={list.data.limit} total={list.data.total} onPageChange={list.setPage} />
        </div>
      ) : !list.error ? <Spinner /> : null}

      {showNew ? (
        <Modal title="New inspection fee / رسم معاينة" onClose={() => setShowNew(false)}>
          <form onSubmit={createFee}>
            <ErrorBanner error={formError} />
            <Field label="Customer" hint="The amount is resolved from Settings > Pricing (per service → per category → global default).">
              <select
                className="input"
                required
                value={newForm.customerId}
                onChange={(e) => setNewForm({ ...newForm, customerId: e.target.value, propertyId: "", serviceRequestId: "" })}
              >
                <option value="">Select a customer…</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {customerLabel(c)} ({c.code})
                  </option>
                ))}
              </select>
            </Field>
            <div className="mt-3 grid grid-cols-2 gap-3">
              <Field label="Property">
                <select
                  className="input"
                  required
                  disabled={!newForm.customerId}
                  value={newForm.propertyId}
                  onChange={(e) => setNewForm({ ...newForm, propertyId: e.target.value })}
                >
                  <option value="">Select a property…</option>
                  {customerProperties.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.code})
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Category">
                <select className="input" required value={newForm.categoryId} onChange={(e) => setNewForm({ ...newForm, categoryId: e.target.value, serviceId: "" })}>
                  <option value="">Select a category…</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>{c.nameEn}</option>
                  ))}
                </select>
              </Field>
              <Field label="Service (optional)">
                <select className="input" value={newForm.serviceId} onChange={(e) => setNewForm({ ...newForm, serviceId: e.target.value })}>
                  <option value="">— none —</option>
                  {categoryServices.map((s) => (
                    <option key={s.id} value={s.id}>{s.nameEn}</option>
                  ))}
                </select>
              </Field>
              <Field label="Service request (optional)">
                <select className="input" value={newForm.serviceRequestId} onChange={(e) => setNewForm({ ...newForm, serviceRequestId: e.target.value })}>
                  <option value="">— none —</option>
                  {customerRequests.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.requestNumber} ({r.status.replace(/_/g, " ").toLowerCase()})
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <div className="mt-3">
              <Field label="Notes (optional)">
                <textarea className="input" rows={2} value={newForm.notes} onChange={(e) => setNewForm({ ...newForm, notes: e.target.value })} />
              </Field>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" className="btn-secondary" onClick={() => setShowNew(false)} disabled={busy}>Cancel</button>
              <button type="submit" className="btn-primary" disabled={busy}>{busy ? "Saving…" : "Create fee"}</button>
            </div>
          </form>
        </Modal>
      ) : null}

      {collectTarget ? (
        <Modal title={`Record collection - ${collectTarget.feeNumber}`} onClose={() => setCollectTarget(null)}>
          <form onSubmit={recordCollection}>
            <ErrorBanner error={formError} />
            <p className="mb-3 text-sm text-slate-600">
              Amount: <strong>{fmtAmount(collectTarget.amount, collectTarget.currency)}</strong> - company revenue regardless of who holds the cash.
            </p>
            <Field label="Collected by">
              <select className="input" required value={collectForm.collectedBy} onChange={(e) => setCollectForm({ ...collectForm, collectedBy: e.target.value as "COMPANY" | "TECHNICIAN" })}>
                <option value="COMPANY">Company</option>
                <option value="TECHNICIAN">Technician (holds company cash)</option>
              </select>
            </Field>
            {collectForm.collectedBy === "TECHNICIAN" ? (
              <div className="mt-3">
                <Field label="Technician (ACTIVE only)">
                  <select className="input" required value={collectForm.technicianId} onChange={(e) => setCollectForm({ ...collectForm, technicianId: e.target.value })}>
                    <option value="">Select a technician…</option>
                    {technicians.filter((t) => t.status === "ACTIVE").map((t) => (
                      <option key={t.id} value={t.id}>{t.fullName} ({t.code})</option>
                    ))}
                  </select>
                </Field>
              </div>
            ) : null}
            <div className="mt-3 grid grid-cols-2 gap-3">
              <Field label="Collection reference (optional)">
                <input className="input" placeholder="e.g. receipt #123" value={collectForm.collectionReference} onChange={(e) => setCollectForm({ ...collectForm, collectionReference: e.target.value })} />
              </Field>
              <Field label="Collected at (optional, default now)">
                <input className="input" type="datetime-local" value={collectForm.collectedAt} onChange={(e) => setCollectForm({ ...collectForm, collectedAt: e.target.value })} />
              </Field>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" className="btn-secondary" onClick={() => setCollectTarget(null)} disabled={busy}>Cancel</button>
              <button type="submit" className="btn-primary" disabled={busy}>{busy ? "Saving…" : "Record collection"}</button>
            </div>
          </form>
        </Modal>
      ) : null}

      {waiveTarget ? (
        <ReasonDialog
          title={`Waive fee ${waiveTarget.feeNumber}`}
          message="The fee becomes WAIVED. A reason is mandatory and is stored in the audit trail."
          confirmLabel="Waive fee"
          reasonLabel="Reason"
          onConfirm={waiveFee}
          onCancel={() => setWaiveTarget(null)}
          busy={busy}
        />
      ) : null}

      {cancelTarget ? (
        <ReasonDialog
          title={`Cancel fee ${cancelTarget.feeNumber}`}
          message="Only non-deducted fees can be cancelled. A reason is mandatory."
          confirmLabel="Cancel fee"
          reasonLabel="Reason"
          danger
          onConfirm={cancelFee}
          onCancel={() => setCancelTarget(null)}
          busy={busy}
        />
      ) : null}

      {detailId ? (
        <Modal title={`Inspection fee ${detail?.feeNumber ?? "…"}`} onClose={closeDetail} wide>
          <ErrorBanner error={detailError} />
          {detailBusy || !detail ? (
            <Spinner />
          ) : (
            <>
              <div className="grid gap-3 text-sm sm:grid-cols-2">
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Customer</div>
                  <div className="text-slate-700">{customerLabel(detail.customer)}</div>
                </div>
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Property</div>
                  <div className="text-slate-700">{detail.property.name}</div>
                </div>
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Category / Service</div>
                  <div className="text-slate-700">
                    {detail.category.nameEn}
                    {detail.service ? ` / ${detail.service.nameEn}` : ""}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Amount</div>
                  <div className="font-medium text-slate-700">{fmtAmount(detail.amount, detail.currency)}</div>
                </div>
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Status</div>
                  <div><CommercialChip value={detail.status} /></div>
                </div>
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Collected</div>
                  <div className="text-slate-700">
                    {detail.collectedBy
                      ? `${detail.collectedBy === "TECHNICIAN" && detail.technician ? `${detail.technician.fullName} (technician)` : "Company"}${detail.collectedAt ? ` — ${fmtDateTime(detail.collectedAt)}` : ""}`
                      : "—"}
                  </div>
                </div>
              </div>
              <div className="mt-5 border-t border-slate-200 pt-4">
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">Accounting</h3>
                <AccountingEventsPanel events={detail.accounting} />
              </div>
              <div className="mt-5 flex justify-end">
                <button className="btn-secondary" onClick={closeDetail}>Close</button>
              </div>
            </>
          )}
        </Modal>
      ) : null}
    </div>
  );
}
