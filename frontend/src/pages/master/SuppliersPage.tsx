// ============================================================
// /suppliers - Supplier master-data list page (PART 02 §8)
//
// - Search, type/status filters, pagination
// - Create / edit / archive / restore
// - Contacts sub-management inside a wide modal
// ============================================================
import { useCallback, useState, type FormEvent } from "react";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ConfirmDialog, ErrorBanner, Field, Modal, Pagination, Spinner, SuccessBanner } from "../../components/ui";
import { Chip, EmptyRow, PageHeader, humanize, useList } from "../../components/master";

type SupplierType = "SPARE_PARTS" | "EQUIPMENT" | "SERVICE_PROVIDER" | "OTHER";
const SUPPLIER_TYPES: SupplierType[] = ["SPARE_PARTS", "EQUIPMENT", "SERVICE_PROVIDER", "OTHER"];

type SupplierStatus = "ACTIVE" | "ARCHIVED";

interface SupplierContact {
  id: string;
  name: string;
  position: string | null;
  phone: string | null;
  email: string | null;
}

export interface SupplierRow {
  id: string;
  code: string;
  name: string;
  nameAr: string | null;
  nameEn: string | null;
  contactPerson: string | null;
  phone: string | null;
  whatsapp: string | null;
  email: string | null;
  address: string | null;
  taxRegistrationNumber: string | null;
  supplierType: SupplierType;
  paymentTerms: string | null;
  status: SupplierStatus;
  notes: string | null;
  itemCount: number;
  contacts: SupplierContact[];
  createdAt: string;
}

interface SupplierPayload {
  name: string;
  nameAr: string;
  nameEn: string;
  contactPerson: string;
  phone: string;
  whatsapp: string;
  email: string;
  address: string;
  taxRegistrationNumber: string;
  supplierType: SupplierType;
  paymentTerms: string;
  notes: string;
}

interface ContactPayload {
  name: string;
  position: string;
  phone: string;
  email: string;
}

function SupplierForm({
  initial,
  onSubmit,
  onClose,
  busy,
  error,
}: {
  initial?: SupplierRow | null;
  onSubmit: (data: SupplierPayload) => void;
  onClose: () => void;
  busy: boolean;
  error: string | null;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [nameAr, setNameAr] = useState(initial?.nameAr ?? "");
  const [nameEn, setNameEn] = useState(initial?.nameEn ?? "");
  const [contactPerson, setContactPerson] = useState(initial?.contactPerson ?? "");
  const [phone, setPhone] = useState(initial?.phone ?? "");
  const [whatsapp, setWhatsapp] = useState(initial?.whatsapp ?? "");
  const [email, setEmail] = useState(initial?.email ?? "");
  const [address, setAddress] = useState(initial?.address ?? "");
  const [taxRegistrationNumber, setTaxRegistrationNumber] = useState(initial?.taxRegistrationNumber ?? "");
  const [supplierType, setSupplierType] = useState<SupplierType>(initial?.supplierType ?? "SPARE_PARTS");
  const [paymentTerms, setPaymentTerms] = useState(initial?.paymentTerms ?? "");
  const [notes, setNotes] = useState(initial?.notes ?? "");

  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onSubmit({
          name: name.trim(),
          nameAr: nameAr.trim(),
          nameEn: nameEn.trim(),
          contactPerson: contactPerson.trim(),
          phone: phone.trim(),
          whatsapp: whatsapp.trim(),
          email: email.trim(),
          address: address.trim(),
          taxRegistrationNumber: taxRegistrationNumber.trim(),
          supplierType,
          paymentTerms: paymentTerms.trim(),
          notes: notes.trim(),
        });
      }}
      className="space-y-4"
    >
      <div className="grid grid-cols-2 gap-4">
        <Field label="Name">
          <input className="input" required value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Supplier type">
          <select className="input" required value={supplierType} onChange={(e) => setSupplierType(e.target.value as SupplierType)}>
            {SUPPLIER_TYPES.map((t) => (
              <option key={t} value={t}>
                {humanize(t)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Arabic name">
          <input className="input" dir="rtl" value={nameAr} onChange={(e) => setNameAr(e.target.value)} />
        </Field>
        <Field label="English name">
          <input className="input" value={nameEn} onChange={(e) => setNameEn(e.target.value)} />
        </Field>
        <Field label="Contact person">
          <input className="input" value={contactPerson} onChange={(e) => setContactPerson(e.target.value)} />
        </Field>
        <Field label="Phone">
          <input className="input" value={phone} onChange={(e) => setPhone(e.target.value)} />
        </Field>
        <Field label="WhatsApp">
          <input className="input" value={whatsapp} onChange={(e) => setWhatsapp(e.target.value)} />
        </Field>
        <Field label="Email">
          <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
      </div>
      <Field label="Address">
        <textarea className="input" rows={2} value={address} onChange={(e) => setAddress(e.target.value)} />
      </Field>
      <div className="grid grid-cols-2 gap-4">
        <Field label="Tax registration number">
          <input className="input" value={taxRegistrationNumber} onChange={(e) => setTaxRegistrationNumber(e.target.value)} />
        </Field>
        <Field label="Payment terms">
          <input className="input" value={paymentTerms} onChange={(e) => setPaymentTerms(e.target.value)} />
        </Field>
      </div>
      <Field label="Notes">
        <textarea className="input" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
      <ErrorBanner error={error} />
      <div className="flex justify-end gap-2 pt-2">
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? "Saving…" : initial ? "Save changes" : "Create supplier"}
        </button>
      </div>
    </form>
  );
}

function ContactForm({
  initial,
  onSubmit,
  onCancel,
  busy,
  error,
  submitLabel,
}: {
  initial?: SupplierContact | null;
  onSubmit: (data: ContactPayload) => void;
  onCancel: () => void;
  busy: boolean;
  error: string | null;
  submitLabel: string;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [position, setPosition] = useState(initial?.position ?? "");
  const [phone, setPhone] = useState(initial?.phone ?? "");
  const [email, setEmail] = useState(initial?.email ?? "");

  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onSubmit({ name: name.trim(), position: position.trim(), phone: phone.trim(), email: email.trim() });
      }}
      className="space-y-3 rounded-md border border-slate-200 bg-slate-50 p-3"
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name">
          <input className="input" required value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Position">
          <input className="input" value={position} onChange={(e) => setPosition(e.target.value)} />
        </Field>
        <Field label="Phone">
          <input className="input" value={phone} onChange={(e) => setPhone(e.target.value)} />
        </Field>
        <Field label="Email">
          <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
      </div>
      <ErrorBanner error={error} />
      <div className="flex justify-end gap-2">
        <button type="button" className="btn-secondary !px-2.5 !py-1 text-xs" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="btn-primary !px-2.5 !py-1 text-xs" disabled={busy}>
          {busy ? "Saving…" : submitLabel}
        </button>
      </div>
    </form>
  );
}

export default function SuppliersPage() {
  const { hasPermission } = useAuth();
  const { data, error, setError, page, setPage, q, setQ, filters, setFilters, reload } = useList<SupplierRow>("/api/suppliers");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [editTarget, setEditTarget] = useState<SupplierRow | null>(null);
  const [archiveTarget, setArchiveTarget] = useState<SupplierRow | null>(null);

  // Contacts sub-modal state
  const [contactsTarget, setContactsTarget] = useState<SupplierRow | null>(null);
  const [contacts, setContacts] = useState<SupplierContact[] | null>(null);
  const [contactsError, setContactsError] = useState<string | null>(null);
  const [contactBusy, setContactBusy] = useState(false);
  const [editContact, setEditContact] = useState<SupplierContact | null>(null);
  const [deleteContact, setDeleteContact] = useState<SupplierContact | null>(null);

  const canCreate = hasPermission("suppliers.create");
  const canUpdate = hasPermission("suppliers.update");
  const canArchive = hasPermission("suppliers.archive");

  const setFilter = (key: string, value: string) => setFilters({ ...filters, [key]: value });

  const loadContacts = useCallback(async (supplierId: string) => {
    setContacts(null);
    try {
      const d = await api<SupplierRow>(`/api/suppliers/${supplierId}`);
      setContacts(d.contacts);
      setContactsError(null);
    } catch (e) {
      setContactsError((e as Error).message);
    }
  }, []);

  const openContacts = (row: SupplierRow) => {
    setContactsError(null);
    setEditContact(null);
    setDeleteContact(null);
    setContactsTarget(row);
    void loadContacts(row.id);
  };

  const closeContacts = () => {
    setContactsTarget(null);
    setContacts(null);
    setEditContact(null);
    setDeleteContact(null);
  };

  const saveSupplier = async (payload: SupplierPayload, id?: string) => {
    setBusy(true);
    setFormError(null);
    try {
      await api(id ? `/api/suppliers/${id}` : "/api/suppliers", {
        method: id ? "PATCH" : "POST",
        body: JSON.stringify(payload),
      });
      setShowNew(false);
      setEditTarget(null);
      setNotice(id ? "Supplier updated." : "Supplier created.");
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
      await api(`/api/suppliers/${archiveTarget.id}/${archiveTarget.status === "ACTIVE" ? "archive" : "restore"}`, {
        method: "POST",
      });
      setNotice(archiveTarget.status === "ACTIVE" ? `Supplier ${archiveTarget.code} archived.` : `Supplier ${archiveTarget.code} restored.`);
      setArchiveTarget(null);
      reload();
    } catch (e) {
      setError((e as Error).message);
      setArchiveTarget(null);
    } finally {
      setBusy(false);
    }
  };

  const saveContact = async (payload: ContactPayload) => {
    if (!contactsTarget) return;
    setContactBusy(true);
    setContactsError(null);
    try {
      if (editContact) {
        await api(`/api/suppliers/contacts/${editContact.id}`, { method: "PATCH", body: JSON.stringify(payload) });
      } else {
        await api(`/api/suppliers/${contactsTarget.id}/contacts`, { method: "POST", body: JSON.stringify(payload) });
      }
      setEditContact(null);
      await loadContacts(contactsTarget.id);
      reload();
    } catch (e) {
      setContactsError((e as Error).message);
    } finally {
      setContactBusy(false);
    }
  };

  const doDeleteContact = async () => {
    if (!deleteContact || !contactsTarget) return;
    setContactBusy(true);
    try {
      await api(`/api/suppliers/contacts/${deleteContact.id}`, { method: "DELETE" });
      setDeleteContact(null);
      await loadContacts(contactsTarget.id);
      reload();
    } catch (e) {
      setContactsError((e as Error).message);
      setDeleteContact(null);
    } finally {
      setContactBusy(false);
    }
  };

  return (
    <div>
      <PageHeader title="Suppliers" subtitle="Supplier master data: spare parts, equipment and service providers.">
        {canCreate ? (
          <button
            className="btn-primary"
            onClick={() => {
              setError(null);
              setFormError(null);
              setShowNew(true);
            }}
          >
            + New supplier
          </button>
        ) : null}
      </PageHeader>

      {notice ? <SuccessBanner>{notice}</SuccessBanner> : null}
      <ErrorBanner error={error} />

      <div className="card overflow-hidden">
        <div className="flex flex-wrap items-end gap-3 border-b border-slate-200 bg-slate-50 px-4 py-3">
          <input
            className="input max-w-xs"
            placeholder="Search name, code, contact, tax reg…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <div>
            <label className="label">Type</label>
            <select className="input max-w-44 !py-1.5" value={filters.supplierType ?? ""} onChange={(e) => setFilter("supplierType", e.target.value)}>
              <option value="">All</option>
              {SUPPLIER_TYPES.map((t) => (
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
          <span className="ml-auto text-xs text-slate-400">{data?.total ?? 0} suppliers</span>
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
                <th className="table-th">Contact person</th>
                <th className="table-th">Phone</th>
                <th className="table-th">Tax reg.</th>
                <th className="table-th">Items</th>
                <th className="table-th">Status</th>
                <th className="table-th text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.items.map((s) => (
                <tr key={s.id} className="hover:bg-slate-50">
                  <td className="table-td font-mono text-xs font-medium text-slate-600">{s.code}</td>
                  <td className="table-td">
                    <div className="font-medium text-slate-700">{s.name}</div>
                    {s.nameAr ? (
                      <div className="text-xs text-slate-400" dir="rtl">
                        {s.nameAr}
                      </div>
                    ) : null}
                  </td>
                  <td className="table-td">
                    <Chip value={s.supplierType} />
                  </td>
                  <td className="table-td text-slate-500">{s.contactPerson ?? "—"}</td>
                  <td className="table-td whitespace-nowrap text-slate-500">{s.phone ?? "—"}</td>
                  <td className="table-td text-slate-500">{s.taxRegistrationNumber ?? "—"}</td>
                  <td className="table-td text-slate-500">{s.itemCount}</td>
                  <td className="table-td">
                    <Chip value={s.status} />
                  </td>
                  <td className="table-td text-right">
                    <div className="flex justify-end gap-1">
                      {canUpdate ? (
                        <button
                          className="btn-secondary !px-2.5 !py-1 text-xs"
                          onClick={() => {
                            setError(null);
                            setFormError(null);
                            setEditTarget(s);
                          }}
                        >
                          Edit
                        </button>
                      ) : null}
                      <button className="btn-secondary !px-2.5 !py-1 text-xs" onClick={() => openContacts(s)}>
                        Contacts{s.contacts.length > 0 ? ` (${s.contacts.length})` : ""}
                      </button>
                      {canArchive ? (
                        <button
                          className={s.status === "ACTIVE" ? "btn-danger !px-2.5 !py-1 text-xs" : "btn-secondary !px-2.5 !py-1 text-xs"}
                          onClick={() => setArchiveTarget(s)}
                        >
                          {s.status === "ACTIVE" ? "Archive" : "Restore"}
                        </button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
              {data.items.length === 0 ? <EmptyRow colSpan={9} label="No suppliers found" /> : null}
            </tbody>
          </table>
        )}
        {data ? <Pagination page={data.page} limit={data.limit} total={data.total} onPageChange={setPage} /> : null}
      </div>

      {showNew ? (
        <Modal title="New supplier" onClose={() => setShowNew(false)} wide>
          <SupplierForm onSubmit={(payload) => void saveSupplier(payload)} onClose={() => setShowNew(false)} busy={busy} error={formError} />
        </Modal>
      ) : null}
      {editTarget ? (
        <Modal title={`Edit ${editTarget.name}`} onClose={() => setEditTarget(null)} wide>
          <SupplierForm
            initial={editTarget}
            onSubmit={(payload) => void saveSupplier(payload, editTarget.id)}
            onClose={() => setEditTarget(null)}
            busy={busy}
            error={formError}
          />
        </Modal>
      ) : null}
      {archiveTarget ? (
        <ConfirmDialog
          title={archiveTarget.status === "ACTIVE" ? `Archive ${archiveTarget.name}?` : `Restore ${archiveTarget.name}?`}
          message={
            archiveTarget.status === "ACTIVE"
              ? "The supplier will be hidden from operational lists but can be restored at any time. Contacts and catalog items are kept."
              : "The supplier becomes active again and can be used in purchase documents."
          }
          confirmLabel={archiveTarget.status === "ACTIVE" ? "Archive" : "Restore"}
          danger={archiveTarget.status === "ACTIVE"}
          onConfirm={doArchive}
          onCancel={() => setArchiveTarget(null)}
          busy={busy}
        />
      ) : null}

      {contactsTarget ? (
        <Modal title={`Contacts — ${contactsTarget.name} (${contactsTarget.code})`} onClose={closeContacts} wide>
          <div className="space-y-4">
            {canUpdate ? (
              <ContactForm
                key={editContact?.id ?? "new"}
                initial={editContact}
                onSubmit={(payload) => void saveContact(payload)}
                onCancel={() => setEditContact(null)}
                busy={contactBusy}
                error={contactsError}
                submitLabel={editContact ? "Save contact" : "Add contact"}
              />
            ) : null}
            {!contacts ? (
              <Spinner />
            ) : contacts.length === 0 ? (
              <p className="py-6 text-center text-sm text-slate-400">No contacts recorded for this supplier</p>
            ) : (
              <table className="w-full">
                <thead className="bg-slate-50">
                  <tr>
                    <th className="table-th">Name</th>
                    <th className="table-th">Position</th>
                    <th className="table-th">Phone</th>
                    <th className="table-th">Email</th>
                    {canUpdate ? <th className="table-th text-right">Actions</th> : null}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {contacts.map((c) => (
                    <tr key={c.id} className="hover:bg-slate-50">
                      <td className="table-td font-medium text-slate-700">{c.name}</td>
                      <td className="table-td text-slate-500">{c.position ?? "—"}</td>
                      <td className="table-td whitespace-nowrap text-slate-500">{c.phone ?? "—"}</td>
                      <td className="table-td text-slate-500">{c.email ?? "—"}</td>
                      {canUpdate ? (
                        <td className="table-td text-right">
                          <div className="flex justify-end gap-1">
                            <button
                              className="btn-secondary !px-2.5 !py-1 text-xs"
                              onClick={() => {
                                setContactsError(null);
                                setEditContact(c);
                              }}
                              disabled={contactBusy}
                            >
                              Edit
                            </button>
                            <button
                              className="btn-danger !px-2.5 !py-1 text-xs"
                              onClick={() => setDeleteContact(c)}
                              disabled={contactBusy}
                            >
                              Delete
                            </button>
                          </div>
                        </td>
                      ) : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {deleteContact ? (
              <ConfirmDialog
                title={`Delete contact ${deleteContact.name}?`}
                message="The contact person is removed from this supplier. This cannot be undone."
                confirmLabel="Delete contact"
                danger
                onConfirm={doDeleteContact}
                onCancel={() => setDeleteContact(null)}
                busy={contactBusy}
              />
            ) : null}
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
