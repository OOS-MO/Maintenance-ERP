// ============================================================
// /properties - Property master-data list page (PART 02 §4)
//
// - Search, customer/compound/zone/type/status filters
// - Create / edit (incl. owner change) / archive / restore
// ============================================================
import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ConfirmDialog, ErrorBanner, Field, Modal, Pagination, Spinner, SuccessBanner } from "../../components/ui";
import { Chip, EmptyRow, PageHeader, humanize, useCatalog, useList } from "../../components/master";
import type { CustomerStatus } from "./CustomersPage";

export type PropertyType = "VILLA" | "APARTMENT" | "COMMERCIAL_UNIT" | "OFFICE" | "OTHER";
export const PROPERTY_TYPES: PropertyType[] = ["VILLA", "APARTMENT", "COMMERCIAL_UNIT", "OFFICE", "OTHER"];

export interface CustomerOption {
  id: string;
  code: string;
  displayName: string;
}

export interface PropertyRow {
  id: string;
  code: string;
  name: string;
  propertyType: PropertyType;
  customerId: string;
  compound: string | null;
  zone: string | null;
  building: string | null;
  unitNumber: string | null;
  status: CustomerStatus;
  customer: { id: string; code: string; displayName: string; customerType: string };
  createdAt: string;
}

/** Shape accepted by the property form for prefilling. */
export interface PropertyFormInitial {
  customerId: string;
  name: string;
  propertyType: PropertyType;
  compound: string | null;
  zone: string | null;
  building: string | null;
  unitNumber: string | null;
  address: string | null;
  accessInstructions: string | null;
  notes: string | null;
}

export interface PropertyPayload {
  customerId: string;
  name: string;
  propertyType: PropertyType;
  compound: string;
  zone: string;
  building: string;
  unitNumber: string;
  address: string;
  accessInstructions: string;
  notes: string;
}

export function PropertyForm({
  customers,
  initial,
  fixedCustomerId,
  onSubmit,
  onClose,
  busy,
  error,
}: {
  customers: CustomerOption[];
  initial?: PropertyFormInitial | null;
  /** Set when the owner is implied by context (add-property from customer page). */
  fixedCustomerId?: string;
  onSubmit: (data: PropertyPayload) => Promise<void>;
  onClose: () => void;
  busy: boolean;
  error: string | null;
}) {
  const [customerId, setCustomerId] = useState(fixedCustomerId ?? initial?.customerId ?? "");
  const [name, setName] = useState(initial?.name ?? "");
  const [propertyType, setPropertyType] = useState<PropertyType>(initial?.propertyType ?? "VILLA");
  const [compound, setCompound] = useState(initial?.compound ?? "");
  const [zone, setZone] = useState(initial?.zone ?? "");
  const [building, setBuilding] = useState(initial?.building ?? "");
  const [unitNumber, setUnitNumber] = useState(initial?.unitNumber ?? "");
  const [address, setAddress] = useState(initial?.address ?? "");
  const [accessInstructions, setAccessInstructions] = useState(initial?.accessInstructions ?? "");
  const [notes, setNotes] = useState(initial?.notes ?? "");

  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void onSubmit({
          customerId: (fixedCustomerId ?? customerId).trim(),
          name: name.trim(),
          propertyType,
          compound: compound.trim(),
          zone: zone.trim(),
          building: building.trim(),
          unitNumber: unitNumber.trim(),
          address: address.trim(),
          accessInstructions: accessInstructions.trim(),
          notes: notes.trim(),
        });
      }}
      className="space-y-4"
    >
      {!fixedCustomerId ? (
        <Field label="Owner customer" hint="Customer who owns this property.">
          <select className="input" required value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
            <option value="">Select a customer…</option>
            {customers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.displayName} ({c.code})
              </option>
            ))}
          </select>
        </Field>
      ) : null}
      <div className="grid grid-cols-2 gap-4">
        <Field label="Property name">
          <input className="input" required value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Type">
          <select className="input" value={propertyType} onChange={(e) => setPropertyType(e.target.value as PropertyType)}>
            {PROPERTY_TYPES.map((t) => (
              <option key={t} value={t}>
                {humanize(t)}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="grid grid-cols-2 gap-4">
        <Field label="Compound">
          <input className="input" value={compound} onChange={(e) => setCompound(e.target.value)} />
        </Field>
        <Field label="Zone">
          <input className="input" value={zone} onChange={(e) => setZone(e.target.value)} />
        </Field>
        <Field label="Building">
          <input className="input" value={building} onChange={(e) => setBuilding(e.target.value)} />
        </Field>
        <Field label="Unit number">
          <input className="input" value={unitNumber} onChange={(e) => setUnitNumber(e.target.value)} />
        </Field>
      </div>
      <Field label="Address">
        <textarea className="input" rows={2} value={address} onChange={(e) => setAddress(e.target.value)} />
      </Field>
      <Field label="Access instructions">
        <textarea className="input" rows={2} value={accessInstructions} onChange={(e) => setAccessInstructions(e.target.value)} />
      </Field>
      <Field label="Notes">
        <textarea className="input" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
      <ErrorBanner error={error} />
      <div className="flex justify-end gap-2 pt-2">
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? "Saving…" : initial ? "Save changes" : "Create property"}
        </button>
      </div>
    </form>
  );
}

export default function PropertiesPage() {
  const { hasPermission } = useAuth();
  const navigate = useNavigate();
  const { data, error, setError, page, setPage, q, setQ, filters, setFilters, reload } = useList<PropertyRow>("/api/properties");
  const customers = useCatalog<CustomerOption>("/api/customers?limit=100");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [edit, setEdit] = useState<{ id: string; title: string; initial: PropertyFormInitial } | null>(null);
  const [archiveTarget, setArchiveTarget] = useState<PropertyRow | null>(null);

  const canCreate = hasPermission("properties.create");
  const canUpdate = hasPermission("properties.update");
  const canArchive = hasPermission("properties.archive");

  const setFilter = (key: string, value: string) => setFilters({ ...filters, [key]: value });

  /** Fetch the full record so the edit form prefills every field. */
  const startEdit = async (row: PropertyRow) => {
    setError(null);
    setFormError(null);
    setBusy(true);
    try {
      const d = await api<PropertyFormInitial>(`/api/properties/${row.id}`);
      setEdit({ id: row.id, title: `${row.name} (${row.code})`, initial: d });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const save = async (payload: PropertyPayload, id?: string) => {
    setBusy(true);
    setFormError(null);
    try {
      await api(id ? `/api/properties/${id}` : "/api/properties", {
        method: id ? "PATCH" : "POST",
        body: JSON.stringify(payload),
      });
      setShowNew(false);
      setEdit(null);
      setNotice(id ? "Property updated." : "Property created.");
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
      await api(`/api/properties/${archiveTarget.id}/${archiveTarget.status === "ACTIVE" ? "archive" : "restore"}`, {
        method: "POST",
      });
      setNotice(archiveTarget.status === "ACTIVE" ? `Property ${archiveTarget.code} archived.` : `Property ${archiveTarget.code} restored.`);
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
      <PageHeader title="Properties" subtitle="Property master data: villas, apartments and units owned by customers.">
        {canCreate ? (
          <button
            className="btn-primary"
            onClick={() => {
              setError(null);
              setFormError(null);
              setShowNew(true);
            }}
          >
            + New property
          </button>
        ) : null}
      </PageHeader>

      {notice ? <SuccessBanner>{notice}</SuccessBanner> : null}
      <ErrorBanner error={error} />

      <div className="card overflow-hidden">
        <div className="flex flex-wrap items-end gap-3 border-b border-slate-200 bg-slate-50 px-4 py-3">
          <input
            className="input max-w-xs"
            placeholder="Search code, name, unit, building…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <div>
            <label className="label">Customer</label>
            <select
              className="input max-w-52 !py-1.5"
              value={filters.customerId ?? ""}
              onChange={(e) => setFilter("customerId", e.target.value)}
            >
              <option value="">All customers</option>
              {customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.displayName} ({c.code})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">Compound</label>
            <input
              className="input max-w-36 !py-1.5"
              value={filters.compound ?? ""}
              onChange={(e) => setFilter("compound", e.target.value)}
            />
          </div>
          <div>
            <label className="label">Zone</label>
            <input
              className="input max-w-36 !py-1.5"
              value={filters.zone ?? ""}
              onChange={(e) => setFilter("zone", e.target.value)}
            />
          </div>
          <div>
            <label className="label">Type</label>
            <select
              className="input max-w-40 !py-1.5"
              value={filters.propertyType ?? ""}
              onChange={(e) => setFilter("propertyType", e.target.value)}
            >
              <option value="">All</option>
              {PROPERTY_TYPES.map((t) => (
                <option key={t} value={t}>
                  {humanize(t)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">Status</label>
            <select className="input max-w-32 !py-1.5" value={filters.status ?? ""} onChange={(e) => setFilter("status", e.target.value)}>
              <option value="">All</option>
              <option value="ACTIVE">Active</option>
              <option value="ARCHIVED">Archived</option>
            </select>
          </div>
          <span className="ml-auto text-xs text-slate-400">{data?.total ?? 0} properties</span>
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
                <th className="table-th">Customer</th>
                <th className="table-th">Compound</th>
                <th className="table-th">Zone</th>
                <th className="table-th">Unit</th>
                <th className="table-th">Status</th>
                <th className="table-th text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.items.map((p) => (
                <tr key={p.id} className="cursor-pointer hover:bg-slate-50" onClick={() => navigate(`/properties/${p.id}`)}>
                  <td className="table-td">
                    <Link
                      to={`/properties/${p.id}`}
                      className="font-mono text-xs font-medium text-blue-700 hover:underline"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {p.code}
                    </Link>
                  </td>
                  <td className="table-td font-medium text-slate-700">{p.name}</td>
                  <td className="table-td">
                    <Chip value={p.propertyType} />
                  </td>
                  <td className="table-td text-slate-500">{p.customer.displayName}</td>
                  <td className="table-td text-slate-500">{p.compound ?? "—"}</td>
                  <td className="table-td text-slate-500">{p.zone ?? "—"}</td>
                  <td className="table-td text-slate-500">{p.unitNumber ?? "—"}</td>
                  <td className="table-td">
                    <Chip value={p.status} />
                  </td>
                  <td className="table-td text-right" onClick={(e) => e.stopPropagation()}>
                    <div className="flex justify-end gap-1">
                      {canUpdate ? (
                        <button className="btn-secondary !px-2.5 !py-1 text-xs" onClick={() => void startEdit(p)} disabled={busy}>
                          Edit
                        </button>
                      ) : null}
                      {canArchive ? (
                        <button
                          className={p.status === "ACTIVE" ? "btn-danger !px-2.5 !py-1 text-xs" : "btn-secondary !px-2.5 !py-1 text-xs"}
                          onClick={() => setArchiveTarget(p)}
                        >
                          {p.status === "ACTIVE" ? "Archive" : "Restore"}
                        </button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
              {data.items.length === 0 ? <EmptyRow colSpan={9} label="No properties found" /> : null}
            </tbody>
          </table>
        )}
        {data ? <Pagination page={data.page} limit={data.limit} total={data.total} onPageChange={setPage} /> : null}
      </div>

      {showNew ? (
        <Modal title="New property" onClose={() => setShowNew(false)} wide>
          <PropertyForm
            customers={customers}
            initial={null}
            onSubmit={(payload) => save(payload)}
            onClose={() => setShowNew(false)}
            busy={busy}
            error={formError}
          />
        </Modal>
      ) : null}
      {edit ? (
        <Modal title={`Edit ${edit.title}`} onClose={() => setEdit(null)} wide>
          <PropertyForm
            customers={customers}
            initial={edit.initial}
            onSubmit={(payload) => save(payload, edit.id)}
            onClose={() => setEdit(null)}
            busy={busy}
            error={formError}
          />
        </Modal>
      ) : null}
      {archiveTarget ? (
        <ConfirmDialog
          title={archiveTarget.status === "ACTIVE" ? `Archive ${archiveTarget.name} (${archiveTarget.code})?` : `Restore ${archiveTarget.name} (${archiveTarget.code})?`}
          message={
            archiveTarget.status === "ACTIVE"
              ? "The property will be hidden from operational lists but can be restored at any time. Its owner and history are kept."
              : "The property becomes active again and can be used in work orders."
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
