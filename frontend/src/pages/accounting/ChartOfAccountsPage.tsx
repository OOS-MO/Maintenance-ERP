// PART 05 Module A: Chart of accounts - tree list with search + type
// filter, create-leaf modal (parent picker, same type, leaves only),
// edit modal (name/description) and deactivate (backend rejects active
// children; never a delete - referenced accounts are deactivated).
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ErrorBanner, Field, Modal, Spinner, SuccessBanner } from "../../components/ui";
import { EmptyRow, PageHeader, humanize } from "../../components/master";
import { AccountingChip } from "../../components/accounting";

type AccountType = "ASSET" | "LIABILITY" | "EQUITY" | "REVENUE" | "EXPENSE";

interface AccountRow {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string | null;
  type: AccountType;
  parentId: string | null;
  isPostable: boolean;
  isControl: boolean;
  normalSide: string;
  isCash: boolean;
  isBank: boolean;
  allowManualPosting: boolean;
  status: "ACTIVE" | "INACTIVE";
  description: string | null;
  lineCount: number;
  hasHistory: boolean;
}

const TYPES: AccountType[] = ["ASSET", "LIABILITY", "EQUITY", "REVENUE", "EXPENSE"];

const emptyCreate = { code: "", nameEn: "", nameAr: "", type: "ASSET" as AccountType, parentId: "", description: "" };

export default function ChartOfAccountsPage() {
  const { hasPermission } = useAuth();
  const canManage = hasPermission("accounting.coa.manage");

  const [accounts, setAccounts] = useState<AccountRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [nonce, setNonce] = useState(0);

  const [showCreate, setShowCreate] = useState(false);
  const [createForm, setCreateForm] = useState(emptyCreate);
  const [formError, setFormError] = useState<string | null>(null);
  const [editTarget, setEditTarget] = useState<AccountRow | null>(null);
  const [editForm, setEditForm] = useState({ nameEn: "", nameAr: "", description: "" });
  const [deactivateTarget, setDeactivateTarget] = useState<AccountRow | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = () => setNonce((n) => n + 1);

  useEffect(() => {
    let live = true;
    api<AccountRow[]>("/api/accounting/accounts")
      .then((rows) => live && (setAccounts(rows), setError(null)))
      .catch((e) => live && setError((e as Error).message));
    return () => {
      live = false;
    };
  }, [nonce]);

  // accounts that have children (i.e. NOT selectable as "leaf" parents)
  const parentIds = useMemo(() => new Set(accounts?.map((a) => a.parentId).filter((p): p is string => Boolean(p)) ?? []), [accounts]);
  const accountById = useMemo(() => new Map((accounts ?? []).map((a) => [a.id, a])), [accounts]);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (accounts ?? [])
      .filter((a) => !typeFilter || a.type === typeFilter)
      .filter((a) => !statusFilter || a.status === statusFilter)
      .filter(
        (a) =>
          !needle ||
          a.code.toLowerCase().includes(needle) ||
          a.nameEn.toLowerCase().includes(needle) ||
          (a.nameAr ?? "").includes(q.trim())
      )
      .slice()
      .sort((a, b) => a.code.localeCompare(b.code));
  }, [accounts, q, typeFilter, statusFilter]);

  const createAccount = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setBusy(true);
    try {
      await api("/api/accounting/accounts", {
        method: "POST",
        body: JSON.stringify({
          code: createForm.code,
          nameEn: createForm.nameEn,
          nameAr: createForm.nameAr || undefined,
          type: createForm.type,
          parentId: createForm.parentId,
          description: createForm.description || undefined,
        }),
      });
      setShowCreate(false);
      setCreateForm(emptyCreate);
      setNotice("Account created.");
      reload();
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const saveEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editTarget) return;
    setFormError(null);
    setBusy(true);
    try {
      await api(`/api/accounting/accounts/${editTarget.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          nameEn: editForm.nameEn,
          nameAr: editForm.nameAr || undefined,
          description: editForm.description || undefined,
        }),
      });
      setEditTarget(null);
      setNotice("Account updated.");
      reload();
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const deactivate = async () => {
    if (!deactivateTarget) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/accounting/accounts/${deactivateTarget.id}`, {
        method: "PATCH",
        body: JSON.stringify({ status: "INACTIVE" }),
      });
      setDeactivateTarget(null);
      setNotice("Account deactivated.");
      reload();
    } catch (err) {
      setError((err as Error).message);
      setDeactivateTarget(null);
    } finally {
      setBusy(false);
    }
  };

  const activate = async (row: AccountRow) => {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/accounting/accounts/${row.id}`, {
        method: "PATCH",
        body: JSON.stringify({ status: "ACTIVE" }),
      });
      setNotice("Account activated.");
      reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const selectableParents = (accounts ?? []).filter(
    (a) => a.type === createForm.type && a.status === "ACTIVE" && !parentIds.has(a.id)
  );

  return (
    <div>
      <PageHeader title="Chart of Accounts" subtitle="Seeded Egyptian-style GL tree - codes, types and parents are immutable once used">
        {canManage ? (
          <button
            className="btn-primary"
            onClick={() => {
              setFormError(null);
              setCreateForm(emptyCreate);
              setShowCreate(true);
            }}
          >
            + New account
          </button>
        ) : null}
      </PageHeader>

      {notice ? <SuccessBanner>{notice}</SuccessBanner> : null}
      <ErrorBanner error={error} />

      <div className="mb-4 flex flex-wrap gap-2">
        <input
          className="input max-w-56"
          placeholder="Search code or name…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <select className="input max-w-44" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
          <option value="">All types</option>
          {TYPES.map((t) => (
            <option key={t} value={t}>{humanize(t)}</option>
          ))}
        </select>
        <select className="input max-w-40" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="">All statuses</option>
          <option value="ACTIVE">Active</option>
          <option value="INACTIVE">Inactive</option>
        </select>
      </div>

      {!accounts ? (
        <Spinner />
      ) : (
        <div className="card overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200">
            <thead className="bg-slate-50">
              <tr>
                <th className="table-th">Code</th>
                <th className="table-th">Name</th>
                <th className="table-th">Type</th>
                <th className="table-th">Parent</th>
                <th className="table-th">Flags</th>
                <th className="table-th">Status</th>
                <th className="table-th">Lines</th>
                {canManage ? <th className="table-th text-right">Actions</th> : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((a) => (
                <tr key={a.id} className={a.status === "INACTIVE" ? "opacity-60" : undefined}>
                  <td className="table-td font-mono text-xs font-medium">{a.code}</td>
                  <td className="table-td">
                    {a.nameEn}
                    {a.nameAr ? <span className="ml-1 text-xs text-slate-400" dir="rtl">({a.nameAr})</span> : null}
                  </td>
                  <td className="table-td text-xs text-slate-500">{humanize(a.type)}</td>
                  <td className="table-td text-xs text-slate-500">
                    {a.parentId && accountById.get(a.parentId) ? (
                      <span className="font-mono">{accountById.get(a.parentId)!.code}</span>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="table-td">
                    <div className="flex flex-wrap gap-1">
                      {a.isControl ? <span className="badge bg-purple-50 text-purple-700">Control</span> : null}
                      {a.isCash ? <span className="badge bg-blue-50 text-blue-700">Cash</span> : null}
                      {a.isBank ? <span className="badge bg-blue-50 text-blue-700">Bank</span> : null}
                      {!a.isPostable ? <span className="badge bg-slate-100 text-slate-500">Group</span> : null}
                    </div>
                  </td>
                  <td className="table-td"><AccountingChip value={a.status} /></td>
                  <td className="table-td text-xs text-slate-500">{a.lineCount}</td>
                  {canManage ? (
                    <td className="table-td text-right">
                      <div className="flex justify-end gap-1.5">
                        <button
                          className="btn-secondary !px-2.5 !py-1 text-xs"
                          disabled={busy}
                          onClick={() => {
                            setFormError(null);
                            setEditTarget(a);
                            setEditForm({ nameEn: a.nameEn, nameAr: a.nameAr ?? "", description: a.description ?? "" });
                          }}
                        >
                          Edit
                        </button>
                        {a.status === "ACTIVE" ? (
                          <button className="btn-danger !px-2.5 !py-1 text-xs" disabled={busy} onClick={() => setDeactivateTarget(a)}>
                            Deactivate
                          </button>
                        ) : (
                          <button className="btn-secondary !px-2.5 !py-1 text-xs" disabled={busy} onClick={() => activate(a)}>
                            Activate
                          </button>
                        )}
                      </div>
                    </td>
                  ) : null}
                </tr>
              ))}
              {filtered.length === 0 ? <EmptyRow colSpan={canManage ? 8 : 7} label="No accounts match the filters" /> : null}
            </tbody>
          </table>
        </div>
      )}

      {showCreate ? (
        <Modal title="New account / إنشاء حساب" onClose={() => setShowCreate(false)}>
          <form onSubmit={createAccount}>
            <ErrorBanner error={formError} />
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Code" hint="3-8 digits, unique per tenant">
                <input
                  className="input"
                  required
                  inputMode="numeric"
                  pattern="[0-9]{3,8}"
                  placeholder="e.g. 4101"
                  value={createForm.code}
                  onChange={(e) => setCreateForm({ ...createForm, code: e.target.value })}
                />
              </Field>
              <Field label="Type" hint="Must match the parent's type">
                <select
                  className="input"
                  required
                  value={createForm.type}
                  onChange={(e) => setCreateForm({ ...createForm, type: e.target.value as AccountType, parentId: "" })}
                >
                  {TYPES.map((t) => (
                    <option key={t} value={t}>{humanize(t)}</option>
                  ))}
                </select>
              </Field>
            </div>
            <div className="mt-3">
              <Field label="Name (English)">
                <input
                  className="input"
                  required
                  maxLength={120}
                  value={createForm.nameEn}
                  onChange={(e) => setCreateForm({ ...createForm, nameEn: e.target.value })}
                />
              </Field>
            </div>
            <div className="mt-3">
              <Field label="Name (Arabic, optional)">
                <input
                  className="input"
                  maxLength={120}
                  dir="rtl"
                  value={createForm.nameAr}
                  onChange={(e) => setCreateForm({ ...createForm, nameAr: e.target.value })}
                />
              </Field>
            </div>
            <div className="mt-3">
              <Field label="Parent account" hint="Only active leaf accounts of the same type can be parents">
                <select
                  className="input"
                  required
                  value={createForm.parentId}
                  onChange={(e) => setCreateForm({ ...createForm, parentId: e.target.value })}
                >
                  <option value="">Select a parent…</option>
                  {selectableParents.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.code} — {p.nameEn}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <div className="mt-3">
              <Field label="Description (optional)">
                <textarea
                  className="input"
                  rows={2}
                  maxLength={400}
                  value={createForm.description}
                  onChange={(e) => setCreateForm({ ...createForm, description: e.target.value })}
                />
              </Field>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" className="btn-secondary" onClick={() => setShowCreate(false)} disabled={busy}>
                Cancel
              </button>
              <button type="submit" className="btn-primary" disabled={busy}>
                {busy ? "Saving…" : "Create account"}
              </button>
            </div>
          </form>
        </Modal>
      ) : null}

      {editTarget ? (
        <Modal title={`Edit account ${editTarget.code} — ${editTarget.nameEn}`} onClose={() => setEditTarget(null)}>
          <form onSubmit={saveEdit}>
            <ErrorBanner error={formError} />
            <Field label="Name (English)">
              <input
                className="input"
                required
                maxLength={120}
                value={editForm.nameEn}
                onChange={(e) => setEditForm({ ...editForm, nameEn: e.target.value })}
              />
            </Field>
            <div className="mt-3">
              <Field label="Name (Arabic, optional)">
                <input
                  className="input"
                  maxLength={120}
                  dir="rtl"
                  value={editForm.nameAr}
                  onChange={(e) => setEditForm({ ...editForm, nameAr: e.target.value })}
                />
              </Field>
            </div>
            <div className="mt-3">
              <Field label="Description" hint="Code, type and parent are immutable once the account is used">
                <textarea
                  className="input"
                  rows={2}
                  maxLength={400}
                  value={editForm.description}
                  onChange={(e) => setEditForm({ ...editForm, description: e.target.value })}
                />
              </Field>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" className="btn-secondary" onClick={() => setEditTarget(null)} disabled={busy}>
                Cancel
              </button>
              <button type="submit" className="btn-primary" disabled={busy}>
                {busy ? "Saving…" : "Save changes"}
              </button>
            </div>
          </form>
        </Modal>
      ) : null}

      {deactivateTarget ? (
        <Modal
          title={`Deactivate account ${deactivateTarget.code} — ${deactivateTarget.nameEn}?`}
          onClose={() => setDeactivateTarget(null)}
        >
          <div className="text-sm text-slate-600">
            The account is deactivated, not deleted (it has {deactivateTarget.lineCount} journal line
            {deactivateTarget.lineCount === 1 ? "" : "s"}). Accounts with active children cannot be deactivated - the
            backend rejects that case.
          </div>
          <div className="mt-5 flex justify-end gap-2">
            <button className="btn-secondary" onClick={() => setDeactivateTarget(null)} disabled={busy}>
              Cancel
            </button>
            <button className="btn-danger" onClick={deactivate} disabled={busy}>
              {busy ? "Working…" : "Deactivate account"}
            </button>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
