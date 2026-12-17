import { useState, type FormEvent } from "react";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ErrorBanner, Field, Modal, Pagination, Spinner, SuccessBanner } from "../../components/ui";
import { Chip, EmptyRow, PageHeader, humanize, useCatalog, useList } from "../../components/master";

type Status = "ACTIVE" | "INACTIVE";
type ItemType = "SPARE_PART" | "CONSUMABLE" | "EQUIPMENT" | "TOOL" | "OTHER";

const ITEM_TYPES: ItemType[] = ["SPARE_PART", "CONSUMABLE", "EQUIPMENT", "TOOL", "OTHER"];

interface CategoryRef {
  id: string;
  code: string;
  nameEn: string;
}

interface UomRef {
  id: string;
  code: string;
  nameEn: string;
}

interface SupplierRef {
  id: string;
  code: string;
  name: string;
}

interface ItemRow {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string | null;
  itemType: ItemType;
  description: string | null;
  minStockLevel: number;
  reorderLevel: number;
  status: Status;
  category: CategoryRef | null;
  uom: UomRef | null;
  preferredSupplier: SupplierRef | null;
}

interface ItemPayload {
  code: string;
  nameEn: string;
  nameAr: string | null;
  categoryId: string;
  uomId: string;
  itemType: ItemType;
  description: string | null;
  minStockLevel: number;
  reorderLevel: number;
  preferredSupplierId: string | null;
  status: Status;
}

function ItemForm({
  categories,
  uoms,
  suppliers,
  canSeeSuppliers,
  initial,
  onSubmit,
  onClose,
  busy,
  error,
}: {
  categories: CategoryRef[];
  uoms: UomRef[];
  suppliers: SupplierRef[];
  canSeeSuppliers: boolean;
  initial?: ItemRow | null;
  onSubmit: (data: ItemPayload) => void;
  onClose: () => void;
  busy: boolean;
  error: string | null;
}) {
  const [code, setCode] = useState(initial?.code ?? "");
  const [nameEn, setNameEn] = useState(initial?.nameEn ?? "");
  const [nameAr, setNameAr] = useState(initial?.nameAr ?? "");
  const [categoryId, setCategoryId] = useState(initial?.category?.id ?? "");
  const [uomId, setUomId] = useState(initial?.uom?.id ?? "");
  const [itemType, setItemType] = useState<ItemType>(initial?.itemType ?? "SPARE_PART");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [minStockLevel, setMinStockLevel] = useState(String(initial?.minStockLevel ?? 0));
  const [reorderLevel, setReorderLevel] = useState(String(initial?.reorderLevel ?? 0));
  const [preferredSupplierId, setPreferredSupplierId] = useState(initial?.preferredSupplier?.id ?? "");
  const [status, setStatus] = useState<Status>(initial?.status ?? "ACTIVE");

  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onSubmit({
          code: code.trim(),
          nameEn: nameEn.trim(),
          nameAr: nameAr.trim() || null,
          categoryId,
          uomId,
          itemType,
          description: description.trim() || null,
          minStockLevel: minStockLevel.trim() ? Number(minStockLevel) : 0,
          reorderLevel: reorderLevel.trim() ? Number(reorderLevel) : 0,
          preferredSupplierId: preferredSupplierId || null,
          status,
        });
      }}
      className="space-y-4"
    >
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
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
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Field label="Category">
          <select className="input" required value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            <option value="">Select a category…</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.nameEn} ({c.code})
              </option>
            ))}
          </select>
        </Field>
        <Field label="Unit of measure">
          <select className="input" required value={uomId} onChange={(e) => setUomId(e.target.value)}>
            <option value="">Select a unit…</option>
            {uoms.map((u) => (
              <option key={u.id} value={u.id}>
                {u.nameEn} ({u.code})
              </option>
            ))}
          </select>
        </Field>
        <Field label="Item type">
          <select className="input" required value={itemType} onChange={(e) => setItemType(e.target.value as ItemType)}>
            {ITEM_TYPES.map((t) => (
              <option key={t} value={t}>
                {humanize(t)}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <Field label="Description">
        <textarea className="input" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Field label="Min stock level">
          <input className="input" type="number" min={0} value={minStockLevel} onChange={(e) => setMinStockLevel(e.target.value)} />
        </Field>
        <Field label="Reorder level">
          <input className="input" type="number" min={0} value={reorderLevel} onChange={(e) => setReorderLevel(e.target.value)} />
        </Field>
        <Field label="Status">
          <select className="input" value={status} onChange={(e) => setStatus(e.target.value as Status)}>
            <option value="ACTIVE">Active</option>
            <option value="INACTIVE">Inactive</option>
          </select>
        </Field>
      </div>
      {canSeeSuppliers ? (
        <Field label="Preferred supplier">
          <select className="input" value={preferredSupplierId} onChange={(e) => setPreferredSupplierId(e.target.value)}>
            <option value="">None</option>
            {suppliers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.code})
              </option>
            ))}
          </select>
        </Field>
      ) : null}
      <ErrorBanner error={error} />
      <div className="flex justify-end gap-2 pt-2">
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? "Saving…" : initial ? "Save changes" : "Create item"}
        </button>
      </div>
    </form>
  );
}

export default function InventoryItemsPage() {
  const { hasPermission } = useAuth();
  const list = useList<ItemRow>("/api/inventory");
  const categories = useCatalog<CategoryRef>("/api/inventory/categories");
  const uoms = useCatalog<UomRef>("/api/inventory/uoms");
  const canSeeSuppliers = hasPermission("suppliers.read");
  // The supplier catalog is only fetched/used when the viewer may read suppliers;
  // useCatalog swallows 403s as an empty list.
  const suppliers = useCatalog<SupplierRef>("/api/suppliers?limit=100");

  const [showNew, setShowNew] = useState(false);
  const [editTarget, setEditTarget] = useState<ItemRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const canRead = hasPermission("inventory.master.read");
  const canManage = hasPermission("inventory.master.manage");

  const setFilter = (key: string, value: string) => list.setFilters({ ...list.filters, [key]: value });

  const create = async (payload: ItemPayload) => {
    setBusy(true);
    setActionError(null);
    try {
      const body = { ...payload, preferredSupplierId: canSeeSuppliers ? payload.preferredSupplierId : undefined };
      await api("/api/inventory", { method: "POST", body: JSON.stringify(body) });
      setShowNew(false);
      setNotice(`Item ${payload.code} created.`);
      list.reload();
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const saveEdit = async (payload: ItemPayload) => {
    if (!editTarget) return;
    setBusy(true);
    setActionError(null);
    try {
      const body = {
        ...payload,
        code: payload.code === editTarget.code ? undefined : payload.code,
        preferredSupplierId: canSeeSuppliers ? payload.preferredSupplierId : undefined,
      };
      await api(`/api/inventory/${editTarget.id}`, { method: "PATCH", body: JSON.stringify(body) });
      setEditTarget(null);
      setNotice(`Item ${payload.code} updated.`);
      list.reload();
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!canRead) {
    return (
      <div>
        <PageHeader title="Inventory items" subtitle="Master list of spare parts and consumables." />
        <ErrorBanner error="You do not have permission to view inventory items." />
      </div>
    );
  }

  return (
    <div>
      <PageHeader title="Inventory items" subtitle="Master list of spare parts, consumables, equipment and tools.">
        {canManage ? (
          <button
            className="btn-primary"
            onClick={() => {
              setActionError(null);
              setShowNew(true);
            }}
          >
            + New item
          </button>
        ) : null}
      </PageHeader>

      <p className="mb-4 text-xs text-slate-400">Master data only — stock quantities and movements arrive in a later phase.</p>

      {notice ? <SuccessBanner>{notice}</SuccessBanner> : null}
      <ErrorBanner error={list.error} />
      <ErrorBanner error={actionError} />

      <div className="card overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-4 py-3">
          <input
            className="input max-w-xs"
            placeholder="Search code or name…"
            value={list.q}
            onChange={(e) => list.setQ(e.target.value)}
          />
          <select className="input max-w-44" value={list.filters.categoryId ?? ""} onChange={(e) => setFilter("categoryId", e.target.value)}>
            <option value="">All categories</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.nameEn}
              </option>
            ))}
          </select>
          <select className="input max-w-40" value={list.filters.itemType ?? ""} onChange={(e) => setFilter("itemType", e.target.value)}>
            <option value="">All types</option>
            {ITEM_TYPES.map((t) => (
              <option key={t} value={t}>
                {humanize(t)}
              </option>
            ))}
          </select>
          <select className="input max-w-40" value={list.filters.status ?? ""} onChange={(e) => setFilter("status", e.target.value)}>
            <option value="">All statuses</option>
            <option value="ACTIVE">Active</option>
            <option value="INACTIVE">Inactive</option>
          </select>
          <span className="ml-auto text-xs text-slate-400">{list.data?.total ?? 0} items</span>
        </div>
        {!list.data ? (
          <Spinner />
        ) : (
          <table className="w-full">
            <thead className="bg-slate-50">
              <tr>
                <th className="table-th">Code</th>
                <th className="table-th">Name</th>
                <th className="table-th">Type</th>
                <th className="table-th">Category</th>
                <th className="table-th">UOM</th>
                <th className="table-th">Min stock</th>
                <th className="table-th">Reorder</th>
                <th className="table-th">Preferred supplier</th>
                <th className="table-th">Status</th>
                <th className="table-th text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {list.data.items.map((it) => (
                <tr key={it.id} className="hover:bg-slate-50">
                  <td className="table-td font-mono text-xs font-medium text-slate-700">{it.code}</td>
                  <td className="table-td">
                    <div className="font-medium text-slate-700">{it.nameEn}</div>
                    {it.nameAr ? (
                      <div className="text-xs text-slate-400" dir="rtl">
                        {it.nameAr}
                      </div>
                    ) : null}
                  </td>
                  <td className="table-td text-slate-500">{humanize(it.itemType)}</td>
                  <td className="table-td text-slate-500">{it.category?.nameEn ?? "—"}</td>
                  <td className="table-td font-mono text-xs text-slate-500">{it.uom?.code ?? "—"}</td>
                  <td className="table-td text-slate-500">{it.minStockLevel}</td>
                  <td className="table-td text-slate-500">{it.reorderLevel}</td>
                  <td className="table-td text-slate-500">{it.preferredSupplier?.name ?? "—"}</td>
                  <td className="table-td">
                    <Chip value={it.status} />
                  </td>
                  <td className="table-td text-right">
                    {canManage ? (
                      <button
                        className="btn-secondary !px-2.5 !py-1 text-xs"
                        onClick={() => {
                          setActionError(null);
                          setEditTarget(it);
                        }}
                      >
                        Edit
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
              {list.data.items.length === 0 ? <EmptyRow colSpan={10} label="No inventory items found" /> : null}
            </tbody>
          </table>
        )}
        {list.data ? (
          <Pagination page={list.data.page} limit={list.data.limit} total={list.data.total} onPageChange={list.setPage} />
        ) : null}
      </div>

      {showNew ? (
        <Modal title="New inventory item" onClose={() => setShowNew(false)} wide>
          <ItemForm
            categories={categories}
            uoms={uoms}
            suppliers={suppliers}
            canSeeSuppliers={canSeeSuppliers}
            onSubmit={create}
            onClose={() => setShowNew(false)}
            busy={busy}
            error={actionError}
          />
        </Modal>
      ) : null}
      {editTarget ? (
        <Modal title={`Edit ${editTarget.nameEn}`} onClose={() => setEditTarget(null)} wide>
          <ItemForm
            categories={categories}
            uoms={uoms}
            suppliers={suppliers}
            canSeeSuppliers={canSeeSuppliers}
            initial={editTarget}
            onSubmit={saveEdit}
            onClose={() => setEditTarget(null)}
            busy={busy}
            error={actionError}
          />
        </Modal>
      ) : null}
    </div>
  );
}
