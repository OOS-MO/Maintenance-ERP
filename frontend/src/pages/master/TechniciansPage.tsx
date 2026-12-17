import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ErrorBanner, Field, Modal, Pagination, Spinner, SuccessBanner } from "../../components/ui";
import { Chip, EmptyRow, PageHeader, humanize, useCatalog, useList } from "../../components/master";

interface CatalogRef {
  id: string;
  code: string;
  nameEn: string | null;
  nameAr: string | null;
}

interface TechnicianRow {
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
  agreementCount: number;
  leaveCount: number;
  rewardCount: number;
  createdAt: string;
}

interface TechnicianFormPayload {
  fullName: string;
  nameAr: string;
  nameEn: string;
  mobile: string;
  whatsapp: string;
  email: string;
  technicianType: string;
  specializationId: string;
  joiningDate: string; // YYYY-MM-DD from the date input, converted on submit
  emergencyContactName: string;
  emergencyContactPhone: string;
  notes: string;
  skillIds: string[];
  serviceAreaIds: string[];
}

const TECHNICIAN_TYPES: readonly string[] = ["EMPLOYEE", "INDEPENDENT_CONTRACTOR"];
const TECHNICIAN_STATUSES: readonly string[] = ["ACTIVE", "INACTIVE", "SUSPENDED", "ON_LEAVE", "UNAVAILABLE"];

function TechnicianForm({
  skills,
  serviceAreas,
  specializations,
  onSubmit,
  onClose,
  busy,
  error,
}: {
  skills: CatalogRef[];
  serviceAreas: CatalogRef[];
  specializations: CatalogRef[];
  onSubmit: (payload: TechnicianFormPayload) => void;
  onClose: () => void;
  busy: boolean;
  error: string | null;
}) {
  const [fullName, setFullName] = useState("");
  const [nameAr, setNameAr] = useState("");
  const [nameEn, setNameEn] = useState("");
  const [mobile, setMobile] = useState("");
  const [whatsapp, setWhatsapp] = useState("");
  const [email, setEmail] = useState("");
  const [technicianType, setTechnicianType] = useState("EMPLOYEE");
  const [specializationId, setSpecializationId] = useState("");
  const [joiningDate, setJoiningDate] = useState("");
  const [emergencyContactName, setEmergencyContactName] = useState("");
  const [emergencyContactPhone, setEmergencyContactPhone] = useState("");
  const [notes, setNotes] = useState("");
  const [skillIds, setSkillIds] = useState<string[]>([]);
  const [serviceAreaIds, setServiceAreaIds] = useState<string[]>([]);

  const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onSubmit({
          fullName,
          nameAr,
          nameEn,
          mobile,
          whatsapp,
          email,
          technicianType,
          specializationId,
          joiningDate,
          emergencyContactName,
          emergencyContactPhone,
          notes,
          skillIds,
          serviceAreaIds,
        });
      }}
      className="space-y-4"
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Full name">
          <input className="input" required value={fullName} onChange={(e) => setFullName(e.target.value)} />
        </Field>
        <Field label="Name (Arabic)">
          <input className="input" dir="rtl" value={nameAr} onChange={(e) => setNameAr(e.target.value)} />
        </Field>
        <Field label="Name (English)">
          <input className="input" value={nameEn} onChange={(e) => setNameEn(e.target.value)} />
        </Field>
        <Field label="Mobile">
          <input className="input" required value={mobile} onChange={(e) => setMobile(e.target.value)} />
        </Field>
        <Field label="WhatsApp">
          <input className="input" value={whatsapp} onChange={(e) => setWhatsapp(e.target.value)} />
        </Field>
        <Field label="Email">
          <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field label="Technician type">
          <select className="input" required value={technicianType} onChange={(e) => setTechnicianType(e.target.value)}>
            {TECHNICIAN_TYPES.map((t) => (
              <option key={t} value={t}>
                {humanize(t)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Specialization">
          <select className="input" value={specializationId} onChange={(e) => setSpecializationId(e.target.value)}>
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
          <input className="input" type="date" value={joiningDate} onChange={(e) => setJoiningDate(e.target.value)} />
        </Field>
        <Field label="Emergency contact name">
          <input className="input" value={emergencyContactName} onChange={(e) => setEmergencyContactName(e.target.value)} />
        </Field>
        <Field label="Emergency contact phone">
          <input className="input" value={emergencyContactPhone} onChange={(e) => setEmergencyContactPhone(e.target.value)} />
        </Field>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <span className="label">Skills</span>
          <div className="max-h-40 space-y-1.5 overflow-y-auto rounded-md border border-slate-200 p-3">
            {skills.length === 0 ? <p className="text-xs text-slate-400">No skills in catalog</p> : null}
            {skills.map((s) => (
              <label key={s.id} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={skillIds.includes(s.id)}
                  onChange={() => setSkillIds((l) => toggle(l, s.id))}
                />
                {s.nameEn ?? s.code}
                {s.nameAr ? <span className="text-xs text-slate-400">({s.nameAr})</span> : null}
              </label>
            ))}
          </div>
        </div>
        <div>
          <span className="label">Service areas</span>
          <div className="max-h-40 space-y-1.5 overflow-y-auto rounded-md border border-slate-200 p-3">
            {serviceAreas.length === 0 ? <p className="text-xs text-slate-400">No service areas in catalog</p> : null}
            {serviceAreas.map((s) => (
              <label key={s.id} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={serviceAreaIds.includes(s.id)}
                  onChange={() => setServiceAreaIds((l) => toggle(l, s.id))}
                />
                {s.nameEn ?? s.code}
                {s.nameAr ? <span className="text-xs text-slate-400">({s.nameAr})</span> : null}
              </label>
            ))}
          </div>
        </div>
      </div>

      <Field label="Notes">
        <textarea className="input" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>

      <ErrorBanner error={error} />
      <div className="flex justify-end gap-2 pt-2">
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? "Saving…" : "Create technician"}
        </button>
      </div>
    </form>
  );
}

export default function TechniciansPage() {
  const { hasPermission } = useAuth();
  const { data, error, setError, q, setQ, filters, setFilters, setPage, reload } = useList<TechnicianRow>("/api/technicians");
  const skills = useCatalog<CatalogRef>("/api/catalogs/skills");
  const serviceAreas = useCatalog<CatalogRef>("/api/catalogs/service-areas");
  const specializations = useCatalog<CatalogRef>("/api/catalogs/skills");

  const [showNew, setShowNew] = useState(false);
  const [statusTarget, setStatusTarget] = useState<TechnicianRow | null>(null);
  const [statusValue, setStatusValue] = useState("ACTIVE");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const canCreate = hasPermission("technicians.create");
  const canChangeStatus = hasPermission("technicians.archive");

  const setFilter = (key: string, value: string) => setFilters({ ...filters, [key]: value });

  const createTechnician = async (payload: TechnicianFormPayload) => {
    setBusy(true);
    setError(null);
    try {
      await api("/api/technicians", {
        method: "POST",
        body: JSON.stringify({
          fullName: payload.fullName,
          nameAr: payload.nameAr || undefined,
          nameEn: payload.nameEn || undefined,
          mobile: payload.mobile,
          whatsapp: payload.whatsapp || undefined,
          email: payload.email || undefined,
          technicianType: payload.technicianType,
          specializationId: payload.specializationId || undefined,
          joiningDate: payload.joiningDate ? new Date(payload.joiningDate).toISOString() : undefined,
          emergencyContactName: payload.emergencyContactName || undefined,
          emergencyContactPhone: payload.emergencyContactPhone || undefined,
          notes: payload.notes || undefined,
          skillIds: payload.skillIds,
          serviceAreaIds: payload.serviceAreaIds,
        }),
      });
      setShowNew(false);
      setNotice("Technician created.");
      reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const changeStatus = async () => {
    if (!statusTarget) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/technicians/${statusTarget.id}/status`, {
        method: "PATCH",
        body: JSON.stringify({ status: statusValue }),
      });
      setNotice(`Status of ${statusTarget.fullName} changed to ${humanize(statusValue)}.`);
      setStatusTarget(null);
      reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <PageHeader title="Technicians" subtitle="Manage technician master records, skills and service areas.">
        {canCreate ? (
          <button
            className="btn-primary"
            onClick={() => {
              setError(null);
              setShowNew(true);
            }}
          >
            + New technician
          </button>
        ) : null}
      </PageHeader>

      {notice ? <SuccessBanner>{notice}</SuccessBanner> : null}

      <div className="card overflow-hidden">
        <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 px-4 py-3">
          <input
            className="input max-w-xs"
            placeholder="Search code or name…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <select
            className="input max-w-[10rem]"
            value={filters.technicianType ?? ""}
            onChange={(e) => setFilter("technicianType", e.target.value)}
          >
            <option value="">All types</option>
            {TECHNICIAN_TYPES.map((t) => (
              <option key={t} value={t}>
                {humanize(t)}
              </option>
            ))}
          </select>
          <select
            className="input max-w-[10rem]"
            value={filters.status ?? ""}
            onChange={(e) => setFilter("status", e.target.value)}
          >
            <option value="">All statuses</option>
            {TECHNICIAN_STATUSES.map((s) => (
              <option key={s} value={s}>
                {humanize(s)}
              </option>
            ))}
          </select>
          <select
            className="input max-w-[12rem]"
            value={filters.specializationId ?? ""}
            onChange={(e) => setFilter("specializationId", e.target.value)}
          >
            <option value="">All specializations</option>
            {specializations.map((s) => (
              <option key={s.id} value={s.id}>
                {s.nameEn ?? s.code}
              </option>
            ))}
          </select>
          <span className="text-xs text-slate-400">{data?.total ?? 0} technicians</span>
        </div>

        {!data ? (
          error ? <ErrorBanner error={error} /> : <Spinner />
        ) : (
          <>
            {error ? <div className="px-4 pt-3"><ErrorBanner error={error} /></div> : null}
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-slate-50">
                  <tr>
                    <th className="table-th">Code</th>
                    <th className="table-th">Name</th>
                    <th className="table-th">Type</th>
                    <th className="table-th">Mobile</th>
                    <th className="table-th">Specialization</th>
                    <th className="table-th">Skills</th>
                    <th className="table-th">Status</th>
                    <th className="table-th text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.items.map((t) => (
                    <tr key={t.id} className="hover:bg-slate-50">
                      <td className="table-td">
                        <Link className="font-medium text-blue-700 hover:underline" to={`/technicians/${t.id}`}>
                          {t.code}
                        </Link>
                      </td>
                      <td className="table-td">
                        <Link className="block font-medium text-slate-700 hover:underline" to={`/technicians/${t.id}`}>
                          {t.fullName}
                        </Link>
                        {t.nameAr ? <span className="text-xs text-slate-400" dir="rtl">{t.nameAr}</span> : null}
                      </td>
                      <td className="table-td whitespace-nowrap text-slate-500">{humanize(t.technicianType)}</td>
                      <td className="table-td whitespace-nowrap text-slate-500">{t.mobile}</td>
                      <td className="table-td text-slate-500">
                        {t.specialization ? (t.specialization.nameEn ?? t.specialization.code) : "—"}
                      </td>
                      <td className="table-td text-slate-500">{t.skills.length}</td>
                      <td className="table-td">
                        <Chip value={t.status} />
                      </td>
                      <td className="table-td text-right">
                        <div className="flex justify-end gap-1">
                          {canChangeStatus ? (
                            <button
                              className="btn-secondary !px-2.5 !py-1 text-xs"
                              onClick={() => {
                                setError(null);
                                setStatusValue(t.status);
                                setStatusTarget(t);
                              }}
                            >
                              Status
                            </button>
                          ) : null}
                          <Link className="btn-secondary !px-2.5 !py-1 text-xs" to={`/technicians/${t.id}`}>
                            View
                          </Link>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {data.items.length === 0 ? <EmptyRow colSpan={8} label="No technicians found" /> : null}
                </tbody>
              </table>
            </div>
            <Pagination page={data.page} limit={data.limit} total={data.total} onPageChange={setPage} />
          </>
        )}
      </div>

      {showNew ? (
        <Modal title="New technician" onClose={() => setShowNew(false)} wide>
          <TechnicianForm
            skills={skills}
            serviceAreas={serviceAreas}
            specializations={specializations}
            onSubmit={createTechnician}
            onClose={() => setShowNew(false)}
            busy={busy}
            error={error}
          />
        </Modal>
      ) : null}

      {statusTarget ? (
        <Modal title={`Change status — ${statusTarget.fullName}`} onClose={() => setStatusTarget(null)}>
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
                    <input
                      type="radio"
                      name="technician-status"
                      checked={statusValue === s}
                      onChange={() => setStatusValue(s)}
                    />
                    {humanize(s)}
                  </label>
                ))}
              </div>
            </Field>
            <ErrorBanner error={error} />
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" className="btn-secondary" onClick={() => setStatusTarget(null)} disabled={busy}>
                Cancel
              </button>
              <button type="submit" className="btn-primary" disabled={busy}>
                {busy ? "Saving…" : "Save status"}
              </button>
            </div>
          </form>
        </Modal>
      ) : null}
    </div>
  );
}
