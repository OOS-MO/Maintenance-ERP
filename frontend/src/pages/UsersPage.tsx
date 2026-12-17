import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { ConfirmDialog, ErrorBanner, Field, Modal, Pagination, Spinner, StatusBadge, SuccessBanner } from "../components/ui";

interface RoleRef {
  code: string;
  name: string;
}
interface UserRow {
  id: string;
  email: string;
  fullName: string;
  phone: string | null;
  isActive: boolean;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
  roles: RoleRef[];
}
interface PageData {
  items: UserRow[];
  total: number;
  page: number;
  limit: number;
}

const LIMIT = 10;

function UserForm({
  roles,
  initial,
  onSubmit,
  onClose,
  busy,
  error,
}: {
  roles: RoleRef[];
  initial?: UserRow | null;
  onSubmit: (data: { fullName: string; email: string; phone: string; roleCodes: string[]; isActive: boolean }) => void;
  onClose: () => void;
  busy: boolean;
  error: string | null;
}) {
  const [fullName, setFullName] = useState(initial?.fullName ?? "");
  const [email, setEmail] = useState(initial?.email ?? "");
  const [phone, setPhone] = useState(initial?.phone ?? "");
  const [selected, setSelected] = useState<string[]>(initial?.roles.map((r) => r.code) ?? []);
  const [isActive, setIsActive] = useState(initial?.isActive ?? true);

  const toggle = (code: string) => setSelected((s) => (s.includes(code) ? s.filter((c) => c !== code) : [...s, code]));

  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onSubmit({ fullName, email, phone, roleCodes: selected, isActive });
      }}
      className="space-y-4"
    >
      <Field label="Full name">
        <input className="input" required value={fullName} onChange={(e) => setFullName(e.target.value)} />
      </Field>
      <Field label="Email">
        <input className="input" type="email" required disabled={Boolean(initial)} value={email} onChange={(e) => setEmail(e.target.value)} />
      </Field>
      <Field label="Phone">
        <input className="input" value={phone} onChange={(e) => setPhone(e.target.value)} />
      </Field>
      <div>
        <span className="label">Roles</span>
        <div className="space-y-1.5 rounded-md border border-slate-200 p-3">
          {roles.map((r) => (
            <label key={r.code} className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={selected.includes(r.code)} onChange={() => toggle(r.code)} />
              {r.name} <span className="text-xs text-slate-400">({r.code})</span>
            </label>
          ))}
        </div>
      </div>
      {!initial ? null : (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} />
          Active
        </label>
      )}
      <ErrorBanner error={error} />
      <div className="flex justify-end gap-2 pt-2">
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? "Saving…" : initial ? "Save changes" : "Create user"}
        </button>
      </div>
    </form>
  );
}

export default function UsersPage() {
  const { hasPermission, user: me } = useAuth();
  const [data, setData] = useState<PageData | null>(null);
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [roles, setRoles] = useState<RoleRef[]>([]);
  const [showNew, setShowNew] = useState(false);
  const [editTarget, setEditTarget] = useState<UserRow | null>(null);
  const [resetTarget, setResetTarget] = useState<UserRow | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<UserRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [tempPassword, setTempPassword] = useState<string | null>(null);

  const canCreate = hasPermission("users.create");
  const canUpdate = hasPermission("users.update");
  const canDelete = hasPermission("users.delete");

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams({ page: String(page), limit: String(LIMIT) });
      if (q) params.set("q", q);
      setData(await api<PageData>(`/api/users?${params}`));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [page, q]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    api<{ items: { code: string; name: string }[] }>("/api/roles?limit=100")
      .then((r) => setRoles(r.items))
      .catch(() => setRoles([]));
  }, []);

  const createUser = async (payload: { fullName: string; email: string; phone: string; roleCodes: string[]; isActive: boolean }) => {
    setBusy(true);
    setError(null);
    try {
      const created = await api<{ tempPassword?: string }>("/api/users", {
        method: "POST",
        body: JSON.stringify({ ...payload, phone: payload.phone || undefined }),
      });
      setShowNew(false);
      setTempPassword(created.tempPassword ?? null);
      if (created.tempPassword) setNotice(`User created. One-time temporary password below - share it securely.`);
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const saveEdit = async (payload: { fullName: string; email: string; phone: string; roleCodes: string[]; isActive: boolean }) => {
    if (!editTarget) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/users/${editTarget.id}`, {
        method: "PATCH",
        body: JSON.stringify({ fullName: payload.fullName, phone: payload.phone, roleCodes: payload.roleCodes, isActive: payload.isActive }),
      });
      setEditTarget(null);
      setNotice("User updated.");
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const resetPassword = async () => {
    if (!resetTarget) return;
    setBusy(true);
    try {
      const res = await api<{ tempPassword?: string }>(`/api/users/${resetTarget.id}/reset-password`, { method: "POST", body: JSON.stringify({}) });
      setResetTarget(null);
      setTempPassword(res.tempPassword ?? null);
      setNotice(`Password reset for ${resetTarget.fullName}. One-time temporary password below.`);
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const removeUser = async () => {
    if (!deleteTarget) return;
    setBusy(true);
    try {
      await api(`/api/users/${deleteTarget.id}`, { method: "DELETE" });
      setDeleteTarget(null);
      setNotice(`User ${deleteTarget.fullName} deactivated (soft-deleted).`);
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const fmtDate = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }) : "—");

  return (
    <div>
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-slate-800">Users</h1>
          <p className="text-sm text-slate-500">Manage system users and their role assignments.</p>
        </div>
        {canCreate ? (
          <button className="btn-primary" onClick={() => { setError(null); setShowNew(true); }}>
            + New user
          </button>
        ) : null}
      </div>

      {notice && tempPassword ? (
        <div className="mb-4 rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {notice}{" "}
          <code className="rounded bg-white px-2 py-0.5 font-mono text-emerald-900 ring-1 ring-emerald-200">{tempPassword}</code>
          <button className="ml-2 text-xs underline" onClick={() => { navigator.clipboard?.writeText(tempPassword); }}>
            Copy
          </button>
          <button className="ml-3 text-xs text-emerald-700 underline" onClick={() => { setNotice(null); setTempPassword(null); }}>
            Dismiss
          </button>
        </div>
      ) : notice ? (
        <SuccessBanner>{notice}</SuccessBanner>
      ) : null}

      <div className="card overflow-hidden">
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
          <input
            className="input max-w-xs"
            placeholder="Search name or email…"
            value={q}
            onChange={(e) => {
              setPage(1);
              setQ(e.target.value);
            }}
          />
          <span className="text-xs text-slate-400">{data?.total ?? 0} users</span>
        </div>
        {!data ? (
          <Spinner />
        ) : (
          <table className="w-full">
            <thead className="bg-slate-50">
              <tr>
                <th className="table-th">Name</th>
                <th className="table-th">Email</th>
                <th className="table-th">Roles</th>
                <th className="table-th">Status</th>
                <th className="table-th">Last login</th>
                <th className="table-th text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.items.map((u) => (
                <tr key={u.id} className="hover:bg-slate-50">
                  <td className="table-td font-medium text-slate-700">
                    {u.fullName}
                    {u.mustChangePassword ? <span className="badge ml-2 bg-amber-100 text-amber-700">Password pending</span> : null}
                  </td>
                  <td className="table-td text-slate-500">{u.email}</td>
                  <td className="table-td">
                    <div className="flex flex-wrap gap-1">
                      {u.roles.map((r) => (
                        <span key={r.code} className="badge bg-blue-50 text-blue-700">
                          {r.name}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td className="table-td">
                    <StatusBadge active={u.isActive} />
                  </td>
                  <td className="table-td whitespace-nowrap text-slate-500">{fmtDate(u.lastLoginAt)}</td>
                  <td className="table-td text-right">
                    {u.id === me?.id ? (
                      <span className="text-xs text-slate-400">Current account</span>
                    ) : (
                      <div className="flex justify-end gap-1">
                        {canUpdate ? (
                          <>
                            <button className="btn-secondary !px-2.5 !py-1 text-xs" onClick={() => { setError(null); setEditTarget(u); }}>
                              Edit
                            </button>
                            <button className="btn-secondary !px-2.5 !py-1 text-xs" onClick={() => setResetTarget(u)}>
                              Reset password
                            </button>
                          </>
                        ) : null}
                        {canDelete ? (
                          <button className="btn-danger !px-2.5 !py-1 text-xs" onClick={() => setDeleteTarget(u)}>
                            Delete
                          </button>
                        ) : null}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
              {data.items.length === 0 ? (
                <tr>
                  <td className="table-td py-8 text-center text-slate-400" colSpan={6}>
                    No users found
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        )}
        {data ? <Pagination page={data.page} limit={data.limit} total={data.total} onPageChange={setPage} /> : null}
      </div>

      {showNew ? (
        <Modal title="New user" onClose={() => setShowNew(false)} wide>
          <UserForm roles={roles} onSubmit={createUser} onClose={() => setShowNew(false)} busy={busy} error={error} />
        </Modal>
      ) : null}
      {editTarget ? (
        <Modal title={`Edit ${editTarget.fullName}`} onClose={() => setEditTarget(null)} wide>
          <UserForm roles={roles} initial={editTarget} onSubmit={saveEdit} onClose={() => setEditTarget(null)} busy={busy} error={error} />
        </Modal>
      ) : null}
      {resetTarget ? (
        <ConfirmDialog
          title={`Reset password for ${resetTarget.fullName}?`}
          message="A one-time temporary password will be generated. All of the user's active sessions will be signed out and they must change the password at next login."
          confirmLabel="Reset password"
          onConfirm={resetPassword}
          onCancel={() => setResetTarget(null)}
          busy={busy}
        />
      ) : null}
      {deleteTarget ? (
        <ConfirmDialog
          title={`Delete ${deleteTarget.fullName}?`}
          message="The account will be soft-deleted (recoverable by database administrators only) and all sessions revoked."
          confirmLabel="Delete user"
          danger
          onConfirm={removeUser}
          onCancel={() => setDeleteTarget(null)}
          busy={busy}
        />
      ) : null}
    </div>
  );
}
