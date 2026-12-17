import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { ConfirmDialog, ErrorBanner, Field, Modal, Spinner } from "../components/ui";

interface Permission {
  id: string;
  code: string;
  module: string;
  description: string;
}
interface RoleRow {
  id: string;
  code: string;
  name: string;
  description: string | null;
  isSystem: boolean;
  userCount: number;
  permissions: string[];
}

export default function RolesPage() {
  const { hasPermission } = useAuth();
  const [roles, setRoles] = useState<RoleRow[] | null>(null);
  const [permissions, setPermissions] = useState<Permission[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [editTarget, setEditTarget] = useState<RoleRow | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<RoleRow | null>(null);
  const [busy, setBusy] = useState(false);

  const canCreate = hasPermission("roles.create");
  const canUpdate = hasPermission("roles.update");
  const canDelete = hasPermission("roles.delete");

  const load = useCallback(async () => {
    try {
      const r = await api<{ items: RoleRow[] }>("/api/roles");
      setRoles(r.items);
      const p = await api<Permission[]>("/api/roles/permissions");
      setPermissions(p);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const removeRole = async () => {
    if (!deleteTarget) return;
    setBusy(true);
    try {
      await api(`/api/roles/${deleteTarget.id}`, { method: "DELETE" });
      setDeleteTarget(null);
      load();
    } catch (e) {
      setError((e as Error).message);
      setDeleteTarget(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-slate-800">Roles & Permissions</h1>
          <p className="text-sm text-slate-500">Role-based access control. Permissions are enforced server-side on every request.</p>
        </div>
        {canCreate ? (
          <button className="btn-primary" onClick={() => { setError(null); setShowNew(true); }}>
            + New role
          </button>
        ) : null}
      </div>

      <ErrorBanner error={error} />

      {!roles ? (
        <Spinner />
      ) : (
        <div className="card overflow-hidden">
          <table className="w-full">
            <thead className="bg-slate-50">
              <tr>
                <th className="table-th">Code</th>
                <th className="table-th">Name</th>
                <th className="table-th">Users</th>
                <th className="table-th">Permissions</th>
                <th className="table-th text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {roles.map((r) => (
                <tr key={r.id} className="hover:bg-slate-50">
                  <td className="table-td font-mono text-xs font-medium text-slate-600">
                    {r.code}
                    {r.isSystem ? <span className="badge ml-2 bg-slate-100 text-slate-500">system</span> : null}
                  </td>
                  <td className="table-td">
                    <div className="font-medium text-slate-700">{r.name}</div>
                    {r.description ? <div className="text-xs text-slate-400">{r.description}</div> : null}
                  </td>
                  <td className="table-td">{r.userCount}</td>
                  <td className="table-td">
                    <span className="badge bg-blue-50 text-blue-700">{r.permissions.length} permissions</span>
                  </td>
                  <td className="table-td text-right">
                    <div className="flex justify-end gap-1">
                      {canUpdate && r.code !== "SUPER_ADMIN" ? (
                        <button className="btn-secondary !px-2.5 !py-1 text-xs" onClick={() => { setError(null); setEditTarget(r); }}>
                          Edit
                        </button>
                      ) : null}
                      {canDelete && !r.isSystem ? (
                        <button className="btn-danger !px-2.5 !py-1 text-xs" onClick={() => setDeleteTarget(r)}>
                          Delete
                        </button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {showNew || editTarget ? (
        <RoleEditor
          role={editTarget}
          permissions={permissions}
          onClose={() => {
            setShowNew(false);
            setEditTarget(null);
          }}
          onSaved={() => {
            setShowNew(false);
            setEditTarget(null);
            load();
          }}
        />
      ) : null}

      {deleteTarget ? (
        <ConfirmDialog
          title={`Delete role ${deleteTarget.code}?`}
          message="This is only possible when no user is assigned to the role."
          confirmLabel="Delete role"
          danger
          onConfirm={removeRole}
          onCancel={() => setDeleteTarget(null)}
          busy={busy}
        />
      ) : null}
    </div>
  );
}

function RoleEditor({
  role,
  permissions,
  onClose,
  onSaved,
}: {
  role: RoleRow | null;
  permissions: Permission[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [code, setCode] = useState(role?.code ?? "");
  const [name, setName] = useState(role?.name ?? "");
  const [description, setDescription] = useState(role?.description ?? "");
  const [selected, setSelected] = useState<string[]>(role?.permissions ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const byModule = permissions.reduce<Record<string, Permission[]>>((acc, p) => {
    (acc[p.module] ??= []).push(p);
    return acc;
  }, {});

  const toggle = (c: string) => setSelected((s) => (s.includes(c) ? s.filter((x) => x !== c) : [...s, c]));
  const toggleModule = (module: string, on: boolean) => {
    const codes = byModule[module].map((p) => p.code);
    setSelected((s) => (on ? [...new Set([...s, ...codes])] : s.filter((c) => !codes.includes(c))));
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (role) {
        await api(`/api/roles/${role.id}`, {
          method: "PATCH",
          body: JSON.stringify({ name, description, permissionCodes: selected }),
        });
      } else {
        await api("/api/roles", {
          method: "POST",
          body: JSON.stringify({ code, name, description, permissionCodes: selected }),
        });
      }
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={role ? `Edit role ${role.code}` : "New role"} onClose={onClose} wide>
      <form onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-2 gap-4">
          <Field label="Code" hint="UPPERCASE, e.g. DISPATCHER">
            <input className="input font-mono" required disabled={Boolean(role)} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} />
          </Field>
          <Field label="Name">
            <input className="input" required value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
        </div>
        <Field label="Description">
          <input className="input" value={description ?? ""} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <div>
          <span className="label">Permissions</span>
          <div className="grid grid-cols-2 gap-3 rounded-md border border-slate-200 p-3">
            {Object.entries(byModule).map(([module, perms]) => {
              const allOn = perms.every((p) => selected.includes(p.code));
              return (
                <div key={module} className="rounded border border-slate-100 p-2">
                  <label className="mb-1 flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-slate-500">
                    {module}
                    <button
                      type="button"
                      className="text-[11px] font-normal text-blue-700 underline"
                      onClick={() => toggleModule(module, !allOn)}
                    >
                      {allOn ? "none" : "all"}
                    </button>
                  </label>
                  <div className="space-y-1">
                    {perms.map((p) => (
                      <label key={p.code} className="flex items-center gap-2 text-xs" title={p.description}>
                        <input type="checkbox" checked={selected.includes(p.code)} onChange={() => toggle(p.code)} />
                        <span className="font-mono">{p.code}</span>
                      </label>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
        <ErrorBanner error={error} />
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={busy}>
            {busy ? "Saving…" : role ? "Save role" : "Create role"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
