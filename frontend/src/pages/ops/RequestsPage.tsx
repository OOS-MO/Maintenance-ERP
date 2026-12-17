// PART 03 §17-1/3: Service Requests list + create/edit (Module A).
import { useCallback, useEffect, useState, type FormEvent } from "react";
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

interface RequestRow {
  id: string;
  requestNumber: string;
  status: string;
  priority: string;
  source: string;
  requestDate: string;
  preferredVisitDate: string | null;
  contactPerson: string | null;
  contactPhone: string | null;
  unit: string | null;
  serviceDescription: string | null;
  reportedProblem: string | null;
  internalNotes: string | null;
  coordinatorId: string | null;
  customer: { id: string; code: string; firstName: string | null; lastName: string | null; companyName: string | null };
  property: { id: string; code: string; name: string };
  category: CategoryOpt;
  service: ServiceOpt | null;
  coordinator: UserOpt | null;
}

const SOURCES = ["PHONE", "WHATSAPP", "FACEBOOK", "EMAIL", "WEBSITE", "WALK_IN", "OTHER"];
const PRIORITIES = ["LOW", "NORMAL", "HIGH", "URGENT", "EMERGENCY"];
const STATUSES = [
  "NEW",
  "UNDER_REVIEW",
  "AWAITING_CUSTOMER_INFORMATION",
  "INSPECTION_REQUIRED",
  "READY_FOR_OPERATIONAL_APPROVAL",
  "PENDING_COMMERCIAL_APPROVAL",
  "APPROVED_FOR_EXECUTION",
  "CONVERTED_TO_WORK_ORDER",
  "REJECTED",
  "CANCELLED",
];
const TERMINAL = ["CONVERTED_TO_WORK_ORDER", "REJECTED", "CANCELLED"];

interface FormState {
  customerId: string;
  propertyId: string;
  unit: string;
  contactPerson: string;
  contactPhone: string;
  preferredVisitDate: string;
  source: string;
  categoryId: string;
  serviceId: string;
  serviceDescription: string;
  priority: string;
  reportedProblem: string;
  internalNotes: string;
  coordinatorId: string;
}

const toForm = (r: RequestRow | null): FormState =>
  r
    ? {
        customerId: r.customer.id,
        propertyId: r.property.id,
        unit: r.unit ?? "",
        contactPerson: r.contactPerson ?? "",
        contactPhone: r.contactPhone ?? "",
        preferredVisitDate: r.preferredVisitDate?.slice(0, 10) ?? "",
        source: r.source,
        categoryId: r.category.id,
        serviceId: r.service?.id ?? "",
        serviceDescription: r.serviceDescription ?? "",
        priority: r.priority,
        reportedProblem: r.reportedProblem ?? "",
        internalNotes: r.internalNotes ?? "",
        coordinatorId: r.coordinatorId ?? "",
      }
    : {
        customerId: "",
        propertyId: "",
        unit: "",
        contactPerson: "",
        contactPhone: "",
        preferredVisitDate: "",
        source: "PHONE",
        categoryId: "",
        serviceId: "",
        serviceDescription: "",
        priority: "NORMAL",
        reportedProblem: "",
        internalNotes: "",
        coordinatorId: "",
      };

function RequestForm({
  categories,
  services,
  users,
  initial,
  onSubmit,
  onClose,
  busy,
  error,
}: {
  categories: CategoryOpt[];
  services: ServiceOpt[];
  users: UserOpt[];
  initial?: RequestRow | null;
  onSubmit: (payload: Record<string, unknown>) => void;
  onClose: () => void;
  busy: boolean;
  error: string | null;
}) {
  const [form, setForm] = useState<FormState>(() => toForm(initial ?? null));
  const [customers, setCustomers] = useState<CustomerOpt[]>([]);
  const [properties, setProperties] = useState<{ id: string; name: string }[]>([]);
  const set = (k: keyof FormState) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  // customer options
  useEffect(() => {
    api<{ items: CustomerOpt[] }>("/api/customers?limit=100&status=ACTIVE")
      .then((r) => setCustomers(r.items))
      .catch(() => undefined);
  }, []);

  // properties of the selected customer (loaded on change)
  const loadCustomer = useCallback((customerId: string, selectFirst = false) => {
    if (!customerId) {
      setProperties([]);
      return;
    }
    api<{ properties: { id: string; name: string }[] }>(`/api/customers/${customerId}`)
      .then((r) => {
        setProperties(r.properties);
        if (selectFirst && r.properties.length > 0) {
          setForm((f) => (f.propertyId ? f : { ...f, propertyId: r.properties[0].id }));
        }
      })
      .catch(() => setProperties([]));
  }, []);

  useEffect(() => {
    if (form.customerId) loadCustomer(form.customerId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const filteredServices = services.filter((s) => !form.categoryId || s.categoryId === form.categoryId);

  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onSubmit({
          customerId: form.customerId,
          propertyId: form.propertyId,
          unit: form.unit || undefined,
          contactPerson: form.contactPerson || undefined,
          contactPhone: form.contactPhone || undefined,
          preferredVisitDate: form.preferredVisitDate || undefined,
          source: form.source,
          categoryId: form.categoryId,
          serviceId: form.serviceId || undefined,
          serviceDescription: form.serviceDescription || undefined,
          priority: form.priority,
          reportedProblem: form.reportedProblem || undefined,
          internalNotes: form.internalNotes || undefined,
          coordinatorId: form.coordinatorId || undefined,
        });
      }}
      className="space-y-4"
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Customer">
          <select
            className="input"
            required
            value={form.customerId}
            onChange={(e) => {
              setForm((f) => ({ ...f, customerId: e.target.value, propertyId: "" }));
              loadCustomer(e.target.value, true);
            }}
          >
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
        <Field label="Unit (optional)">
          <input className="input" value={form.unit} onChange={set("unit")} placeholder="e.g. Apt 12" />
        </Field>
        <Field label="Contact person">
          <input className="input" value={form.contactPerson} onChange={set("contactPerson")} />
        </Field>
        <Field label="Contact phone">
          <input className="input" value={form.contactPhone} onChange={set("contactPhone")} />
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Preferred visit date">
          <input className="input" type="date" value={form.preferredVisitDate} onChange={set("preferredVisitDate")} />
        </Field>
        <Field label="Source">
          <select className="input" required value={form.source} onChange={set("source")}>
            {SOURCES.map((s) => (
              <option key={s} value={s}>
                {humanize(s)}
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
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Service category">
          <select
            className="input"
            required
            value={form.categoryId}
            onChange={(e) => setForm((f) => ({ ...f, categoryId: e.target.value, serviceId: "" }))}
          >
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
      <Field label="Service description">
        <input className="input" value={form.serviceDescription} onChange={set("serviceDescription")} placeholder="e.g. Split AC in the living room" />
      </Field>
      <Field label="Reported problem">
        <textarea className="input" rows={3} value={form.reportedProblem} onChange={set("reportedProblem")} placeholder="What the customer reported" />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Internal notes">
          <textarea className="input" rows={2} value={form.internalNotes} onChange={set("internalNotes")} />
        </Field>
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
      </div>
      <ErrorBanner error={error} />
      <div className="flex justify-end gap-2 pt-2">
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? "Saving…" : initial ? "Save changes" : "Create request"}
        </button>
      </div>
    </form>
  );
}

export default function RequestsPage() {
  const { hasPermission } = useAuth();
  const { data, error, setError, filters, setFilters, setPage, q, setQ, reload } = useList<RequestRow>("/api/service-requests");
  const categories = useCatalog<CategoryOpt>("/api/services/categories?limit=100");
  const services = useCatalog<ServiceOpt>("/api/services?limit=100");
  const users = useCatalog<UserOpt>("/api/users?limit=100");

  const [showNew, setShowNew] = useState(false);
  const [editTarget, setEditTarget] = useState<RequestRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const canCreate = hasPermission("service_requests.create");
  const canUpdate = hasPermission("service_requests.update");
  const setFilter = (key: string, value: string) => setFilters({ ...filters, [key]: value });

  const submit = async (payload: Record<string, unknown>, target: RequestRow | null) => {
    setBusy(true);
    setError(null);
    try {
      if (target) {
        await api(`/api/service-requests/${target.id}`, { method: "PATCH", body: JSON.stringify(payload) });
        setEditTarget(null);
        setNotice("Request updated.");
      } else {
        await api("/api/service-requests", { method: "POST", body: JSON.stringify(payload) });
        setShowNew(false);
        setNotice("Service request created.");
      }
      reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <PageHeader title="Service requests" subtitle="Inbound maintenance requests and their review workflow.">
        {canCreate ? (
          <button
            className="btn-primary"
            onClick={() => {
              setError(null);
              setShowNew(true);
            }}
          >
            + New request
          </button>
        ) : null}
      </PageHeader>

      {notice ? <SuccessBanner>{notice}</SuccessBanner> : null}

      <div className="card overflow-hidden">
        <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 px-4 py-3">
          <input className="input max-w-[16rem]" placeholder="Search number, customer, problem…" value={q} onChange={(e) => setQ(e.target.value)} />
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
          <select className="input max-w-[10rem]" value={filters.source ?? ""} onChange={(e) => setFilter("source", e.target.value)}>
            <option value="">All sources</option>
            {SOURCES.map((s) => (
              <option key={s} value={s}>
                {humanize(s)}
              </option>
            ))}
          </select>
          <span className="text-xs text-slate-400">{data?.total ?? 0} requests</span>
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
                    <th className="table-th">Category</th>
                    <th className="table-th">Priority</th>
                    <th className="table-th">Source</th>
                    <th className="table-th">Requested</th>
                    <th className="table-th">Preferred visit</th>
                    <th className="table-th">Coordinator</th>
                    <th className="table-th">Status</th>
                    <th className="table-th text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.items.map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50">
                      <td className="table-td whitespace-nowrap font-medium text-slate-700">
                        <Link className="text-blue-700 hover:underline" to={`/operations/requests/${r.id}`}>
                          {r.requestNumber}
                        </Link>
                      </td>
                      <td className="table-td">
                        <div className="font-medium text-slate-700">
                          {r.customer.companyName ?? `${r.customer.firstName ?? ""} ${r.customer.lastName ?? ""}`}
                        </div>
                        <div className="text-xs text-slate-400">
                          {r.property.name}
                          {r.unit ? ` · ${r.unit}` : ""}
                        </div>
                      </td>
                      <td className="table-td text-slate-500">{r.category.nameEn}</td>
                      <td className="table-td">
                        <PriorityChip value={r.priority} />
                      </td>
                      <td className="table-td text-slate-500">{humanize(r.source)}</td>
                      <td className="table-td whitespace-nowrap text-slate-500">{fmtDate(r.requestDate)}</td>
                      <td className="table-td whitespace-nowrap text-slate-500">{fmtDate(r.preferredVisitDate)}</td>
                      <td className="table-td text-slate-500">{r.coordinator?.fullName ?? "—"}</td>
                      <td className="table-td">
                        <OpsChip value={r.status} />
                      </td>
                      <td className="table-td text-right">
                        {canUpdate && !TERMINAL.includes(r.status) ? (
                          <button
                            className="btn-secondary !px-2.5 !py-1 text-xs"
                            onClick={() => {
                              setError(null);
                              setEditTarget(r);
                            }}
                          >
                            Edit
                          </button>
                        ) : (
                          <span className="text-xs text-slate-300">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                  {data.items.length === 0 ? <EmptyRow colSpan={10} label="No service requests found" /> : null}
                </tbody>
              </table>
            </div>
            <Pagination page={data.page} limit={data.limit} total={data.total} onPageChange={setPage} />
          </>
        )}
      </div>

      {showNew ? (
        <Modal title="New service request" onClose={() => setShowNew(false)} wide>
          <RequestForm
            categories={categories}
            services={services}
            users={users}
            onSubmit={(payload) => submit(payload, null)}
            onClose={() => setShowNew(false)}
            busy={busy}
            error={error}
          />
        </Modal>
      ) : null}

      {editTarget ? (
        <Modal title={`Edit request ${editTarget.requestNumber}`} onClose={() => setEditTarget(null)} wide>
          <RequestForm
            categories={categories}
            services={services}
            users={users}
            initial={editTarget}
            onSubmit={(payload) => submit(payload, editTarget)}
            onClose={() => setEditTarget(null)}
            busy={busy}
            error={error}
          />
        </Modal>
      ) : null}
    </div>
  );
}
