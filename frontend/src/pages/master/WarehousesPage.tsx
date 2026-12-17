import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ErrorBanner, Field, Modal, Spinner, SuccessBanner } from "../../components/ui";
import { Chip, EmptyRow, PageHeader } from "../../components/master";

interface WarehouseRow {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string | null;
  address: string | null;
  isMain: boolean;
  isActive: boolean;
  notes: string | null;
}

interface WarehousePayload {
  code: string;
  nameEn: string;
  nameAr: string | null;
  address: string | null;
  isMain: boolean;
  isActive: boolean;
  notes: string | null;
}

function WarehouseForm({
  initial,
  onSubmit,
  onClose,
  busy,
  error,
}: {
  initial?: WarehouseRow | null;
  onSubmit: (data: WarehousePayload) => void;
  onClose: () => void;
  busy: boolean;
  error: string | null;
}) {
  const [code, setCode] = useState(initial?.code ?? "");
  const [nameEn, setNameEn] = useState(initial?.nameEn ?? "");
  const [nameAr, setNameAr] = useState(initial?.nameAr ?? "");
  const [address, setAddress] = useState(initial?.address ?? "");
  const [isMain, setIsMain] = useState(initial?.isMain ?? false);
  const [isActive, setIsActive] = useState(initial?.isActive ?? true);
  const [notes, setNotes] = useState(initial?.notes ?? "");

  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onSubmit({
          code: code.trim(),
          nameEn: nameEn.trim(),
          nameAr: nameAr.trim() || null,
          address: address.trim() || null,
          isMain,
          isActive,
          notes: notes.trim() || null,
        });
      }}
      className="space-y-4"
    >
      <Field label="Code" hint="Uppercase letters, digits and underscores.">
        <input
          className="input font-mono uppercase"
          required
          pattern="[A-Z0-9_]+"
          disabled={Boolean(initial)}
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase())}
        />
      </Field>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="English name">
          <input className="input" required value={nameEn} onChange={(e) => setNameEn(e.target.value)} />
        </Field>
        <Field label="Arabic name">
          <input className="input" dir="rtl" value={nameAr} onChange={(e) => setNameAr(e.target.value)} />
        </Field>
      </div>
      <Field label="Address">
        <input className="input" value={address} onChange={(e) => setAddress(e.target.value)} />
      </Field>
      <Field label="Notes">
        <textarea className="input" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
      <div className="space-y-1.5 rounded-md border border-slate-200 p-3">
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={isMain} onChange={(e) => setIsMain(e.target.checked)} />
          Main warehouse <span className="text-xs text-slate-400">(default for stock operations)</span>
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} />
          Active
        </label>
      </div>
      <ErrorBanner error={error} />
      <div className="flex justify-end gap-2 pt-2">
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? "Saving…" : initial ? "Save changes" : "Create warehouse"}
        </button>
      </div>
    </form>
  );
}

export default function WarehousesPage() {
  const { hasPermission } = useAuth();
  const [items, setItems] = useState<WarehouseRow[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [editTarget, setEditTarget] = useState<WarehouseRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const canRead = hasPermission("inventory.master.read");
  const canManage = hasPermission("inventory.master.manage");

  const reload = useCallback(async () => {
    try {
      const res = await api<{ items: WarehouseRow[] }>("/api/inventory/warehouses");
      setItems(res.items ?? []);
      setListError(null);
    } catch (e) {
      setListError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    if (canRead) void reload();
  }, [reload, canRead]);

  const create = async (payload: WarehousePayload) => {
    setBusy(true);
    setActionError(null);
    try {
      await api("/api/inventory/warehouses", { method: "POST", body: JSON.stringify(payload) });
      setShowNew(false);
      setNotice(`Warehouse ${payload.code} created.`);
      reload();
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const saveEdit = async (payload: WarehousePayload) => {
    if (!editTarget) return;
    setBusy(true);
    setActionError(null);
    try {
      await api(`/api/inventory/warehouses/${editTarget.id}`, {
        method: "PATCH",
        body: JSON.stringify({ ...payload, code: payload.code === editTarget.code ? undefined : payload.code }),
      });
      setEditTarget(null);
      setNotice(`Warehouse ${payload.code} updated.`);
      reload();
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!canRead) {
    return (
      <div>
        <PageHeader title="Warehouses" subtitle="Physical storage locations for inventory." />
        <ErrorBanner error="You do not have permission to view warehouses." />
      </div>
    );
  }

  return (
    <div>
      <PageHeader title="Warehouses" subtitle="Physical storage locations for inventory.">
        {canManage ? (
          <button
            className="btn-primary"
            onClick={() => {
              setActionError(null);
              setShowNew(true);
            }}
          >
            + New warehouse
          </button>
        ) : null}
      </PageHeader>

      <p className="mb-4 text-xs text-slate-400">
        Stock operations (receipts, issues, transfers) arrive in a later phase — this page manages warehouse master data only.
      </p>

      {notice ? <SuccessBanner>{notice}</SuccessBanner> : null}
      <ErrorBanner error={listError} />
      <ErrorBanner error={actionError} />

      <div className="card overflow-hidden">
        {!items ? (
          <Spinner />
        ) : (
          <table className="w-full">
            <thead className="bg-slate-50">
              <tr>
                <th className="table-th">Code</th>
                <th className="table-th">English name</th>
                <th className="table-th">Arabic name</th>
                <th className="table-th">Address</th>
                <th className="table-th">Main</th>
                <th className="table-th">Status</th>
                <th className="table-th text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((w) => (
                <tr key={w.id} className="hover:bg-slate-50">
                  <td className="table-td font-mono text-xs font-medium text-slate-700">{w.code}</td>
                  <td className="table-td font-medium text-slate-700">{w.nameEn}</td>
                  <td className="table-td text-slate-500" dir="rtl">
                    {w.nameAr ?? "—"}
                  </td>
                  <td className="table-td max-w-xs truncate text-slate-500">{w.address ?? "—"}</td>
                  <td className="table-td">
                    {w.isMain ? <span className="badge bg-blue-50 text-blue-700">Main</span> : <span className="text-xs text-slate-400">—</span>}
                  </td>
                  <td className="table-td">
                    <Chip value={w.isActive ? "ACTIVE" : "INACTIVE"} />
                  </td>
                  <td className="table-td text-right">
                    {canManage ? (
                      <button
                        className="btn-secondary !px-2.5 !py-1 text-xs"
                        onClick={() => {
                          setActionError(null);
                          setEditTarget(w);
                        }}
                      >
                        Edit
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
              {items.length === 0 ? <EmptyRow colSpan={7} label="No warehouses yet" /> : null}
            </tbody>
          </table>
        )}
      </div>

      {showNew ? (
        <Modal title="New warehouse" onClose={() => setShowNew(false)}>
          <WarehouseForm onSubmit={create} onClose={() => setShowNew(false)} busy={busy} error={actionError} />
        </Modal>
      ) : null}
      {editTarget ? (
        <Modal title={`Edit ${editTarget.nameEn}`} onClose={() => setEditTarget(null)}>
          <WarehouseForm initial={editTarget} onSubmit={saveEdit} onClose={() => setEditTarget(null)} busy={busy} error={actionError} />
        </Modal>
      ) : null}
    </div>
  );
}
