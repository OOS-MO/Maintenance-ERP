import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ConfirmDialog, ErrorBanner, Field, Modal, Spinner, SuccessBanner } from "../../components/ui";
import { EmptyRow, PageHeader } from "../../components/master";

interface CategoryRow {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string | null;
  description: string | null;
  itemCount: number;
}

interface CategoryPayload {
  code: string;
  nameEn: string;
  nameAr: string | null;
  description: string | null;
}

function CategoryForm({
  initial,
  onSubmit,
  onClose,
  busy,
  error,
}: {
  initial?: CategoryRow | null;
  onSubmit: (data: CategoryPayload) => void;
  onClose: () => void;
  busy: boolean;
  error: string | null;
}) {
  const [code, setCode] = useState(initial?.code ?? "");
  const [nameEn, setNameEn] = useState(initial?.nameEn ?? "");
  const [nameAr, setNameAr] = useState(initial?.nameAr ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");

  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onSubmit({
          code: code.trim(),
          nameEn: nameEn.trim(),
          nameAr: nameAr.trim() || null,
          description: description.trim() || null,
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
      <Field label="Description">
        <textarea className="input" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      <ErrorBanner error={error} />
      <div className="flex justify-end gap-2 pt-2">
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? "Saving…" : initial ? "Save changes" : "Create item category"}
        </button>
      </div>
    </form>
  );
}

export default function ItemCategoriesPage() {
  const { hasPermission } = useAuth();
  const [items, setItems] = useState<CategoryRow[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [editTarget, setEditTarget] = useState<CategoryRow | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<CategoryRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const canRead = hasPermission("inventory.master.read");
  const canManage = hasPermission("inventory.master.manage");

  const reload = useCallback(async () => {
    try {
      const res = await api<{ items: CategoryRow[] }>("/api/inventory/categories");
      setItems(res.items ?? []);
      setListError(null);
    } catch (e) {
      setListError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    if (canRead) void reload();
  }, [reload, canRead]);

  const create = async (payload: CategoryPayload) => {
    setBusy(true);
    setActionError(null);
    try {
      await api("/api/inventory/categories", { method: "POST", body: JSON.stringify(payload) });
      setShowNew(false);
      setNotice(`Item category ${payload.code} created.`);
      reload();
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const saveEdit = async (payload: CategoryPayload) => {
    if (!editTarget) return;
    setBusy(true);
    setActionError(null);
    try {
      await api(`/api/inventory/categories/${editTarget.id}`, {
        method: "PATCH",
        body: JSON.stringify({ ...payload, code: payload.code === editTarget.code ? undefined : payload.code }),
      });
      setEditTarget(null);
      setNotice(`Item category ${payload.code} updated.`);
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
      await api(`/api/inventory/categories/${deleteTarget.id}`, { method: "DELETE" });
      setDeleteTarget(null);
      setNotice(`Item category ${deleteTarget.code} deleted.`);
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
        <PageHeader title="Item categories" subtitle="Group inventory items into categories." />
        <ErrorBanner error="You do not have permission to view item categories." />
      </div>
    );
  }

  return (
    <div>
      <PageHeader title="Item categories" subtitle="Group inventory items into categories.">
        {canManage ? (
          <button
            className="btn-primary"
            onClick={() => {
              setActionError(null);
              setShowNew(true);
            }}
          >
            + New item category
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
                <th className="table-th">Description</th>
                <th className="table-th">Items</th>
                <th className="table-th text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((c) => (
                <tr key={c.id} className="hover:bg-slate-50">
                  <td className="table-td font-mono text-xs font-medium text-slate-700">{c.code}</td>
                  <td className="table-td font-medium text-slate-700">{c.nameEn}</td>
                  <td className="table-td text-slate-500" dir="rtl">
                    {c.nameAr ?? "—"}
                  </td>
                  <td className="table-td max-w-xs truncate text-slate-500">{c.description ?? "—"}</td>
                  <td className="table-td text-slate-500">{c.itemCount}</td>
                  <td className="table-td text-right">
                    {canManage ? (
                      <div className="flex justify-end gap-1">
                        <button
                          className="btn-secondary !px-2.5 !py-1 text-xs"
                          onClick={() => {
                            setActionError(null);
                            setEditTarget(c);
                          }}
                        >
                          Edit
                        </button>
                        <button className="btn-danger !px-2.5 !py-1 text-xs" onClick={() => setDeleteTarget(c)}>
                          Delete
                        </button>
                      </div>
                    ) : null}
                  </td>
                </tr>
              ))}
              {items.length === 0 ? <EmptyRow colSpan={6} label="No item categories yet" /> : null}
            </tbody>
          </table>
        )}
      </div>

      {showNew ? (
        <Modal title="New item category" onClose={() => setShowNew(false)}>
          <CategoryForm onSubmit={create} onClose={() => setShowNew(false)} busy={busy} error={actionError} />
        </Modal>
      ) : null}
      {editTarget ? (
        <Modal title={`Edit ${editTarget.nameEn}`} onClose={() => setEditTarget(null)}>
          <CategoryForm initial={editTarget} onSubmit={saveEdit} onClose={() => setEditTarget(null)} busy={busy} error={actionError} />
        </Modal>
      ) : null}
      {deleteTarget ? (
        <ConfirmDialog
          title={`Delete ${deleteTarget.nameEn}?`}
          message={`The item category ${deleteTarget.code} will be permanently removed. Categories that still contain items cannot be deleted.`}
          confirmLabel="Delete category"
          danger
          onConfirm={remove}
          onCancel={() => setDeleteTarget(null)}
          busy={busy}
        />
      ) : null}
    </div>
  );
}
