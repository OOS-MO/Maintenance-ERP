// PART 03 §17-5/7: Work Orders list + standalone creation (Module C).
// Converted work orders are created from request detail pages.
import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ErrorBanner, Field, Modal, Pagination, Spinner, SuccessBanner } from "../../components/ui";
import { EmptyRow, PageHeader, fmtDate, humanize, useCatalog, useList } from "../../components/master";
import { OpsChip, PriorityChip } from "../../components/ops";

interface CustomerOpt {
  id: string;
  code: string;
  displayName: string;
}
interface CategoryOpt {
  id: string;
  code: string;
  nameEn: string;
}
interface ServiceOpt {
  id: string;
  code: string;
  nameEn: string;
  categoryId: string;
}
interface UserOpt {
  id: string;
  fullName: string;
}

interface WorkOrderRow {
  id: string;
  workOrderNumber: string;
  status: string;
  priority: string;
  workOrderType: string;
  jobDescription: string;
  plannedStartDate: string | null;
  plannedCompletionDate: string | null;
  customer: { id: string; code: string; firstName: string | null; lastName: string | null; companyName: string | null };
  property: { id: string; code: string; name: string };
  category: CategoryOpt;
  serviceRequest: { id: string; requestNumber: string } | null;
  primaryTechnician: { id: string; code: string; fullName: string } | null;
  coordinator: { id: string; fullName: string } | null;
}

const WO_TYPES = ["INSPECTION", "CORRECTIVE_MAINTENANCE", "PREVENTIVE_MAINTENANCE", "EMERGENCY", "FOLLOW_UP"];
const PRIORITIES = ["LOW", "NORMAL", "HIGH", "URGENT", "EMERGENCY"];
const STATUSES = [
  "DRAFT",
  "PENDING_APPROVAL",
  "APPROVED",
  "READY_FOR_ASSIGNMENT",
  "ASSIGNED",
  "SCHEDULED",
  "ACCEPTED_BY_TECHNICIAN",
  "IN_PROGRESS",
  "ON_HOLD",
  "PENDING_CUSTOMER",
  "PENDING_PARTS",
  "COMPLETED",
  "PENDING_VERIFICATION",
  "VERIFIED",
  "CLOSED",
  "CANCELLED",
];

export default function WorkOrdersPage() {
  const { hasPermission } = useAuth();
  const { data, error, setError, filters, setFilters, setPage, q, setQ, reload } = useList<WorkOrderRow>("/api/work-orders");
  const technicians = useCatalog<{ id: string; code: string; fullName: string }>("/api/technicians?limit=100");

  const [showNew, setShowNew] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const canCreate = hasPermission("work_orders.create");
  const setFilter = (key: string, value: string) => setFilters({ ...filters, [key]: value });

  const createStandalone = async (payload: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await api("/api/work-orders", { method: "POST", body: JSON.stringify(payload) });
      setShowNew(false);
      setNotice("Standalone work order created.");
      reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <PageHeader title="Work orders" subtitle="Official operational instructions for approved maintenance jobs.">
        {canCreate ? (
          <button
            className="btn-primary"
            onClick={() => {
              setError(null);
              setShowNew(true);
            }}
          >
            + New standalone WO
          </button>
        ) : null}
      </PageHeader>

      {notice ? <SuccessBanner>{notice}</SuccessBanner> : null}

      <div className="card overflow-hidden">
        <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 px-4 py-3">
          <input className="input max-w-[16rem]" placeholder="Search WO number, description…" value={q} onChange={(e) => setQ(e.target.value)} />
          <select className="input max-w-[14rem]" value={filters.status ?? ""} onChange={(e) => setFilter("status", e.target.value)}>
            <option value="">All statuses</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {humanize(s)}
              </option>
            ))}
          </select>
          <select className="input max-w-[10rem]" value={filters.priority ?? ""} onChange={(e) => setFilter("priority", e.target.value)}>
            <option value="">All priorities</option>
            {PRIORITIES.map((p) => (
              <option key={p} value={p}>
                {humanize(p)}
              </option>
            ))}
          </select>
          <select className="input max-w-[12rem]" value={filters.technicianId ?? ""} onChange={(e) => setFilter("technicianId", e.target.value)}>
            <option value="">All technicians</option>
            {technicians.map((t) => (
              <option key={t.id} value={t.id}>
                {t.fullName}
              </option>
            ))}
          </select>
          <label className="flex items-center gap-1.5 text-sm text-slate-500">
            <input type="checkbox" checked={filters.unassigned === "true"} onChange={(e) => setFilter("unassigned", e.target.checked ? "true" : "")} />
            Unassigned only
          </label>
          <label className="flex items-center gap-1.5 text-sm text-slate-500">
            <input type="checkbox" checked={filters.overdue === "true"} onChange={(e) => setFilter("overdue", e.target.checked ? "true" : "")} />
            Overdue only
          </label>
          <span className="text-xs text-slate-400">{data?.total ?? 0} work orders</span>
        </div>

        {!data ? (
          error ? <ErrorBanner error={error} /> : <Spinner />
        ) : (
          <>
            {error ? <div className="px-4 pt-3"><ErrorBanner error={error} /></div> : null}
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-slate-50">
                  <tr>
                    <th className="table-th">Number</th>
                    <th className="table-th">Customer / Property</th>
                    <th className="table-th">Type</th>
                    <th className="table-th">Description</th>
                    <th className="table-th">Priority</th>
                    <th className="table-th">Technician</th>
                    <th className="table-th">Planned</th>
                    <th className="table-th">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.items.map((wo) => (
                    <tr key={wo.id} className="hover:bg-slate-50">
                      <td className="table-td whitespace-nowrap font-medium text-slate-700">
                        <Link className="text-blue-700 hover:underline" to={`/operations/work-orders/${wo.id}`}>
                          {wo.workOrderNumber}
                        </Link>
                        {wo.serviceRequest ? (
                          <Link className="block text-xs text-slate-400 hover:underline" to={`/operations/requests/${wo.serviceRequest.id}`}>
                            from {wo.serviceRequest.requestNumber}
                          </Link>
                        ) : null}
                      </td>
                      <td className="table-td">
                        <div className="font-medium text-slate-700">
                          {wo.customer.companyName ?? `${wo.customer.firstName ?? ""} ${wo.customer.lastName ?? ""}`}
                        </div>
                        <div className="text-xs text-slate-400">{wo.property.name}</div>
                      </td>
                      <td className="table-td whitespace-nowrap text-slate-500">{humanize(wo.workOrderType)}</td>
                      <td className="table-td max-w-[18rem] truncate text-slate-500" title={wo.jobDescription}>
                        {wo.jobDescription}
                      </td>
                      <td className="table-td">
                        <PriorityChip value={wo.priority} />
                      </td>
                      <td className="table-td text-slate-500">{wo.primaryTechnician?.fullName ?? "—"}</td>
                      <td className="table-td whitespace-nowrap text-slate-500">
                        {fmtDate(wo.plannedStartDate)}
                        {wo.plannedCompletionDate ? ` – ${fmtDate(wo.plannedCompletionDate)}` : ""}
                      </td>
                      <td className="table-td">
                        <OpsChip value={wo.status} />
                      </td>
                    </tr>
                  ))}
                  {data.items.length === 0 ? <EmptyRow colSpan={8} label="No work orders found" /> : null}
                </tbody>
              </table>
            </div>
            <Pagination page={data.page} limit={data.limit} total={data.total} onPageChange={setPage} />
          </>
        )}
      </div>

      {showNew ? (
        <Modal title="New standalone work order" onClose={() => setShowNew(false)} wide>
          <StandaloneForm onSubmit={createStandalone} onClose={() => setShowNew(false)} busy={busy} error={error} />
        </Modal>
      ) : null}
    </div>
  );
}

function StandaloneForm({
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
    customerId: "",
    propertyId: "",
    unit: "",
    categoryId: "",
    serviceId: "",
    workOrderType: "CORRECTIVE_MAINTENANCE",
    jobDescription: "",
    jobScope: "",
    priority: "NORMAL",
    plannedStartDate: "",
    plannedCompletionDate: "",
    coordinatorId: "",
    safetyInstructions: "",
    customerAccessInstructions: "",
    internalNotes: "",
    standaloneReason: "",
  });
  const [customers, setCustomers] = useState<CustomerOpt[]>([]);
  const [properties, setProperties] = useState<{ id: string; name: string }[]>([]);
  const [categories, setCategories] = useState<CategoryOpt[]>([]);
  const [services, setServices] = useState<ServiceOpt[]>([]);
  const [users, setUserOpts] = useState<UserOpt[]>([]);

  useEffect(() => {
    api<{ items: CustomerOpt[] }>("/api/customers?limit=100&status=ACTIVE").then((r) => setCustomers(r.items)).catch(() => undefined);
    api<{ items: CategoryOpt[] }>("/api/services/categories?limit=100").then((r) => setCategories(r.items)).catch(() => undefined);
    api<{ items: ServiceOpt[] }>("/api/services?limit=200").then((r) => setServices(r.items)).catch(() => undefined);
    api<{ items: UserOpt[] }>("/api/users?limit=100").then((r) => setUserOpts(r.items)).catch(() => undefined);
  }, []);

  const loadCustomer = (customerId: string) => {
    setForm((f) => ({ ...f, customerId, propertyId: "" }));
    if (!customerId) {
      setProperties([]);
      return;
    }
    api<{ properties: { id: string; name: string }[] }>(`/api/customers/${customerId}`)
      .then((r) => setProperties(r.properties.map((p) => ({ id: p.id, name: p.name }))))
      .catch(() => setProperties([]));
  };

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const filteredServices = services.filter((s) => !form.categoryId || s.categoryId === form.categoryId);

  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onSubmit({
          customerId: form.customerId,
          propertyId: form.propertyId,
          unit: form.unit || undefined,
          categoryId: form.categoryId,
          serviceId: form.serviceId || undefined,
          workOrderType: form.workOrderType,
          jobDescription: form.jobDescription,
          jobScope: form.jobScope || undefined,
          priority: form.priority,
          plannedStartDate: form.plannedStartDate || undefined,
          plannedCompletionDate: form.plannedCompletionDate || undefined,
          coordinatorId: form.coordinatorId || undefined,
          safetyInstructions: form.safetyInstructions || undefined,
          customerAccessInstructions: form.customerAccessInstructions || undefined,
          internalNotes: form.internalNotes || undefined,
          standaloneReason: form.standaloneReason,
        });
      }}
      className="space-y-4"
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Customer">
          <select className="input" required value={form.customerId} onChange={(e) => loadCustomer(e.target.value)}>
            <option value="">— select customer —</option>
            {customers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.displayName} ({c.code})
              </option>
            ))}
          </select>
        </Field>
        <Field label="Property">
          <select className="input" required value={form.propertyId} onChange={set("propertyId")} disabled={!form.customerId}>
            <option value="">— select property —</option>
            {properties.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Work order type">
          <select className="input" required value={form.workOrderType} onChange={set("workOrderType")}>
            {WO_TYPES.map((t) => (
              <option key={t} value={t}>
                {humanize(t)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Priority">
          <select className="input" required value={form.priority} onChange={set("priority")}>
            {PRIORITIES.map((p) => (
              <option key={p} value={p}>
                {humanize(p)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Unit (optional)">
          <input className="input" value={form.unit} onChange={set("unit")} />
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Service category">
          <select className="input" required value={form.categoryId} onChange={(e) => setForm((f) => ({ ...f, categoryId: e.target.value, serviceId: "" }))}>
            <option value="">— select category —</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.nameEn}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Service type (optional)">
          <select className="input" value={form.serviceId} onChange={set("serviceId")} disabled={!form.categoryId}>
            <option value="">— any —</option>
            {filteredServices.map((s) => (
              <option key={s.id} value={s.id}>
                {s.nameEn}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <Field label="Job description">
        <textarea className="input" rows={2} required value={form.jobDescription} onChange={set("jobDescription")} />
      </Field>
      <Field label="Job scope">
        <textarea className="input" rows={2} value={form.jobScope} onChange={set("jobScope")} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Planned start">
          <input className="input" type="date" value={form.plannedStartDate} onChange={set("plannedStartDate")} />
        </Field>
        <Field label="Planned completion">
          <input className="input" type="date" value={form.plannedCompletionDate} onChange={set("plannedCompletionDate")} />
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Safety instructions">
          <textarea className="input" rows={2} value={form.safetyInstructions} onChange={set("safetyInstructions")} />
        </Field>
        <Field label="Customer access instructions">
          <textarea className="input" rows={2} value={form.customerAccessInstructions} onChange={set("customerAccessInstructions")} />
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Operations coordinator">
          <select className="input" value={form.coordinatorId} onChange={set("coordinatorId")}>
            <option value="">— unassigned —</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.fullName}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Internal notes">
          <textarea className="input" rows={2} value={form.internalNotes} onChange={set("internalNotes")} />
        </Field>
      </div>
      <Field label="Standalone justification (required)" hint="Standalone work orders need a documented business reason (PART 03 §6).">
        <textarea className="input" rows={2} required value={form.standaloneReason} onChange={set("standaloneReason")} />
      </Field>
      <ErrorBanner error={error} />
      <div className="flex justify-end gap-2 pt-2">
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? "Saving…" : "Create work order"}
        </button>
      </div>
    </form>
  );
}
