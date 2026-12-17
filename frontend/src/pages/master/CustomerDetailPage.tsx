// ============================================================
// /customers/:id - Customer detail page (PART 02 §3)
//
// Four sections: information, properties, attachments and the
// audit activity history. The AttachmentsCard and AuditSection
// are also reused by the property detail page.
// ============================================================
import { useCallback, useEffect, useState, type ChangeEvent, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { api, openStoredFile, uploadTo } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ConfirmDialog, ErrorBanner, Modal, Pagination, Spinner } from "../../components/ui";
import { Chip, PageHeader, fmtDateTime, humanize } from "../../components/master";
import { CustomerForm, type CustomerPayload, type CustomerStatus, type CustomerType } from "./CustomersPage";
import { PropertyForm, type PropertyPayload, type PropertyType } from "./PropertiesPage";

export interface PropertyLite {
  id: string;
  code: string;
  name: string;
  propertyType: PropertyType;
  compound: string | null;
  zone: string | null;
  building: string | null;
  unitNumber: string | null;
  status: CustomerStatus;
}

export interface CustomerDetail {
  id: string;
  code: string;
  customerType: CustomerType;
  firstName: string | null;
  lastName: string | null;
  companyName: string | null;
  nameAr: string | null;
  nameEn: string | null;
  displayName: string;
  primaryPhone: string;
  secondaryPhone: string | null;
  whatsapp: string | null;
  email: string | null;
  address: string | null;
  source: string | null;
  notes: string | null;
  status: CustomerStatus;
  createdAt: string;
  updatedAt: string;
  properties: PropertyLite[];
}

/** Small labeled row used inside detail info cards. */
export function InfoRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 border-b border-slate-100 py-2 text-sm last:border-b-0">
      <span className="shrink-0 text-xs font-semibold uppercase tracking-wide text-slate-400">{label}</span>
      <span className="min-w-0 break-words text-right text-slate-700">{children}</span>
    </div>
  );
}

/** Card section wrapper shared by the detail pages. */
export function Card({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="card overflow-hidden">
      <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-3">
        <h2 className="text-sm font-semibold text-slate-800">{title}</h2>
        {actions}
      </div>
      <div className="px-5 py-4">{children}</div>
    </section>
  );
}

// ---------------- Attachments (shared: CUSTOMER / PROPERTY) ----------------

const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024;
const ATTACHMENT_ACCEPT = ".png,.jpg,.svg,.webp,.pdf";

export interface AttachmentItem {
  id: string;
  notes: string | null;
  createdAt: string;
  file: { id: string; originalName: string; url: string; mimeType: string; sizeBytes: number };
}

export function AttachmentsCard({
  entityType,
  entityId,
  canUpload,
}: {
  entityType: "CUSTOMER" | "PROPERTY";
  entityId: string;
  canUpload: boolean;
}) {
  const [items, setItems] = useState<AttachmentItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<AttachmentItem | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api<{ items: AttachmentItem[] }>(`/api/attachments/${entityType}/${entityId}`);
      setItems(r.items);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [entityType, entityId]);

  useEffect(() => {
    setItems(null);
    load();
  }, [load]);

  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (file.size > MAX_ATTACHMENT_BYTES) {
      setError("File is too large - the maximum attachment size is 2 MB.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await uploadTo(`/api/attachments/${entityType}/${entityId}`, file);
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const doRemove = async () => {
    if (!removeTarget) return;
    setBusy(true);
    try {
      await api(`/api/attachments/${removeTarget.id}`, { method: "DELETE" });
      setRemoveTarget(null);
      await load();
    } catch (e) {
      setError((e as Error).message);
      setRemoveTarget(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-3">
        <h2 className="text-sm font-semibold text-slate-800">Attachments</h2>
        {canUpload ? (
          <label className="cursor-pointer text-xs font-medium text-blue-700 hover:underline">
            <input
              type="file"
              className="hidden"
              accept={ATTACHMENT_ACCEPT}
              disabled={busy}
              onChange={(e) => void onFile(e)}
            />
            {busy ? "Uploading…" : "+ Attach file"}
          </label>
        ) : null}
      </div>
      <div className="px-5 py-4">
        <ErrorBanner error={error} />
        {busy ? <Spinner label="Working…" /> : null}
        {!items ? (
          <Spinner />
        ) : items.length === 0 ? (
          <p className="py-6 text-center text-sm text-slate-400">No attachments</p>
        ) : (
          <table className="w-full">
            <thead className="bg-slate-50">
              <tr>
                <th className="table-th">File</th>
                <th className="table-th">Size</th>
                <th className="table-th">Uploaded</th>
                {canUpload ? <th className="table-th text-right">Actions</th> : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((a) => (
                <tr key={a.id} className="hover:bg-slate-50">
                  <td className="table-td">
                    <button type="button" onClick={() => openStoredFile(a.file.id, a.file.originalName)} className="text-left font-medium text-blue-700 hover:underline">
                      {a.file.originalName}
                    </button>
                    {a.notes ? <div className="text-xs text-slate-400">{a.notes}</div> : null}
                  </td>
                  <td className="table-td whitespace-nowrap text-slate-500">{(a.file.sizeBytes / 1024).toFixed(1)} KB</td>
                  <td className="table-td whitespace-nowrap text-slate-500">{fmtDateTime(a.createdAt)}</td>
                  {canUpload ? (
                    <td className="table-td text-right">
                      <button className="btn-danger !px-2.5 !py-1 text-xs" onClick={() => setRemoveTarget(a)} disabled={busy}>
                        Remove
                      </button>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {removeTarget ? (
        <ConfirmDialog
          title={`Remove ${removeTarget.file.originalName}?`}
          message="The attachment is detached from this record. The underlying file is kept in storage."
          confirmLabel="Remove"
          danger
          onConfirm={doRemove}
          onCancel={() => setRemoveTarget(null)}
          busy={busy}
        />
      ) : null}
    </section>
  );
}

// ---------------- Activity history (shared audit trail section) ----------------

interface AuditRow {
  id: string;
  action: string;
  createdAt: string;
  user: { fullName: string } | null;
  before: unknown;
  after: unknown;
}

export function AuditSection({ entityType, entityId }: { entityType: string; entityId: string }) {
  const [data, setData] = useState<{ items: AuditRow[]; total: number; page: number; limit: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);

  useEffect(() => {
    let live = true;
    setData(null);
    const params = new URLSearchParams({
      entityType,
      entityId,
      limit: "20",
      page: String(page),
    });
    api<{ items: AuditRow[]; total: number; page: number; limit: number }>(`/api/audit?${params.toString()}`)
      .then((d) => {
        if (live) {
          setData(d);
          setError(null);
        }
      })
      .catch((e) => {
        if (live) setError((e as Error).message);
      });
    return () => {
      live = false;
    };
  }, [entityType, entityId, page]);

  return (
    <section className="card overflow-hidden">
      <div className="border-b border-slate-200 px-5 py-3">
        <h2 className="text-sm font-semibold text-slate-800">Activity history</h2>
      </div>
      <div className="px-5 py-4">
        <ErrorBanner error={error} />
        {!data ? (
          <Spinner />
        ) : data.items.length === 0 ? (
          <p className="py-6 text-center text-sm text-slate-400">No activity recorded yet</p>
        ) : (
          <>
            <ul className="space-y-2">
              {data.items.map((row) => (
                <li
                  key={row.id}
                  className="flex flex-wrap items-baseline gap-x-2 border-b border-slate-100 pb-2 text-sm last:border-b-0 last:pb-0"
                >
                  <span className="badge bg-slate-100 text-slate-600">{row.action}</span>
                  <span className="text-slate-700">by {row.user?.fullName ?? "system"}</span>
                  <span className="text-xs text-slate-400">{fmtDateTime(row.createdAt)}</span>
                </li>
              ))}
            </ul>
            <Pagination page={data.page} limit={data.limit} total={data.total} onPageChange={setPage} />
          </>
        )}
      </div>
    </section>
  );
}

// ---------------- Page ----------------

export default function CustomerDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { hasPermission } = useAuth();
  const navigate = useNavigate();
  const [detail, setDetail] = useState<CustomerDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showEdit, setShowEdit] = useState(false);
  const [showAddProperty, setShowAddProperty] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);

  const load = useCallback(async () => {
    if (!id) return;
    try {
      setDetail(await api<CustomerDetail>(`/api/customers/${id}`));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [id]);

  useEffect(() => {
    setDetail(null);
    load();
  }, [load]);

  const saveEdit = async (payload: CustomerPayload) => {
    if (!id) return;
    setBusy(true);
    setFormError(null);
    try {
      await api(`/api/customers/${id}`, { method: "PATCH", body: JSON.stringify(payload) });
      setShowEdit(false);
      await load();
    } catch (e) {
      setFormError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const doArchive = async () => {
    if (!detail) return;
    setBusy(true);
    try {
      await api(`/api/customers/${detail.id}/${detail.status === "ACTIVE" ? "archive" : "restore"}`, { method: "POST" });
      setConfirmArchive(false);
      await load();
    } catch (e) {
      setError((e as Error).message);
      setConfirmArchive(false);
    } finally {
      setBusy(false);
    }
  };

  const addProperty = async (payload: PropertyPayload) => {
    if (!id) return;
    setBusy(true);
    setFormError(null);
    try {
      await api("/api/properties", { method: "POST", body: JSON.stringify({ ...payload, customerId: id }) });
      setShowAddProperty(false);
      await load();
    } catch (e) {
      setFormError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <Link to="/customers" className="mb-2 inline-block text-sm text-blue-700 hover:underline">
        ← Back to customers
      </Link>
      <PageHeader
        title={detail ? detail.displayName || detail.code : "Customer"}
        subtitle={detail ? `${detail.code} · ${humanize(detail.customerType)}` : undefined}
      >
        {detail ? (
          <div className="flex gap-2">
            {hasPermission("customers.update") ? (
              <button
                className="btn-secondary"
                onClick={() => {
                  setFormError(null);
                  setShowEdit(true);
                }}
              >
                Edit
              </button>
            ) : null}
            {hasPermission("customers.archive") ? (
              <button
                className={detail.status === "ACTIVE" ? "btn-danger" : "btn-secondary"}
                onClick={() => setConfirmArchive(true)}
              >
                {detail.status === "ACTIVE" ? "Archive" : "Restore"}
              </button>
            ) : null}
          </div>
        ) : null}
      </PageHeader>

      <ErrorBanner error={error} />
      {!detail ? (
        <Spinner />
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card title="Customer information">
            <InfoRow label="Code">
              <span className="font-mono text-xs">{detail.code}</span>
            </InfoRow>
            <InfoRow label="Display name">{detail.displayName || "—"}</InfoRow>
            <InfoRow label="Type">
              <Chip value={detail.customerType} />
            </InfoRow>
            <InfoRow label="English name">{detail.nameEn ?? "—"}</InfoRow>
            <InfoRow label="Arabic name">{detail.nameAr ? <span dir="rtl">{detail.nameAr}</span> : "—"}</InfoRow>
            <InfoRow label="Primary phone">{detail.primaryPhone}</InfoRow>
            <InfoRow label="Secondary phone">{detail.secondaryPhone ?? "—"}</InfoRow>
            <InfoRow label="WhatsApp">{detail.whatsapp ?? "—"}</InfoRow>
            <InfoRow label="Email">{detail.email ?? "—"}</InfoRow>
            <InfoRow label="Address">{detail.address ?? "—"}</InfoRow>
            <InfoRow label="Source">{detail.source ?? "—"}</InfoRow>
            <InfoRow label="Notes">{detail.notes ?? "—"}</InfoRow>
            <InfoRow label="Status">
              <Chip value={detail.status} />
            </InfoRow>
            <InfoRow label="Created">{fmtDateTime(detail.createdAt)}</InfoRow>
            <InfoRow label="Updated">{fmtDateTime(detail.updatedAt)}</InfoRow>
          </Card>

          <Card
            title="Properties"
            actions={
              hasPermission("properties.create") && detail.status === "ACTIVE" ? (
                <button
                  className="btn-secondary !px-2.5 !py-1 text-xs"
                  onClick={() => {
                    setFormError(null);
                    setShowAddProperty(true);
                  }}
                >
                  + Add property
                </button>
              ) : null
            }
          >
            {detail.properties.length === 0 ? (
              <p className="py-6 text-center text-sm text-slate-400">No properties linked to this customer</p>
            ) : (
              <table className="w-full">
                <thead className="bg-slate-50">
                  <tr>
                    <th className="table-th">Code</th>
                    <th className="table-th">Name</th>
                    <th className="table-th">Type</th>
                    <th className="table-th">Compound</th>
                    <th className="table-th">Zone</th>
                    <th className="table-th">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {detail.properties.map((p) => (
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
                      <td className="table-td text-slate-500">{p.compound ?? "—"}</td>
                      <td className="table-td text-slate-500">{p.zone ?? "—"}</td>
                      <td className="table-td">
                        <Chip value={p.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>

          <AttachmentsCard
            entityType="CUSTOMER"
            entityId={detail.id}
            canUpload={hasPermission("customers.update") && hasPermission("files.upload")}
          />
          <AuditSection entityType="Customer" entityId={detail.id} />
        </div>
      )}

      {showEdit && detail ? (
        <Modal title={`Edit ${detail.displayName || detail.code}`} onClose={() => setShowEdit(false)} wide>
          <CustomerForm
            initial={detail}
            checkDuplicates={false}
            onSubmit={saveEdit}
            onClose={() => setShowEdit(false)}
            busy={busy}
            error={formError}
          />
        </Modal>
      ) : null}

      {showAddProperty && id ? (
        <Modal title="Add property" onClose={() => setShowAddProperty(false)} wide>
          <PropertyForm
            customers={[]}
            fixedCustomerId={id}
            initial={null}
            onSubmit={addProperty}
            onClose={() => setShowAddProperty(false)}
            busy={busy}
            error={formError}
          />
        </Modal>
      ) : null}

      {confirmArchive && detail ? (
        <ConfirmDialog
          title={detail.status === "ACTIVE" ? `Archive ${detail.displayName || detail.code}?` : `Restore ${detail.displayName || detail.code}?`}
          message={
            detail.status === "ACTIVE"
              ? "The customer will be hidden from operational lists but can be restored at any time. Linked properties are kept."
              : "The customer becomes active again and can be used in day-to-day operations."
          }
          confirmLabel={detail.status === "ACTIVE" ? "Archive" : "Restore"}
          danger={detail.status === "ACTIVE"}
          onConfirm={doArchive}
          onCancel={() => setConfirmArchive(false)}
          busy={busy}
        />
      ) : null}
    </div>
  );
}
