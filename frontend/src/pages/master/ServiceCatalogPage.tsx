import { useState, type FormEvent } from "react";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ConfirmDialog, ErrorBanner, Field, Modal, Pagination, Spinner, SuccessBanner } from "../../components/ui";
import { Chip, EmptyRow, PageHeader, useCatalog, useList } from "../../components/master";

type Status = "ACTIVE" | "INACTIVE";

interface CategoryRef {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string | null;
}

interface SkillRef {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string | null;
}

interface ServiceRow {
  id: string;
  code: string;
  categoryId: string;
  nameEn: string;
  nameAr: string | null;
  description: string | null;
  estimatedDurationMinutes: number | null;
  status: Status;
  category: CategoryRef | null;
  skillList: SkillRef[];
}

interface ServicePayload {
  code: string;
  categoryId: string;
  nameEn: string;
  nameAr: string | null;
  description: string | null;
  estimatedDurationMinutes: number | null;
  skillIds: string[];
  status: Status;
}

function ServiceForm({
  categories,
  skills,
  initial,
  onSubmit,
  onClose,
  busy,
  error,
}: {
  categories: CategoryRef[];
  skills: SkillRef[];
  initial?: ServiceRow | null;
  onSubmit: (data: ServicePayload) => void;
  onClose: () => void;
  busy: boolean;
  error: string | null;
}) {
  const [code, setCode] = useState(initial?.code ?? "");
  const [categoryId, setCategoryId] = useState(initial?.category?.id ?? "");
  const [nameEn, setNameEn] = useState(initial?.nameEn ?? "");
  const [nameAr, setNameAr] = useState(initial?.nameAr ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [duration, setDuration] = useState(initial?.estimatedDurationMinutes != null ? String(initial.estimatedDurationMinutes) : "");
  const [selectedSkills, setSelectedSkills] = useState<string[]>(initial?.skillList.map((s) => s.id) ?? []);
  const [status, setStatus] = useState<Status>(initial?.status ?? "ACTIVE");

  const toggleSkill = (id: string) =>
    setSelectedSkills((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onSubmit({
          code: code.trim(),
          categoryId,
          nameEn: nameEn.trim(),
          nameAr: nameAr.trim() || null,
          description: description.trim() || null,
          estimatedDurationMinutes: duration.trim() ? Number(duration) : null,
          skillIds: selectedSkills,
          status,
        });
      }}
      className="space-y-4"
    >
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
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
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="English name">
          <input className="input" required value={nameEn} onChange={(e) => setNameEn(e.target.value)} />
        </Field>
        <Field label="Arabic name">
          <input className="input" dir="rtl" value={nameAr} onChange={(e) => setNameAr(e.target.value)} />
        </Field>
      </div>
      <Field label="Description">
        <textarea className="input" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Estimated duration (minutes)">
          <input className="input" type="number" min={0} value={duration} onChange={(e) => setDuration(e.target.value)} />
        </Field>
        <Field label="Status">
          <select className="input" value={status} onChange={(e) => setStatus(e.target.value as Status)}>
            <option value="ACTIVE">Active</option>
            <option value="INACTIVE">Inactive</option>
          </select>
        </Field>
      </div>
      <div>
        <span className="label">Required skills</span>
        <div className="grid grid-cols-1 gap-1.5 rounded-md border border-slate-200 p-3 sm:grid-cols-2">
          {skills.map((s) => (
            <label key={s.id} className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={selectedSkills.includes(s.id)} onChange={() => toggleSkill(s.id)} />
              {s.nameEn} <span className="text-xs text-slate-400">({s.code})</span>
            </label>
          ))}
          {skills.length === 0 ? <span className="text-xs text-slate-400">No skills defined yet.</span> : null}
        </div>
      </div>
      <ErrorBanner error={error} />
      <div className="flex justify-end gap-2 pt-2">
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? "Saving…" : initial ? "Save changes" : "Create service"}
        </button>
      </div>
    </form>
  );
}

export default function ServiceCatalogPage() {
  const { hasPermission } = useAuth();
  const list = useList<ServiceRow>("/api/services");
  const categories = useCatalog<CategoryRef>("/api/services/categories");
  const skills = useCatalog<SkillRef>("/api/catalogs/skills");

  const [showNew, setShowNew] = useState(false);
  const [editTarget, setEditTarget] = useState<ServiceRow | null>(null);
  const [disableTarget, setDisableTarget] = useState<ServiceRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const canRead = hasPermission("services.read");
  const canManage = hasPermission("services.manage");

  const setFilter = (key: string, value: string) =>
    list.setFilters({ ...list.filters, [key]: value });

  const create = async (payload: ServicePayload) => {
    setBusy(true);
    setActionError(null);
    try {
      await api("/api/services", { method: "POST", body: JSON.stringify(payload) });
      setShowNew(false);
      setNotice(`Service ${payload.code} created.`);
      list.reload();
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const saveEdit = async (payload: ServicePayload) => {
    if (!editTarget) return;
    setBusy(true);
    setActionError(null);
    try {
      await api(`/api/services/${editTarget.id}`, {
        method: "PATCH",
        body: JSON.stringify({ ...payload, code: payload.code === editTarget.code ? undefined : payload.code }),
      });
      setEditTarget(null);
      setNotice(`Service ${payload.code} updated.`);
      list.reload();
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const enable = async (row: ServiceRow) => {
    setBusy(true);
    setActionError(null);
    try {
      await api(`/api/services/${row.id}/status`, { method: "POST", body: JSON.stringify({ status: "ACTIVE" }) });
      setNotice(`Service ${row.code} enabled.`);
      list.reload();
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const disable = async () => {
    if (!disableTarget) return;
    setBusy(true);
    setActionError(null);
    try {
      await api(`/api/services/${disableTarget.id}/status`, { method: "POST", body: JSON.stringify({ status: "INACTIVE" }) });
      setDisableTarget(null);
      setNotice(`Service ${disableTarget.code} disabled.`);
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
        <PageHeader title="Service catalog" subtitle="Master list of maintenance services." />
        <ErrorBanner error="You do not have permission to view the service catalog." />
      </div>
    );
  }

  return (
    <div>
      <PageHeader title="Service catalog" subtitle="Master list of maintenance services, grouped by category.">
        {canManage ? (
          <button
            className="btn-primary"
            onClick={() => {
              setActionError(null);
              setShowNew(true);
            }}
          >
            + New service
          </button>
        ) : null}
      </PageHeader>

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
          <select
            className="input max-w-44"
            value={list.filters.categoryId ?? ""}
            onChange={(e) => setFilter("categoryId", e.target.value)}
          >
            <option value="">All categories</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.nameEn}
              </option>
            ))}
          </select>
          <select className="input max-w-40" value={list.filters.status ?? ""} onChange={(e) => setFilter("status", e.target.value)}>
            <option value="">All statuses</option>
            <option value="ACTIVE">Active</option>
            <option value="INACTIVE">Inactive</option>
          </select>
          <select className="input max-w-48" value={list.filters.skillId ?? ""} onChange={(e) => setFilter("skillId", e.target.value)}>
            <option value="">All skills</option>
            {skills.map((s) => (
              <option key={s.id} value={s.id}>
                {s.nameEn}
              </option>
            ))}
          </select>
          <span className="ml-auto text-xs text-slate-400">{list.data?.total ?? 0} services</span>
        </div>
        {!list.data ? (
          <Spinner />
        ) : (
          <table className="w-full">
            <thead className="bg-slate-50">
              <tr>
                <th className="table-th">Code</th>
                <th className="table-th">Name</th>
                <th className="table-th">Category</th>
                <th className="table-th">Duration</th>
                <th className="table-th">Required skills</th>
                <th className="table-th">Status</th>
                <th className="table-th text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {list.data.items.map((s) => (
                <tr key={s.id} className="hover:bg-slate-50">
                  <td className="table-td font-mono text-xs font-medium text-slate-700">{s.code}</td>
                  <td className="table-td">
                    <div className="font-medium text-slate-700">{s.nameEn}</div>
                    {s.nameAr ? (
                      <div className="text-xs text-slate-400" dir="rtl">
                        {s.nameAr}
                      </div>
                    ) : null}
                  </td>
                  <td className="table-td text-slate-500">{s.category?.nameEn ?? "—"}</td>
                  <td className="table-td whitespace-nowrap text-slate-500">
                    {s.estimatedDurationMinutes != null ? `${s.estimatedDurationMinutes} min` : "—"}
                  </td>
                  <td className="table-td">
                    <div className="flex flex-wrap gap-1">
                      {s.skillList.map((sk) => (
                        <span key={sk.id} className="badge bg-blue-50 text-blue-700">
                          {sk.nameEn}
                        </span>
                      ))}
                      {s.skillList.length === 0 ? <span className="text-xs text-slate-400">—</span> : null}
                    </div>
                  </td>
                  <td className="table-td">
                    <Chip value={s.status} />
                  </td>
                  <td className="table-td text-right">
                    {canManage ? (
                      <div className="flex justify-end gap-1">
                        <button
                          className="btn-secondary !px-2.5 !py-1 text-xs"
                          onClick={() => {
                            setActionError(null);
                            setEditTarget(s);
                          }}
                        >
                          Edit
                        </button>
                        {s.status === "ACTIVE" ? (
                          <button className="btn-secondary !px-2.5 !py-1 text-xs" onClick={() => setDisableTarget(s)}>
                            Disable
                          </button>
                        ) : (
                          <button className="btn-secondary !px-2.5 !py-1 text-xs" onClick={() => enable(s)} disabled={busy}>
                            Enable
                          </button>
                        )}
                      </div>
                    ) : null}
                  </td>
                </tr>
              ))}
              {list.data.items.length === 0 ? <EmptyRow colSpan={7} label="No services found" /> : null}
            </tbody>
          </table>
        )}
        {list.data ? (
          <Pagination page={list.data.page} limit={list.data.limit} total={list.data.total} onPageChange={list.setPage} />
        ) : null}
      </div>

      {showNew ? (
        <Modal title="New service" onClose={() => setShowNew(false)} wide>
          <ServiceForm categories={categories} skills={skills} onSubmit={create} onClose={() => setShowNew(false)} busy={busy} error={actionError} />
        </Modal>
      ) : null}
      {editTarget ? (
        <Modal title={`Edit ${editTarget.nameEn}`} onClose={() => setEditTarget(null)} wide>
          <ServiceForm
            categories={categories}
            skills={skills}
            initial={editTarget}
            onSubmit={saveEdit}
            onClose={() => setEditTarget(null)}
            busy={busy}
            error={actionError}
          />
        </Modal>
      ) : null}
      {disableTarget ? (
        <ConfirmDialog
          title={`Disable ${disableTarget.nameEn}?`}
          message="The service will no longer be selectable for new work orders. Existing work orders keep their line items."
          confirmLabel="Disable service"
          danger
          onConfirm={disable}
          onCancel={() => setDisableTarget(null)}
          busy={busy}
        />
      ) : null}
    </div>
  );
}
