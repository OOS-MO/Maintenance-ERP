import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ConfirmDialog, ErrorBanner, Field, Modal, Spinner, SuccessBanner } from "../../components/ui";
import { Chip, EmptyRow, PageHeader } from "../../components/master";

type Status = "ACTIVE" | "INACTIVE";

interface CategoryRow {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string | null;
  description: string | null;
  status: Status;
  sortOrder: number | null;
  serviceCount: number;
}

interface CategoryPayload {
  code: string;
  nameEn: string;
  nameAr: string | null;
  description: string | null;
  sortOrder: number | null;
  status: Status;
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
  const [sortOrder, setSortOrder] = useState(initial?.sortOrder != null ? String(initial.sortOrder) : "");
  const [status, setStatus] = useState<Status>(initial?.status ?? "ACTIVE");

  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onSubmit({
          code: code.trim(),
          nameEn: nameEn.trim(),
          nameAr: nameAr.trim() || null,
          description: description.trim() || null,
          sortOrder: sortOrder.trim() ? Number(sortOrder) : null,
          status,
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
      <div className="grid grid-cols-2 gap-4">
        <Field label="Sort order">
          <input className="input" type="number" value={sortOrder} onChange={(e) => setSortOrder(e.target.value)} />
        </Field>
        <Field label="Status">
          <select className="input" value={status} onChange={(e) => setStatus(e.target.value as Status)}>
            <option value="ACTIVE">Active</option>
            <option value="INACTIVE">Inactive</option>
          </select>
        </Field>
      </div>
      <ErrorBanner error={error} />
      <div className="flex justify-end gap-2 pt-2">
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? "Saving…" : initial ? "Save changes" : "Create category"}
        </button>
      </div>
    </form>
  );
}

export default function ServiceCategoriesPage() {
  const { hasPermission } = useAuth();
  const [items, setItems] = useState<CategoryRow[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [editTarget, setEditTarget] = useState<CategoryRow | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<CategoryRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const canRead = hasPermission("services.read");
  const canManage = hasPermission("services.manage");

  const reload = useCallback(async () => {
    try {
      const res = await api<{ items: CategoryRow[] }>("/api/services/categories");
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
      await api("/api/services/categories", { method: "POST", body: JSON.stringify(payload) });
      setShowNew(false);
      setNotice(`Category ${payload.code} created.`);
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
      await api(`/api/services/categories/${editTarget.id}`, {
        method: "PATCH",
        body: JSON.stringify({ ...payload, code: payload.code === editTarget.code ? undefined : payload.code }),
      });
      setEditTarget(null);
      setNotice(`Category ${payload.code} updated.`);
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
      await api(`/api/services/categories/${deleteTarget.id}`, { method: "DELETE" });
      setDeleteTarget(null);
      setNotice(`Category ${deleteTarget.code} deleted.`);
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
        <PageHeader title="Service categories" subtitle="Group the service catalog into categories." />
        <ErrorBanner error="You do not have permission to view service categories." />
      </div>
    );
  }

  return (
    <div>
      <PageHeader title="Service categories" subtitle="Group the service catalog into categories.">
        <div className="flex items-center gap-3">
          <Link to="/services" className="text-sm text-blue-700 underline">
            View service catalog
          </Link>
          {canManage ? (
            <button
              className="btn-primary"
              onClick={() => {
                setActionError(null);
                setShowNew(true);
              }}
            >
              + New category
            </button>
          ) : null}
        </div>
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
                <th className="table-th">Sort order</th>
                <th className="table-th">Services</th>
                <th className="table-th">Status</th>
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
                  <td className="table-td text-slate-500">{c.sortOrder ?? "—"}</td>
                  <td className="table-td text-slate-500">{c.serviceCount}</td>
                  <td className="table-td">
                    <Chip value={c.status} />
                  </td>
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
              {items.length === 0 ? <EmptyRow colSpan={8} label="No service categories yet" /> : null}
            </tbody>
          </table>
        )}
      </div>

      {showNew ? (
        <Modal title="New service category" onClose={() => setShowNew(false)}>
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
          message={`The category ${deleteTarget.code} will be permanently removed. Categories that still contain services cannot be deleted.`}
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
