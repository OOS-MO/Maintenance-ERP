import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router";
import { api, openStoredFile, uploadTo } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ConfirmDialog, ErrorBanner, Field, Modal, Spinner, SuccessBanner } from "../../components/ui";
import { Chip, EmptyRow, PageHeader, fmtDate, fmtDateTime, humanize } from "../../components/master";

// ---------------- shared row types ----------------

interface CatalogRef {
  id: string;
  code: string;
  nameEn: string | null;
  nameAr: string | null;
}

interface ScheduleDay {
  day: number;
  active: boolean;
  start: string;
  end: string;
}

type WorkSchedule = { schedule?: ScheduleDay[] } | ScheduleDay[] | null;

interface TechnicianDetail {
  id: string;
  code: string;
  fullName: string;
  nameAr: string | null;
  nameEn: string | null;
  mobile: string;
  whatsapp: string | null;
  email: string | null;
  technicianType: "EMPLOYEE" | "INDEPENDENT_CONTRACTOR";
  status: string;
  joiningDate: string | null;
  specialization: CatalogRef | null;
  skills: CatalogRef[];
  serviceAreaList: CatalogRef[];
  emergencyContactName: string | null;
  emergencyContactPhone: string | null;
  notes: string | null;
  workSchedule: WorkSchedule;
  agreementCount: number;
  leaveCount: number;
  rewardCount: number;
  createdAt: string;
}

interface AgreementRow {
  id: string;
  title: string;
  reference: string | null;
  startDate: string | null;
  endDate: string | null;
  status: string;
  terms: string | null;
  notes: string | null;
  createdAt: string;
}

interface AttachmentRow {
  id: string;
  notes: string | null;
  createdAt: string;
  file: { id: string; originalName: string; url: string; mimeType: string; sizeBytes: number };
}

interface AuditRow {
  id: string;
  action: string;
  createdAt: string;
  user?: { fullName?: string | null } | null;
}

const TECHNICIAN_STATUSES: readonly string[] = ["ACTIVE", "INACTIVE", "SUSPENDED", "ON_LEAVE", "UNAVAILABLE"];
const AGREEMENT_STATUSES: readonly string[] = ["DRAFT", "ACTIVE", "EXPIRED", "TERMINATED"];
const WEEKDAYS: { day: number; name: string }[] = [
  { day: 1, name: "Monday" },
  { day: 2, name: "Tuesday" },
  { day: 3, name: "Wednesday" },
  { day: 4, name: "Thursday" },
  { day: 5, name: "Friday" },
  { day: 6, name: "Saturday" },
  { day: 7, name: "Sunday" },
];

const dateInput = (iso: string | null | undefined): string => (iso ? iso.slice(0, 10) : "");

function fmtBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

// ---------------- profile edit form ----------------

interface ProfilePayload {
  fullName: string;
  nameAr: string;
  nameEn: string;
  mobile: string;
  whatsapp: string;
  email: string;
  technicianType: string;
  specializationId: string;
  joiningDate: string;
  emergencyContactName: string;
  emergencyContactPhone: string;
  notes: string;
}

function ProfileForm({
  initial,
  specializations,
  onSubmit,
  onClose,
  busy,
  error,
}: {
  initial: TechnicianDetail;
  specializations: CatalogRef[];
  onSubmit: (payload: ProfilePayload) => void;
  onClose: () => void;
  busy: boolean;
  error: string | null;
}) {
  const [p, setP] = useState<ProfilePayload>({
    fullName: initial.fullName,
    nameAr: initial.nameAr ?? "",
    nameEn: initial.nameEn ?? "",
    mobile: initial.mobile,
    whatsapp: initial.whatsapp ?? "",
    email: initial.email ?? "",
    technicianType: initial.technicianType,
    specializationId: initial.specialization?.id ?? "",
    joiningDate: dateInput(initial.joiningDate),
    emergencyContactName: initial.emergencyContactName ?? "",
    emergencyContactPhone: initial.emergencyContactPhone ?? "",
    notes: initial.notes ?? "",
  });
  const set = (key: keyof ProfilePayload) => (e: { target: { value: string } }) => setP((f) => ({ ...f, [key]: e.target.value }));

  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onSubmit(p);
      }}
      className="space-y-4"
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Full name">
          <input className="input" required value={p.fullName} onChange={set("fullName")} />
        </Field>
        <Field label="Name (Arabic)">
          <input className="input" dir="rtl" value={p.nameAr} onChange={set("nameAr")} />
        </Field>
        <Field label="Name (English)">
          <input className="input" value={p.nameEn} onChange={set("nameEn")} />
        </Field>
        <Field label="Mobile">
          <input className="input" required value={p.mobile} onChange={set("mobile")} />
        </Field>
        <Field label="WhatsApp">
          <input className="input" value={p.whatsapp} onChange={set("whatsapp")} />
        </Field>
        <Field label="Email">
          <input className="input" type="email" value={p.email} onChange={set("email")} />
        </Field>
        <Field label="Technician type">
          <select className="input" value={p.technicianType} onChange={set("technicianType")}>
            <option value="EMPLOYEE">Employee</option>
            <option value="INDEPENDENT_CONTRACTOR">Independent contractor</option>
          </select>
        </Field>
        <Field label="Specialization">
          <select className="input" value={p.specializationId} onChange={set("specializationId")}>
            <option value="">— none —</option>
            {specializations.map((s) => (
              <option key={s.id} value={s.id}>
                {s.nameEn ?? s.code}
                {s.nameAr ? ` (${s.nameAr})` : ""}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Joining date">
          <input className="input" type="date" value={p.joiningDate} onChange={set("joiningDate")} />
        </Field>
        <Field label="Emergency contact name">
          <input className="input" value={p.emergencyContactName} onChange={set("emergencyContactName")} />
        </Field>
        <Field label="Emergency contact phone">
          <input className="input" value={p.emergencyContactPhone} onChange={set("emergencyContactPhone")} />
        </Field>
      </div>
      <Field label="Notes">
        <textarea className="input" rows={2} value={p.notes} onChange={set("notes")} />
      </Field>
      <ErrorBanner error={error} />
      <div className="flex justify-end gap-2 pt-2">
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? "Saving…" : "Save changes"}
        </button>
      </div>
    </form>
  );
}

// ---------------- skills / service-area editor modal ----------------

function CatalogEditor({
  title,
  catalogPath,
  createPath,
  savePath,
  payloadKey,
  initialIds,
  onSaved,
  onClose,
}: {
  title: string;
  catalogPath: string;
  createPath: string;
  savePath: string;
  payloadKey: "skillIds" | "serviceAreaIds";
  initialIds: string[];
  onSaved: () => void;
  onClose: () => void;
}) {
  const [items, setItems] = useState<CatalogRef[]>([]);
  const [loading, setLoading] = useState(true);
  const [ids, setIds] = useState<string[]>(initialIds);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [code, setCode] = useState("");
  const [nameEn, setNameEn] = useState("");
  const [nameAr, setNameAr] = useState("");

  const loadItems = useCallback(async (): Promise<CatalogRef[]> => {
    const r = await api<{ items: CatalogRef[] }>(catalogPath);
    setItems(r.items ?? []);
    return r.items ?? [];
  }, [catalogPath]);

  useEffect(() => {
    loadItems()
      .catch(() => setItems([]))
      .finally(() => setLoading(false));
  }, [loadItems]);

  const toggle = (id: string) => setIds((l) => (l.includes(id) ? l.filter((x) => x !== id) : [...l, id]));

  const createEntry = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(createPath, {
        method: "POST",
        body: JSON.stringify({ code, nameEn: nameEn || undefined, nameAr: nameAr || undefined }),
      });
      const fresh = await loadItems();
      const created = fresh.find((i) => i.code === code);
      if (created) setIds((l) => (l.includes(created.id) ? l : [...l, created.id]));
      setCode("");
      setNameEn("");
      setNameAr("");
      setShowCreate(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(savePath, { method: "PUT", body: JSON.stringify({ [payloadKey]: ids }) });
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={title} onClose={onClose} wide>
      <div className="space-y-4">
        {loading ? (
          <Spinner />
        ) : (
          <>
            <div className="max-h-64 space-y-1.5 overflow-y-auto rounded-md border border-slate-200 p-3">
              {items.length === 0 ? <p className="text-xs text-slate-400">No entries in catalog</p> : null}
              {items.map((s) => (
                <label key={s.id} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={ids.includes(s.id)} onChange={() => toggle(s.id)} disabled={busy} />
                  {s.nameEn ?? s.code}
                  {s.nameAr ? <span className="text-xs text-slate-400" dir="rtl">({s.nameAr})</span> : null}
                </label>
              ))}
            </div>
            {!showCreate ? (
              <button type="button" className="btn-secondary !px-3 !py-1.5 text-xs" onClick={() => setShowCreate(true)} disabled={busy}>
                + New entry
              </button>
            ) : (
              <form
                className="space-y-3 rounded-md border border-slate-200 p-3"
                onSubmit={(e: FormEvent) => {
                  e.preventDefault();
                  createEntry();
                }}
              >
                <div className="grid gap-3 sm:grid-cols-3">
                  <Field label="Code">
                    <input
                      className="input"
                      required
                      pattern="[A-Z0-9_]+"
                      title="Uppercase letters, digits and underscores only"
                      value={code}
                      onChange={(e) => setCode(e.target.value.toUpperCase())}
                    />
                  </Field>
                  <Field label="Name (English)">
                    <input className="input" value={nameEn} onChange={(e) => setNameEn(e.target.value)} />
                  </Field>
                  <Field label="Name (Arabic)">
                    <input className="input" dir="rtl" value={nameAr} onChange={(e) => setNameAr(e.target.value)} />
                  </Field>
                </div>
                <div className="flex justify-end gap-2">
                  <button type="button" className="btn-secondary !px-3 !py-1.5 text-xs" onClick={() => setShowCreate(false)} disabled={busy}>
                    Cancel
                  </button>
                  <button type="submit" className="btn-primary !px-3 !py-1.5 text-xs" disabled={busy}>
                    {busy ? "Creating…" : "Create & select"}
                  </button>
                </div>
              </form>
            )}
            <ErrorBanner error={error} />
            <div className="flex justify-end gap-2">
              <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
                Close
              </button>
              <button type="button" className="btn-primary" onClick={save} disabled={busy}>
                {busy ? "Saving…" : "Save"}
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

// ---------------- weekly schedule card ----------------

function ScheduleCard({
  technicianId,
  workSchedule,
  onSaved,
}: {
  technicianId: string;
  workSchedule: WorkSchedule;
  onSaved: () => void;
}) {
  const [rows, setRows] = useState<Record<number, ScheduleDay>>(() => {
    const map: Record<number, ScheduleDay> = {};
    for (const d of WEEKDAYS) map[d.day] = { day: d.day, active: d.day <= 5, start: "09:00", end: "17:30" };
    const raw = workSchedule;
    const arr = Array.isArray(raw) ? raw : raw?.schedule ?? [];
    for (const entry of arr) {
      if (entry && typeof entry.day === "number" && entry.day >= 1 && entry.day <= 7) {
        map[entry.day] = { day: entry.day, active: Boolean(entry.active), start: entry.start ?? "09:00", end: entry.end ?? "17:30" };
      }
    }
    return map;
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/technicians/${technicianId}/schedule`, {
        method: "PUT",
        body: JSON.stringify({ schedule: WEEKDAYS.map((d) => rows[d.day]) }),
      });
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card p-5">
      <h2 className="mb-4 text-sm font-semibold uppercase tracking-wide text-slate-500">Weekly schedule</h2>
      <div className="space-y-2">
        {WEEKDAYS.map((d) => (
          <div key={d.day} className="flex flex-wrap items-center gap-3 rounded-md border border-slate-100 px-3 py-2">
            <label className="flex w-32 items-center gap-2 text-sm font-medium text-slate-700">
              <input
                type="checkbox"
                checked={rows[d.day].active}
                onChange={(e) => setRows((r) => ({ ...r, [d.day]: { ...r[d.day], active: e.target.checked } }))}
                disabled={busy}
              />
              {d.name}
            </label>
            <input
              className="input !w-auto"
              type="time"
              value={rows[d.day].start}
              onChange={(e) => setRows((r) => ({ ...r, [d.day]: { ...r[d.day], start: e.target.value } }))}
              disabled={busy}
            />
            <span className="text-slate-400">→</span>
            <input
              className="input !w-auto"
              type="time"
              value={rows[d.day].end}
              onChange={(e) => setRows((r) => ({ ...r, [d.day]: { ...r[d.day], end: e.target.value } }))}
              disabled={busy}
            />
          </div>
        ))}
      </div>
      <ErrorBanner error={error} />
      <div className="mt-4 flex justify-end">
        <button className="btn-primary" onClick={save} disabled={busy}>
          {busy ? "Saving…" : "Save schedule"}
        </button>
      </div>
    </div>
  );
}

// ---------------- agreements card ----------------

interface AgreementPayload {
  title: string;
  reference: string;
  startDate: string;
  endDate: string;
  status: string;
  terms: string;
  notes: string;
}

function AgreementForm({
  initial,
  onSubmit,
  onClose,
  busy,
  error,
}: {
  initial?: AgreementRow | null;
  onSubmit: (payload: AgreementPayload) => void;
  onClose: () => void;
  busy: boolean;
  error: string | null;
}) {
  const [p, setP] = useState<AgreementPayload>({
    title: initial?.title ?? "",
    reference: initial?.reference ?? "",
    startDate: dateInput(initial?.startDate),
    endDate: dateInput(initial?.endDate),
    status: initial?.status ?? "DRAFT",
    terms: initial?.terms ?? "",
    notes: initial?.notes ?? "",
  });
  const set = (key: keyof AgreementPayload) => (e: { target: { value: string } }) => setP((f) => ({ ...f, [key]: e.target.value }));

  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onSubmit(p);
      }}
      className="space-y-4"
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Title">
          <input className="input" required value={p.title} onChange={set("title")} />
        </Field>
        <Field label="Reference">
          <input className="input" value={p.reference} onChange={set("reference")} />
        </Field>
        <Field label="Start date">
          <input className="input" type="date" value={p.startDate} onChange={set("startDate")} />
        </Field>
        <Field label="End date">
          <input className="input" type="date" value={p.endDate} onChange={set("endDate")} />
        </Field>
        <Field label="Status">
          <select className="input" value={p.status} onChange={set("status")}>
            {AGREEMENT_STATUSES.map((s) => (
              <option key={s} value={s}>
                {humanize(s)}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <Field label="Terms">
        <textarea className="input" rows={3} value={p.terms} onChange={set("terms")} />
      </Field>
      <Field label="Notes">
        <textarea className="input" rows={2} value={p.notes} onChange={set("notes")} />
      </Field>
      <ErrorBanner error={error} />
      <div className="flex justify-end gap-2 pt-2">
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? "Saving…" : initial ? "Save changes" : "Add agreement"}
        </button>
      </div>
    </form>
  );
}

function AgreementsCard({
  technicianId,
  canManage,
  onChanged,
}: {
  technicianId: string;
  canManage: boolean;
  onChanged: (message: string) => void;
}) {
  const [items, setItems] = useState<AgreementRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [editTarget, setEditTarget] = useState<AgreementRow | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AgreementRow | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api<{ items: AgreementRow[] }>(`/api/technicians/${technicianId}/agreements`);
      setItems(r.items ?? []);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [technicianId]);

  useEffect(() => {
    load();
  }, [load]);

  const addAgreement = async (payload: AgreementPayload) => {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/technicians/${technicianId}/agreements`, {
        method: "POST",
        body: JSON.stringify({
          title: payload.title,
          reference: payload.reference || undefined,
          startDate: payload.startDate || undefined,
          endDate: payload.endDate || undefined,
          status: payload.status,
          terms: payload.terms || undefined,
          notes: payload.notes || undefined,
        }),
      });
      setShowAdd(false);
      onChanged("Agreement added.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const saveAgreement = async (payload: AgreementPayload) => {
    if (!editTarget) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/technicians/agreements/${editTarget.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          title: payload.title,
          reference: payload.reference || undefined,
          startDate: payload.startDate || undefined,
          endDate: payload.endDate || undefined,
          status: payload.status,
          terms: payload.terms || undefined,
          notes: payload.notes || undefined,
        }),
      });
      setEditTarget(null);
      onChanged("Agreement updated.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const removeAgreement = async () => {
    if (!deleteTarget) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/technicians/agreements/${deleteTarget.id}`, { method: "DELETE" });
      setDeleteTarget(null);
      onChanged("Agreement deleted.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card overflow-hidden">
      <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Agreements</h2>
        {canManage ? (
          <button
            className="btn-secondary !px-3 !py-1.5 text-xs"
            onClick={() => {
              setError(null);
              setShowAdd(true);
            }}
          >
            + Add agreement
          </button>
        ) : null}
      </div>
      <ErrorBanner error={error} />
      {!items ? (
        <Spinner />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-slate-50">
              <tr>
                <th className="table-th">Title</th>
                <th className="table-th">Reference</th>
                <th className="table-th">Start</th>
                <th className="table-th">End</th>
                <th className="table-th">Status</th>
                {canManage ? <th className="table-th text-right">Actions</th> : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((a) => (
                <tr key={a.id} className="hover:bg-slate-50">
                  <td className="table-td font-medium text-slate-700">{a.title}</td>
                  <td className="table-td text-slate-500">{a.reference ?? "—"}</td>
                  <td className="table-td whitespace-nowrap text-slate-500">{fmtDate(a.startDate)}</td>
                  <td className="table-td whitespace-nowrap text-slate-500">{fmtDate(a.endDate)}</td>
                  <td className="table-td">
                    <Chip value={a.status} />
                  </td>
                  {canManage ? (
                    <td className="table-td text-right">
                      <div className="flex justify-end gap-1">
                        <button
                          className="btn-secondary !px-2.5 !py-1 text-xs"
                          onClick={() => {
                            setError(null);
                            setEditTarget(a);
                          }}
                        >
                          Edit
                        </button>
                        {a.status === "DRAFT" ? (
                          <button className="btn-danger !px-2.5 !py-1 text-xs" onClick={() => setDeleteTarget(a)}>
                            Delete
                          </button>
                        ) : null}
                      </div>
                    </td>
                  ) : null}
                </tr>
              ))}
              {items.length === 0 ? <EmptyRow colSpan={canManage ? 6 : 5} label="No agreements" /> : null}
            </tbody>
          </table>
        </div>
      )}

      {showAdd ? (
        <Modal title="Add agreement" onClose={() => setShowAdd(false)} wide>
          <AgreementForm onSubmit={addAgreement} onClose={() => setShowAdd(false)} busy={busy} error={error} />
        </Modal>
      ) : null}
      {editTarget ? (
        <Modal title={`Edit ${editTarget.title}`} onClose={() => setEditTarget(null)} wide>
          <AgreementForm initial={editTarget} onSubmit={saveAgreement} onClose={() => setEditTarget(null)} busy={busy} error={error} />
        </Modal>
      ) : null}
      {deleteTarget ? (
        <ConfirmDialog
          title={`Delete agreement "${deleteTarget.title}"?`}
          message="Only draft agreements can be deleted. This action cannot be undone."
          confirmLabel="Delete agreement"
          danger
          onConfirm={removeAgreement}
          onCancel={() => setDeleteTarget(null)}
          busy={busy}
        />
      ) : null}
    </div>
  );
}

// ---------------- documents card ----------------

const UPLOAD_TYPES = ["image/png", "image/jpeg", "image/svg+xml", "image/webp", "application/pdf"];

function DocumentsCard({
  technicianId,
  canManage,
  onChanged,
}: {
  technicianId: string;
  canManage: boolean;
  onChanged: (message: string) => void;
}) {
  const [items, setItems] = useState<AttachmentRow[] | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AttachmentRow | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api<{ items: AttachmentRow[] }>(`/api/attachments/TECHNICIAN/${technicianId}`);
      setItems(r.items ?? []);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [technicianId]);

  useEffect(() => {
    load();
  }, [load]);

  const upload = async (file: File) => {
    setError(null);
    if (file.size > 2 * 1024 * 1024) {
      setError("File exceeds the 2 MB limit.");
      return;
    }
    if (!UPLOAD_TYPES.includes(file.type)) {
      setError("Only PNG, JPG, SVG, WebP or PDF files are allowed.");
      return;
    }
    setUploading(true);
    try {
      await uploadTo(`/api/attachments/TECHNICIAN/${technicianId}`, file);
      onChanged("Document uploaded.");
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setUploading(false);
    }
  };

  const remove = async () => {
    if (!deleteTarget) return;
    setError(null);
    try {
      await api(`/api/attachments/${deleteTarget.id}`, { method: "DELETE" });
      setDeleteTarget(null);
      onChanged("Document removed.");
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div className="card overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Documents</h2>
        {canManage ? (
          <div>
            <input
              type="file"
              accept=".png,.jpg,.jpeg,.svg,.webp,.pdf"
              className="text-sm"
              disabled={uploading}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) upload(f);
              }}
            />
            <p className="mt-1 text-xs text-slate-400">PNG, JPG, SVG, WebP or PDF · max 2 MB</p>
          </div>
        ) : null}
      </div>
      <ErrorBanner error={error} />
      {!items ? (
        <Spinner />
      ) : (
        <table className="w-full">
          <thead className="bg-slate-50">
            <tr>
              <th className="table-th">File</th>
              <th className="table-th">Size</th>
              <th className="table-th">Uploaded</th>
              {canManage ? <th className="table-th text-right">Actions</th> : null}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {items.map((a) => (
              <tr key={a.id} className="hover:bg-slate-50">
                <td className="table-td">
                  <button type="button" className="text-left font-medium text-blue-700 hover:underline" onClick={() => openStoredFile(a.file.id, a.file.originalName)}>
                    {a.file.originalName}
                  </button>
                  {a.notes ? <p className="text-xs text-slate-400">{a.notes}</p> : null}
                </td>
                <td className="table-td whitespace-nowrap text-slate-500">{fmtBytes(a.file.sizeBytes)}</td>
                <td className="table-td whitespace-nowrap text-slate-500">{fmtDateTime(a.createdAt)}</td>
                {canManage ? (
                  <td className="table-td text-right">
                    <button className="btn-danger !px-2.5 !py-1 text-xs" onClick={() => setDeleteTarget(a)}>
                      Remove
                    </button>
                  </td>
                ) : null}
              </tr>
            ))}
            {items.length === 0 ? <EmptyRow colSpan={canManage ? 4 : 3} label="No documents" /> : null}
          </tbody>
        </table>
      )}
      {deleteTarget ? (
        <ConfirmDialog
          title={`Remove "${deleteTarget.file.originalName}"?`}
          message="The attachment will be removed from this technician's record. This action cannot be undone."
          confirmLabel="Remove document"
          danger
          onConfirm={remove}
          onCancel={() => setDeleteTarget(null)}
          busy={uploading}
        />
      ) : null}
    </div>
  );
}

// ---------------- activity history card ----------------

function ActivityCard({ technicianId }: { technicianId: string }) {
  const [items, setItems] = useState<AuditRow[] | null>(null);

  useEffect(() => {
    let live = true;
    api<{ items: AuditRow[] }>(`/api/audit?entityType=Technician&entityId=${technicianId}&limit=20`)
      .then((r) => live && setItems(r.items ?? []))
      .catch(() => live && setItems([]));
    return () => {
      live = false;
    };
  }, [technicianId]);

  return (
    <div className="card overflow-hidden">
      <div className="border-b border-slate-200 px-5 py-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Activity history</h2>
      </div>
      {!items ? (
        <Spinner />
      ) : (
        <ul className="divide-y divide-slate-100">
          {items.length === 0 ? (
            <li className="px-5 py-6 text-center text-sm text-slate-400">No activity recorded</li>
          ) : (
            items.map((a) => (
              <li key={a.id} className="px-5 py-2.5 text-sm text-slate-600">
                <span className="font-medium text-slate-700">{a.action}</span> — by {a.user?.fullName ?? "System"} —{" "}
                <span className="text-slate-400">{fmtDateTime(a.createdAt)}</span>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}

// ---------------- page ----------------

export default function TechnicianDetailPage() {
  const { id = "" } = useParams();
  const { hasPermission } = useAuth();
  const [detail, setDetail] = useState<TechnicianDetail | null>(null);
  const [specializations, setSpecializations] = useState<CatalogRef[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const [busy, setBusy] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [showProfileEdit, setShowProfileEdit] = useState(false);
  const [showStatus, setShowStatus] = useState(false);
  const [statusValue, setStatusValue] = useState("ACTIVE");
  const [showSkills, setShowSkills] = useState(false);
  const [showAreas, setShowAreas] = useState(false);

  const canUpdate = hasPermission("technicians.update");
  const canArchive = hasPermission("technicians.archive");
  const canSchedule = hasPermission("technicians.availability.manage");

  const reload = useCallback(() => setNonce((n) => n + 1), []);

  useEffect(() => {
    let live = true;
    setLoadError(null);
    api<TechnicianDetail>(`/api/technicians/${id}`)
      .then((d) => live && setDetail(d))
      .catch((e) => live && setLoadError((e as Error).message));
    return () => {
      live = false;
    };
  }, [id, nonce]);

  useEffect(() => {
    api<{ items: CatalogRef[] }>("/api/catalogs/skills")
      .then((r) => setSpecializations(r.items ?? []))
      .catch(() => setSpecializations([]));
  }, []);

  const notify = useCallback(
    (message: string) => {
      setNotice(message);
      reload();
    },
    [reload]
  );

  const saveProfile = async (p: ProfilePayload) => {
    setBusy(true);
    setModalError(null);
    try {
      await api(`/api/technicians/${id}`, {
        method: "PATCH",
        body: JSON.stringify({
          fullName: p.fullName,
          nameAr: p.nameAr || undefined,
          nameEn: p.nameEn || undefined,
          mobile: p.mobile,
          whatsapp: p.whatsapp || undefined,
          email: p.email || undefined,
          technicianType: p.technicianType,
          specializationId: p.specializationId || undefined,
          joiningDate: p.joiningDate ? new Date(p.joiningDate).toISOString() : undefined,
          emergencyContactName: p.emergencyContactName || undefined,
          emergencyContactPhone: p.emergencyContactPhone || undefined,
          notes: p.notes || undefined,
        }),
      });
      setShowProfileEdit(false);
      notify("Profile updated.");
    } catch (e) {
      setModalError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const changeStatus = async () => {
    setBusy(true);
    setModalError(null);
    try {
      await api(`/api/technicians/${id}/status`, {
        method: "PATCH",
        body: JSON.stringify({ status: statusValue }),
      });
      setShowStatus(false);
      notify(`Status changed to ${humanize(statusValue)}.`);
    } catch (e) {
      setModalError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (loadError) {
    return (
      <div>
        <PageHeader title="Technician" subtitle="Master record" />
        <ErrorBanner error={loadError} />
        <Link className="btn-secondary mt-4" to="/technicians">
          ← Back to technicians
        </Link>
      </div>
    );
  }

  if (!detail) {
    return (
      <div>
        <PageHeader title="Technician" subtitle="Loading…" />
        <Spinner />
      </div>
    );
  }

  const info: [string, React.ReactNode][] = [
    ["Code", detail.code],
    ["Type", humanize(detail.technicianType)],
    ["Mobile", detail.mobile],
    ["WhatsApp", detail.whatsapp ?? "—"],
    ["Email", detail.email ?? "—"],
    ["Specialization", detail.specialization ? (detail.specialization.nameEn ?? detail.specialization.code) : "—"],
    ["Joining date", fmtDate(detail.joiningDate)],
    ["Emergency contact", detail.emergencyContactName ? `${detail.emergencyContactName}${detail.emergencyContactPhone ? ` · ${detail.emergencyContactPhone}` : ""}` : "—"],
    ["Status", <Chip key="status" value={detail.status} />],
  ];

  return (
    <div className="space-y-6">
      <div>
        <Link className="text-sm text-blue-700 hover:underline" to="/technicians">
          ← Back to technicians
        </Link>
        <PageHeader title={detail.fullName} subtitle={`${detail.code} · ${humanize(detail.technicianType)} · joined ${fmtDate(detail.joiningDate)}`}>
          <div className="flex gap-2">
            {canUpdate ? (
              <button
                className="btn-secondary"
                onClick={() => {
                  setModalError(null);
                  setShowProfileEdit(true);
                }}
              >
                Edit profile
              </button>
            ) : null}
            {canArchive ? (
              <button
                className="btn-secondary"
                onClick={() => {
                  setModalError(null);
                  setStatusValue(detail.status);
                  setShowStatus(true);
                }}
              >
                Change status
              </button>
            ) : null}
          </div>
        </PageHeader>
        {notice ? <SuccessBanner>{notice}</SuccessBanner> : null}
      </div>

      {/* (a) Profile */}
      <div className="card p-5">
        <h2 className="mb-4 text-sm font-semibold uppercase tracking-wide text-slate-500">Profile</h2>
        <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {info.map(([label, value]) => (
            <div key={label}>
              <dt className="label">{label}</dt>
              <dd className="text-sm text-slate-700">{value}</dd>
            </div>
          ))}
          <div>
            <dt className="label">Name (Arabic / English)</dt>
            <dd className="text-sm text-slate-700">
              {detail.nameAr ? <span dir="rtl">{detail.nameAr}</span> : <span className="text-slate-400">—</span>}
              {detail.nameAr && detail.nameEn ? " · " : ""}
              {detail.nameEn ?? ""}
            </dd>
          </div>
          <div className="sm:col-span-2 lg:col-span-3">
            <dt className="label">Notes</dt>
            <dd className="text-sm text-slate-700">{detail.notes ?? <span className="text-slate-400">—</span>}</dd>
          </div>
        </dl>
      </div>

      {/* (b) Skills & service areas */}
      <div className="card p-5">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Skills &amp; service areas</h2>
          {canUpdate ? (
            <div className="flex gap-2">
              <button
                className="btn-secondary !px-3 !py-1.5 text-xs"
                onClick={() => {
                  setModalError(null);
                  setShowSkills(true);
                }}
              >
                Edit skills
              </button>
              <button
                className="btn-secondary !px-3 !py-1.5 text-xs"
                onClick={() => {
                  setModalError(null);
                  setShowAreas(true);
                }}
              >
                Edit service areas
              </button>
            </div>
          ) : null}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <span className="label">Skills</span>
            <div className="flex flex-wrap gap-1">
              {detail.skills.length === 0 ? <span className="text-sm text-slate-400">—</span> : null}
              {detail.skills.map((s) => (
                <span key={s.id} className="badge bg-blue-50 text-blue-700">
                  {s.nameEn ?? s.code}
                  {s.nameAr ? ` (${s.nameAr})` : ""}
                </span>
              ))}
            </div>
          </div>
          <div>
            <span className="label">Service areas</span>
            <div className="flex flex-wrap gap-1">
              {detail.serviceAreaList.length === 0 ? <span className="text-sm text-slate-400">—</span> : null}
              {detail.serviceAreaList.map((s) => (
                <span key={s.id} className="badge bg-emerald-50 text-emerald-700">
                  {s.nameEn ?? s.code}
                  {s.nameAr ? ` (${s.nameAr})` : ""}
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* (c) Weekly schedule */}
      {canSchedule ? <ScheduleCard technicianId={id} workSchedule={detail.workSchedule} onSaved={() => notify("Weekly schedule saved.")} /> : null}

      {/* (d) Agreements */}
      <AgreementsCard technicianId={id} canManage={canUpdate} onChanged={notify} />

      {/* (e) Documents */}
      <DocumentsCard technicianId={id} canManage={canUpdate} onChanged={notify} />

      {/* (f) Activity history */}
      <ActivityCard technicianId={id} />

      {showProfileEdit ? (
        <Modal title={`Edit ${detail.fullName}`} onClose={() => setShowProfileEdit(false)} wide>
          <ProfileForm
            initial={detail}
            specializations={specializations}
            onSubmit={saveProfile}
            onClose={() => setShowProfileEdit(false)}
            busy={busy}
            error={modalError}
          />
        </Modal>
      ) : null}

      {showStatus ? (
        <Modal title={`Change status — ${detail.fullName}`} onClose={() => setShowStatus(false)}>
          <form
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              changeStatus();
            }}
            className="space-y-4"
          >
            <Field label="Status" hint="Changing the status may affect the technician's availability calendar.">
              <div className="grid gap-2 sm:grid-cols-2">
                {TECHNICIAN_STATUSES.map((s) => (
                  <label
                    key={s}
                    className={`flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm ${
                      statusValue === s ? "border-blue-600 bg-blue-50 text-blue-800" : "border-slate-300 text-slate-600"
                    }`}
                  >
                    <input type="radio" name="detail-status" checked={statusValue === s} onChange={() => setStatusValue(s)} />
                    {humanize(s)}
                  </label>
                ))}
              </div>
            </Field>
            <ErrorBanner error={modalError} />
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" className="btn-secondary" onClick={() => setShowStatus(false)} disabled={busy}>
                Cancel
              </button>
              <button type="submit" className="btn-primary" disabled={busy}>
                {busy ? "Saving…" : "Save status"}
              </button>
            </div>
          </form>
        </Modal>
      ) : null}

      {showSkills ? (
        <CatalogEditor
          title="Edit skills"
          catalogPath="/api/catalogs/skills"
          createPath="/api/catalogs/skills"
          savePath={`/api/technicians/${id}/skills`}
          payloadKey="skillIds"
          initialIds={detail.skills.map((s) => s.id)}
          onSaved={() => {
            setShowSkills(false);
            notify("Skills updated.");
          }}
          onClose={() => setShowSkills(false)}
        />
      ) : null}

      {showAreas ? (
        <CatalogEditor
          title="Edit service areas"
          catalogPath="/api/catalogs/service-areas"
          createPath="/api/catalogs/service-areas"
          savePath={`/api/technicians/${id}/service-areas`}
          payloadKey="serviceAreaIds"
          initialIds={detail.serviceAreaList.map((s) => s.id)}
          onSaved={() => {
            setShowAreas(false);
            notify("Service areas updated.");
          }}
          onClose={() => setShowAreas(false)}
        />
      ) : null}
    </div>
  );
}
