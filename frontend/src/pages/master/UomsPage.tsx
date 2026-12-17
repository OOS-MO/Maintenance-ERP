import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ConfirmDialog, ErrorBanner, Field, Modal, Spinner, SuccessBanner } from "../../components/ui";
import { EmptyRow, PageHeader } from "../../components/master";

interface UomRow {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string | null;
  itemCount: number;
}

interface UomPayload {
  code: string;
  nameEn: string;
  nameAr: string | null;
}

function UomForm({
  initial,
  onSubmit,
  onClose,
  busy,
  error,
}: {
  initial?: UomRow | null;
  onSubmit: (data: UomPayload) => void;
  onClose: () => void;
  busy: boolean;
  error: string | null;
}) {
  const [code, setCode] = useState(initial?.code ?? "");
  const [nameEn, setNameEn] = useState(initial?.nameEn ?? "");
  const [nameAr, setNameAr] = useState(initial?.nameAr ?? "");

  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onSubmit({
          code: code.trim(),
          nameEn: nameEn.trim(),
          nameAr: nameAr.trim() || null,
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
      <Field label="English name">
        <input className="input" required value={nameEn} onChange={(e) => setNameEn(e.target.value)} />
      </Field>
      <Field label="Arabic name">
        <input className="input" dir="rtl" value={nameAr} onChange={(e) => setNameAr(e.target.value)} />
      </Field>
      <ErrorBanner error={error} />
      <div className="flex justify-end gap-2 pt-2">
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? "Saving…" : initial ? "Save changes" : "Create unit"}
        </button>
      </div>
    </form>
  );
}

export default function UomsPage() {
  const { hasPermission } = useAuth();
  const [items, setItems] = useState<UomRow[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [editTarget, setEditTarget] = useState<UomRow | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<UomRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const canRead = hasPermission("inventory.master.read");
  const canManage = hasPermission("inventory.master.manage");

  const reload = useCallback(async () => {
    try {
      const res = await api<{ items: UomRow[] }>("/api/inventory/uoms");
      setItems(res.items ?? []);
      setListError(null);
    } catch (e) {
      setListError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    if (canRead) void reload();
  }, [reload, canRead]);

  const create = async (payload: UomPayload) => {
    setBusy(true);
    setActionError(null);
    try {
      await api("/api/inventory/uoms", { method: "POST", body: JSON.stringify(payload) });
      setShowNew(false);
      setNotice(`Unit ${payload.code} created.`);
      reload();
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const saveEdit = async (payload: UomPayload) => {
    if (!editTarget) return;
    setBusy(true);
    setActionError(null);
    try {
      await api(`/api/inventory/uoms/${editTarget.id}`, {
        method: "PATCH",
        body: JSON.stringify({ ...payload, code: payload.code === editTarget.code ? undefined : payload.code }),
      });
      setEditTarget(null);
      setNotice(`Unit ${payload.code} updated.`);
      reload();
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!deleteTarget) return;
    setBusy(true);
    setActionError(null);
    try {
      await api(`/api/inventory/uoms/${deleteTarget.id}`, { method: "DELETE" });
      setDeleteTarget(null);
      setNotice(`Unit ${deleteTarget.code} deleted.`);
      reload();
    } catch (e) {
      setActionError((e as Error).message);
      setDeleteTarget(null);
    } finally {
      setBusy(false);
    }
  };

  if (!canRead) {
    return (
      <div>
        <PageHeader title="Units of measure" subtitle="Units used for inventory item quantities." />
        <ErrorBanner error="You do not have permission to view units of measure." />
      </div>
    );
  }

  return (
    <div>
      <PageHeader title="Units of measure" subtitle="Units used for inventory item quantities.">
        {canManage ? (
          <button
            className="btn-primary"
            onClick={() => {
              setActionError(null);
              setShowNew(true);
            }}
          >
            + New unit
          </button>
        ) : null}
      </PageHeader>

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
                <th className="table-th">Items</th>
                <th className="table-th text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((u) => (
                <tr key={u.id} className="hover:bg-slate-50">
                  <td className="table-td font-mono text-xs font-medium text-slate-700">{u.code}</td>
                  <td className="table-td font-medium text-slate-700">{u.nameEn}</td>
                  <td className="table-td text-slate-500" dir="rtl">
                    {u.nameAr ?? "—"}
                  </td>
                  <td className="table-td text-slate-500">{u.itemCount}</td>
                  <td className="table-td text-right">
                    {canManage ? (
                      <div className="flex justify-end gap-1">
                        <button
                          className="btn-secondary !px-2.5 !py-1 text-xs"
                          onClick={() => {
                            setActionError(null);
                            setEditTarget(u);
                          }}
                        >
                          Edit
                        </button>
                        <button className="btn-danger !px-2.5 !py-1 text-xs" onClick={() => setDeleteTarget(u)}>
                          Delete
                        </button>
                      </div>
                    ) : null}
                  </td>
                </tr>
              ))}
              {items.length === 0 ? <EmptyRow colSpan={5} label="No units of measure yet" /> : null}
            </tbody>
          </table>
        )}
      </div>

      {showNew ? (
        <Modal title="New unit of measure" onClose={() => setShowNew(false)}>
          <UomForm onSubmit={create} onClose={() => setShowNew(false)} busy={busy} error={actionError} />
        </Modal>
      ) : null}
      {editTarget ? (
        <Modal title={`Edit ${editTarget.nameEn}`} onClose={() => setEditTarget(null)}>
          <UomForm initial={editTarget} onSubmit={saveEdit} onClose={() => setEditTarget(null)} busy={busy} error={actionError} />
        </Modal>
      ) : null}
      {deleteTarget ? (
        <ConfirmDialog
          title={`Delete ${deleteTarget.nameEn}?`}
          message={`The unit ${deleteTarget.code} will be permanently removed. Units that are still used by inventory items cannot be deleted.`}
          confirmLabel="Delete unit"
          danger
          onConfirm={remove}
          onCancel={() => setDeleteTarget(null)}
          busy={busy}
        />
      ) : null}
    </div>
  );
}
