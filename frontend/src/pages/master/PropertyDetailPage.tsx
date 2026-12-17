// ============================================================
// /properties/:id - Property detail page (PART 02 §4)
//
// Info card (with owner-customer link), attachments and the
// audit activity history.
// ============================================================
import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ConfirmDialog, ErrorBanner, Modal, Spinner } from "../../components/ui";
import { Chip, PageHeader, fmtDateTime, useCatalog } from "../../components/master";
import { AttachmentsCard, AuditSection, Card, InfoRow } from "./CustomerDetailPage";
import { PropertyForm, type PropertyFormInitial, type PropertyPayload, type CustomerOption } from "./PropertiesPage";
import type { CustomerStatus } from "./CustomersPage";

interface PropertyDetail extends PropertyFormInitial {
  id: string;
  code: string;
  status: CustomerStatus;
  latitude: number | null;
  longitude: number | null;
  createdAt: string;
  updatedAt: string;
  customer: { id: string; code: string; displayName: string; customerType: string };
}

export default function PropertyDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { hasPermission } = useAuth();
  const [detail, setDetail] = useState<PropertyDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showEdit, setShowEdit] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const customers = useCatalog<CustomerOption>("/api/customers?limit=100");

  const load = useCallback(async () => {
    if (!id) return;
    try {
      setDetail(await api<PropertyDetail>(`/api/properties/${id}`));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [id]);

  useEffect(() => {
    setDetail(null);
    load();
  }, [load]);

  const saveEdit = async (payload: PropertyPayload) => {
    if (!id) return;
    setBusy(true);
    setFormError(null);
    try {
      await api(`/api/properties/${id}`, { method: "PATCH", body: JSON.stringify(payload) });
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
      await api(`/api/properties/${detail.id}/${detail.status === "ACTIVE" ? "archive" : "restore"}`, { method: "POST" });
      setConfirmArchive(false);
      await load();
    } catch (e) {
      setError((e as Error).message);
      setConfirmArchive(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <Link to="/properties" className="mb-2 inline-block text-sm text-blue-700 hover:underline">
        ← Back to properties
      </Link>
      <PageHeader
        title={detail ? detail.name : "Property"}
        subtitle={detail ? detail.code : undefined}
      >
        {detail ? (
          <div className="flex gap-2">
            {hasPermission("properties.update") ? (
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
            {hasPermission("properties.archive") ? (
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
        <div className="space-y-4">
          <Card title="Property information">
            <div className="grid gap-x-8 md:grid-cols-2">
              <div>
                <InfoRow label="Code">
                  <span className="font-mono text-xs">{detail.code}</span>
                </InfoRow>
                <InfoRow label="Name">{detail.name}</InfoRow>
                <InfoRow label="Type">
                  <Chip value={detail.propertyType} />
                </InfoRow>
                <InfoRow label="Owner customer">
                  <Link to={`/customers/${detail.customer.id}`} className="font-medium text-blue-700 hover:underline">
                    {detail.customer.displayName}
                  </Link>
                  <span className="ml-1 font-mono text-xs text-slate-400">({detail.customer.code})</span>
                </InfoRow>
                <InfoRow label="Compound">{detail.compound ?? "—"}</InfoRow>
                <InfoRow label="Zone">{detail.zone ?? "—"}</InfoRow>
                <InfoRow label="Building">{detail.building ?? "—"}</InfoRow>
                <InfoRow label="Unit number">{detail.unitNumber ?? "—"}</InfoRow>
              </div>
              <div>
                <InfoRow label="Address">{detail.address ?? "—"}</InfoRow>
                <InfoRow label="Coordinates">
                  {detail.latitude != null && detail.longitude != null
                    ? `${detail.latitude.toFixed(6)}, ${detail.longitude.toFixed(6)}`
                    : "—"}
                </InfoRow>
                <InfoRow label="Access instructions">{detail.accessInstructions ?? "—"}</InfoRow>
                <InfoRow label="Notes">{detail.notes ?? "—"}</InfoRow>
                <InfoRow label="Status">
                  <Chip value={detail.status} />
                </InfoRow>
                <InfoRow label="Created">{fmtDateTime(detail.createdAt)}</InfoRow>
                <InfoRow label="Updated">{fmtDateTime(detail.updatedAt)}</InfoRow>
              </div>
            </div>
          </Card>

          <div className="grid gap-4 lg:grid-cols-2">
            <AttachmentsCard
              entityType="PROPERTY"
              entityId={detail.id}
              canUpload={hasPermission("properties.update") && hasPermission("files.upload")}
            />
            <AuditSection entityType="Property" entityId={detail.id} />
          </div>
        </div>
      )}

      {showEdit && detail ? (
        <Modal title={`Edit ${detail.name} (${detail.code})`} onClose={() => setShowEdit(false)} wide>
          <PropertyForm
            customers={customers}
            initial={detail}
            onSubmit={saveEdit}
            onClose={() => setShowEdit(false)}
            busy={busy}
            error={formError}
          />
        </Modal>
      ) : null}

      {confirmArchive && detail ? (
        <ConfirmDialog
          title={detail.status === "ACTIVE" ? `Archive ${detail.name} (${detail.code})?` : `Restore ${detail.name} (${detail.code})?`}
          message={
            detail.status === "ACTIVE"
              ? "The property will be hidden from operational lists but can be restored at any time. Its owner and history are kept."
              : "The property becomes active again and can be used in work orders."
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
