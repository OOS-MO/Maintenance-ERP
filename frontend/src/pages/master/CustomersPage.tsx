// ============================================================
// /customers - Customer master-data list page (PART 02 §3)
//
// - Search, type/status filters, pagination, sorting
// - Duplicate phone/email WARNING before create (advisory only)
// - Create / edit / archive / restore via modal forms
// ============================================================
import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ConfirmDialog, ErrorBanner, Field, Modal, Pagination, Spinner, SuccessBanner } from "../../components/ui";
import { Chip, EmptyRow, PageHeader, useList } from "../../components/master";

export type CustomerType = "INDIVIDUAL" | "COMPANY";
export type CustomerStatus = "ACTIVE" | "ARCHIVED";

export interface CustomerRow {
  id: string;
  code: string;
  customerType: CustomerType;
  firstName: string | null;
  lastName: string | null;
  companyName: string | null;
  nameAr: string | null;
  nameEn: string | null;
  primaryPhone: string;
  whatsapp: string | null;
  email: string | null;
  status: CustomerStatus;
  source: string | null;
  notes: string | null;
  displayName: string;
  propertyCount: number;
  createdAt: string;
}

interface DuplicateRow {
  id: string;
  code: string;
  displayName: string;
  customerType: CustomerType;
  primaryPhone: string;
  email: string | null;
  status: CustomerStatus;
}

/** Shape accepted by the create/edit form for prefilling. */
export interface CustomerFormInitial {
  customerType: CustomerType;
  firstName: string | null;
  lastName: string | null;
  companyName: string | null;
  nameAr: string | null;
  nameEn: string | null;
  primaryPhone: string;
  secondaryPhone: string | null;
  whatsapp: string | null;
  email: string | null;
  address: string | null;
  source: string | null;
  notes: string | null;
}

export interface CustomerPayload {
  customerType: CustomerType;
  firstName: string;
  lastName: string;
  companyName: string;
  nameAr: string;
  nameEn: string;
  primaryPhone: string;
  secondaryPhone: string;
  whatsapp: string;
  email: string;
  address: string;
  source: string;
  notes: string;
}

export function CustomerForm({
  initial,
  checkDuplicates,
  onSubmit,
  onClose,
  busy,
  error,
}: {
  initial?: CustomerFormInitial | null;
  checkDuplicates: boolean;
  onSubmit: (data: CustomerPayload) => Promise<void>;
  onClose: () => void;
  busy: boolean;
  error: string | null;
}) {
  const [customerType, setCustomerType] = useState<CustomerType>(initial?.customerType ?? "INDIVIDUAL");
  const [firstName, setFirstName] = useState(initial?.firstName ?? "");
  const [lastName, setLastName] = useState(initial?.lastName ?? "");
  const [companyName, setCompanyName] = useState(initial?.companyName ?? "");
  const [nameAr, setNameAr] = useState(initial?.nameAr ?? "");
  const [nameEn, setNameEn] = useState(initial?.nameEn ?? "");
  const [primaryPhone, setPrimaryPhone] = useState(initial?.primaryPhone ?? "");
  const [secondaryPhone, setSecondaryPhone] = useState(initial?.secondaryPhone ?? "");
  const [whatsapp, setWhatsapp] = useState(initial?.whatsapp ?? "");
  const [email, setEmail] = useState(initial?.email ?? "");
  const [address, setAddress] = useState(initial?.address ?? "");
  const [source, setSource] = useState(initial?.source ?? "");
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [duplicates, setDuplicates] = useState<DuplicateRow[] | null>(null);
  const [checking, setChecking] = useState(false);

  const collect = (): CustomerPayload => ({
    customerType,
    firstName: firstName.trim(),
    lastName: lastName.trim(),
    companyName: companyName.trim(),
    nameAr: nameAr.trim(),
    nameEn: nameEn.trim(),
    primaryPhone: primaryPhone.trim(),
    secondaryPhone: secondaryPhone.trim(),
    whatsapp: whatsapp.trim(),
    email: email.trim(),
    address: address.trim(),
    source: source.trim(),
    notes: notes.trim(),
  });

  const submit = async (skipDuplicateCheck: boolean) => {
    const payload = collect();
    if (checkDuplicates && !skipDuplicateCheck) {
      setChecking(true);
      try {
        const params = new URLSearchParams();
        if (payload.primaryPhone) params.set("phone", payload.primaryPhone);
        if (payload.email) params.set("email", payload.email);
        const r = await api<{ duplicates: DuplicateRow[] }>(`/api/customers/duplicates?${params.toString()}`);
        setChecking(false);
        if (r.duplicates.length > 0) {
          setDuplicates(r.duplicates);
          return;
        }
      } catch {
        setChecking(false);
        // The duplicate check is advisory only - on failure we fail open.
      }
    }
    setDuplicates(null);
    await onSubmit(payload);
  };

  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void submit(false);
      }}
      className="space-y-4"
    >
      <Field label="Customer type">
        <select className="input" value={customerType} onChange={(e) => setCustomerType(e.target.value as CustomerType)}>
          <option value="INDIVIDUAL">Individual</option>
          <option value="COMPANY">Company</option>
        </select>
      </Field>

      {customerType === "INDIVIDUAL" ? (
        <div className="grid grid-cols-2 gap-4">
          <Field label="First name">
            <input className="input" required value={firstName} onChange={(e) => setFirstName(e.target.value)} />
          </Field>
          <Field label="Last name">
            <input className="input" required value={lastName} onChange={(e) => setLastName(e.target.value)} />
          </Field>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-4">
          <Field label="Company name">
            <input className="input" required value={companyName} onChange={(e) => setCompanyName(e.target.value)} />
          </Field>
          <Field label="English name" hint="Registered English company name.">
            <input className="input" required value={nameEn} onChange={(e) => setNameEn(e.target.value)} />
          </Field>
        </div>
      )}

      <div className="grid grid-cols-2 gap-4">
        <Field label="Primary phone">
          <input className="input" required value={primaryPhone} onChange={(e) => setPrimaryPhone(e.target.value)} />
        </Field>
        <Field label="Secondary phone">
          <input className="input" value={secondaryPhone} onChange={(e) => setSecondaryPhone(e.target.value)} />
        </Field>
        <Field label="WhatsApp">
          <input className="input" value={whatsapp} onChange={(e) => setWhatsapp(e.target.value)} />
        </Field>
        <Field label="Email">
          <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
      </div>

      <Field label="Arabic name">
        <input className="input" dir="rtl" value={nameAr} onChange={(e) => setNameAr(e.target.value)} />
      </Field>
      <Field label="Address">
        <textarea className="input" rows={2} value={address} onChange={(e) => setAddress(e.target.value)} />
      </Field>
      <div className="grid grid-cols-2 gap-4">
        <Field label="Source" hint="How this customer found us.">
          <input className="input" value={source} onChange={(e) => setSource(e.target.value)} />
        </Field>
      </div>
      <Field label="Notes">
        <textarea className="input" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>

      {duplicates ? (
        <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          <p className="font-semibold">Possible duplicate customers</p>
          <ul className="mt-1 list-disc pl-5">
            {duplicates.map((d) => (
              <li key={d.id}>
                <span className="font-mono text-xs">{d.code}</span> — {d.displayName} ({d.primaryPhone}
                {d.email ? `, ${d.email}` : ""})
              </li>
            ))}
          </ul>
          <p className="mt-1 text-xs">Phones are not unique - this is only a warning.</p>
          <div className="mt-2 flex gap-2">
            <button type="button" className="btn-secondary !px-2.5 !py-1 text-xs" onClick={() => setDuplicates(null)} disabled={busy}>
              Cancel
            </button>
            <button type="button" className="btn-primary !px-2.5 !py-1 text-xs" onClick={() => void submit(true)} disabled={busy}>
              Create anyway
            </button>
          </div>
        </div>
      ) : null}

      <ErrorBanner error={error} />
      <div className="flex justify-end gap-2 pt-2">
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy || checking}>
          Cancel
        </button>
        <button type="submit" className="btn-primary" disabled={busy || checking}>
          {checking ? "Checking…" : busy ? "Saving…" : initial ? "Save changes" : "Create customer"}
        </button>
      </div>
    </form>
  );
}

export default function CustomersPage() {
  const { hasPermission } = useAuth();
  const navigate = useNavigate();
  const { data, error, setError, page, setPage, q, setQ, filters, setFilters, reload } = useList<CustomerRow>("/api/customers");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [edit, setEdit] = useState<{ id: string; title: string; initial: CustomerFormInitial } | null>(null);
  const [archiveTarget, setArchiveTarget] = useState<CustomerRow | null>(null);

  const canCreate = hasPermission("customers.create");
  const canUpdate = hasPermission("customers.update");
  const canArchive = hasPermission("customers.archive");

  const setFilter = (key: string, value: string) => setFilters({ ...filters, [key]: value });
  const sortBy = filters.sortBy ?? "createdAt";
  const sortDir = filters.sortDir ?? "asc";

  /** Fetch the full record so the edit form prefills every field. */
  const startEdit = async (row: CustomerRow) => {
    setError(null);
    setFormError(null);
    setBusy(true);
    try {
      const d = await api<CustomerFormInitial>(`/api/customers/${row.id}`);
      setEdit({ id: row.id, title: row.displayName || row.code, initial: d });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const save = async (payload: CustomerPayload, id?: string) => {
    setBusy(true);
    setFormError(null);
    try {
      await api(id ? `/api/customers/${id}` : "/api/customers", {
        method: id ? "PATCH" : "POST",
        body: JSON.stringify(payload),
      });
      setShowNew(false);
      setEdit(null);
      setNotice(id ? "Customer updated." : "Customer created.");
      reload();
    } catch (e) {
      setFormError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const doArchive = async () => {
    if (!archiveTarget) return;
    setBusy(true);
    try {
      await api(`/api/customers/${archiveTarget.id}/${archiveTarget.status === "ACTIVE" ? "archive" : "restore"}`, {
        method: "POST",
      });
      setNotice(archiveTarget.status === "ACTIVE" ? `Customer ${archiveTarget.code} archived.` : `Customer ${archiveTarget.code} restored.`);
      setArchiveTarget(null);
      reload();
    } catch (e) {
      setError((e as Error).message);
      setArchiveTarget(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <PageHeader title="Customers" subtitle="Customer master data: individuals and companies with their contact details.">
        {canCreate ? (
          <button
            className="btn-primary"
            onClick={() => {
              setError(null);
              setFormError(null);
              setShowNew(true);
            }}
          >
            + New customer
          </button>
        ) : null}
      </PageHeader>

      {notice ? <SuccessBanner>{notice}</SuccessBanner> : null}
      <ErrorBanner error={error} />

      <div className="card overflow-hidden">
        <div className="flex flex-wrap items-end gap-3 border-b border-slate-200 bg-slate-50 px-4 py-3">
          <input
            className="input max-w-xs"
            placeholder="Search name, code, phone, email…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <div>
            <label className="label">Type</label>
            <select className="input max-w-36 !py-1.5" value={filters.customerType ?? ""} onChange={(e) => setFilter("customerType", e.target.value)}>
              <option value="">All</option>
              <option value="INDIVIDUAL">Individual</option>
              <option value="COMPANY">Company</option>
            </select>
          </div>
          <div>
            <label className="label">Status</label>
            <select className="input max-w-36 !py-1.5" value={filters.status ?? ""} onChange={(e) => setFilter("status", e.target.value)}>
              <option value="">All</option>
              <option value="ACTIVE">Active</option>
              <option value="ARCHIVED">Archived</option>
            </select>
          </div>
          <div>
            <label className="label">Sort by</label>
            <select className="input max-w-36 !py-1.5" value={sortBy} onChange={(e) => setFilter("sortBy", e.target.value)}>
              <option value="createdAt">Created</option>
              <option value="code">Code</option>
            </select>
          </div>
          <div>
            <label className="label">Direction</label>
            <select className="input max-w-32 !py-1.5" value={sortDir} onChange={(e) => setFilter("sortDir", e.target.value)}>
              <option value="asc">Ascending</option>
              <option value="desc">Descending</option>
            </select>
          </div>
          <span className="ml-auto text-xs text-slate-400">{data?.total ?? 0} customers</span>
        </div>

        {!data ? (
          <Spinner />
        ) : (
          <table className="w-full">
            <thead className="bg-slate-50">
              <tr>
                <th className="table-th">Code</th>
                <th className="table-th">Name</th>
                <th className="table-th">Type</th>
                <th className="table-th">Primary phone</th>
                <th className="table-th">Email</th>
                <th className="table-th">Properties</th>
                <th className="table-th">Status</th>
                <th className="table-th text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.items.map((c) => (
                <tr key={c.id} className="cursor-pointer hover:bg-slate-50" onClick={() => navigate(`/customers/${c.id}`)}>
                  <td className="table-td">
                    <Link
                      to={`/customers/${c.id}`}
                      className="font-mono text-xs font-medium text-blue-700 hover:underline"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {c.code}
                    </Link>
                  </td>
                  <td className="table-td">
                    <div className="font-medium text-slate-700">{c.displayName || "—"}</div>
                    {c.nameAr ? <div className="text-xs text-slate-400" dir="rtl">{c.nameAr}</div> : null}
                  </td>
                  <td className="table-td">
                    <Chip value={c.customerType} />
                  </td>
                  <td className="table-td whitespace-nowrap text-slate-500">{c.primaryPhone}</td>
                  <td className="table-td text-slate-500">{c.email ?? "—"}</td>
                  <td className="table-td text-slate-500">{c.propertyCount}</td>
                  <td className="table-td">
                    <Chip value={c.status} />
                  </td>
                  <td className="table-td text-right" onClick={(e) => e.stopPropagation()}>
                    <div className="flex justify-end gap-1">
                      {canUpdate ? (
                        <button className="btn-secondary !px-2.5 !py-1 text-xs" onClick={() => void startEdit(c)} disabled={busy}>
                          Edit
                        </button>
                      ) : null}
                      {canArchive ? (
                        <button
                          className={c.status === "ACTIVE" ? "btn-danger !px-2.5 !py-1 text-xs" : "btn-secondary !px-2.5 !py-1 text-xs"}
                          onClick={() => setArchiveTarget(c)}
                        >
                          {c.status === "ACTIVE" ? "Archive" : "Restore"}
                        </button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
              {data.items.length === 0 ? <EmptyRow colSpan={8} label="No customers found" /> : null}
            </tbody>
          </table>
        )}
        {data ? <Pagination page={data.page} limit={data.limit} total={data.total} onPageChange={setPage} /> : null}
      </div>

      {showNew ? (
        <Modal title="New customer" onClose={() => setShowNew(false)} wide>
          <CustomerForm
            checkDuplicates
            onSubmit={(payload) => save(payload)}
            onClose={() => setShowNew(false)}
            busy={busy}
            error={formError}
          />
        </Modal>
      ) : null}
      {edit ? (
        <Modal title={`Edit ${edit.title}`} onClose={() => setEdit(null)} wide>
          <CustomerForm
            initial={edit.initial}
            checkDuplicates={false}
            onSubmit={(payload) => save(payload, edit.id)}
            onClose={() => setEdit(null)}
            busy={busy}
            error={formError}
          />
        </Modal>
      ) : null}
      {archiveTarget ? (
        <ConfirmDialog
          title={archiveTarget.status === "ACTIVE" ? `Archive ${archiveTarget.displayName || archiveTarget.code}?` : `Restore ${archiveTarget.displayName || archiveTarget.code}?`}
          message={
            archiveTarget.status === "ACTIVE"
              ? "The customer will be hidden from operational lists but can be restored at any time. Linked properties are kept."
              : "The customer becomes active again and can be used in day-to-day operations."
          }
          confirmLabel={archiveTarget.status === "ACTIVE" ? "Archive" : "Restore"}
          danger={archiveTarget.status === "ACTIVE"}
          onConfirm={doArchive}
          onCancel={() => setArchiveTarget(null)}
          busy={busy}
        />
      ) : null}
    </div>
  );
}
