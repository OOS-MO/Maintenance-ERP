// Shared building blocks for PART 03 operations pages. Extends the
// PART 01/02 visual identity (same badge/table/button classes).
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { api, openStoredFile, uploadTo } from "../api/client";
import { Chip, humanize } from "./master";
import { Modal, Spinner } from "./ui";

// ------------------------- Status & priority chips -------------------------

const OPS_TONES: Record<string, string> = {
  // request / work-order statuses
  NEW: "bg-blue-50 text-blue-700",
  UNDER_REVIEW: "bg-blue-50 text-blue-700",
  AWAITING_CUSTOMER_INFORMATION: "bg-amber-100 text-amber-700",
  INSPECTION_REQUIRED: "bg-amber-100 text-amber-700",
  READY_FOR_OPERATIONAL_APPROVAL: "bg-indigo-50 text-indigo-700",
  PENDING_COMMERCIAL_APPROVAL: "bg-purple-50 text-purple-700",
  APPROVED_FOR_EXECUTION: "bg-emerald-100 text-emerald-700",
  CONVERTED_TO_WORK_ORDER: "bg-emerald-100 text-emerald-700",
  DRAFT: "bg-slate-100 text-slate-600",
  PENDING_APPROVAL: "bg-amber-100 text-amber-700",
  APPROVED: "bg-emerald-100 text-emerald-700",
  READY_FOR_ASSIGNMENT: "bg-indigo-50 text-indigo-700",
  ASSIGNED: "bg-indigo-50 text-indigo-700",
  SCHEDULED: "bg-blue-50 text-blue-700",
  ACCEPTED_BY_TECHNICIAN: "bg-blue-50 text-blue-700",
  IN_PROGRESS: "bg-blue-50 text-blue-700",
  ON_HOLD: "bg-amber-100 text-amber-700",
  PENDING_CUSTOMER: "bg-amber-100 text-amber-700",
  PENDING_PARTS: "bg-amber-100 text-amber-700",
  COMPLETED: "bg-emerald-100 text-emerald-700",
  PENDING_VERIFICATION: "bg-purple-50 text-purple-700",
  VERIFIED: "bg-emerald-100 text-emerald-700",
  CLOSED: "bg-slate-200 text-slate-600",
  REJECTED: "bg-red-100 text-red-700",
  CANCELLED: "bg-slate-200 text-slate-600",
  // assignment statuses
  PENDING_ACCEPTANCE: "bg-amber-100 text-amber-700",
  REASSIGNED: "bg-slate-200 text-slate-600",
  ENDED: "bg-slate-200 text-slate-600",
  SUBMITTED: "bg-emerald-100 text-emerald-700",
};

const PRIORITY_TONES: Record<string, string> = {
  LOW: "bg-slate-100 text-slate-600",
  NORMAL: "bg-blue-50 text-blue-700",
  HIGH: "bg-amber-100 text-amber-700",
  URGENT: "bg-orange-100 text-orange-700",
  EMERGENCY: "bg-red-100 text-red-700",
};

export function OpsChip({ value }: { value: string }) {
  return <span className={`badge ${OPS_TONES[value] ?? "bg-slate-100 text-slate-600"}`}>{humanize(value)}</span>;
}

export function PriorityChip({ value }: { value: string }) {
  return <span className={`badge ${PRIORITY_TONES[value] ?? "bg-slate-100 text-slate-600"}`}>{humanize(value)}</span>;
}

// ------------------------- Layout helpers -------------------------

export function SectionCard({ title, subtitle, actions, children }: { title: string; subtitle?: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="card overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-800">{title}</h2>
          {subtitle ? <p className="text-xs text-slate-400">{subtitle}</p> : null}
        </div>
        {actions}
      </div>
      <div className="p-4">{children}</div>
    </section>
  );
}

export function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">{label}</div>
      <div className="text-sm text-slate-700">{children}</div>
    </div>
  );
}

export function Timeline({ items, emptyLabel = "Nothing recorded yet" }: { items: { id: string; at: string; title: string; body?: string | null }[]; emptyLabel?: string }) {
  if (items.length === 0) return <p className="text-sm text-slate-400">{emptyLabel}</p>;
  return (
    <ol className="space-y-3">
      {items.map((ev) => (
        <li key={ev.id} className="relative border-l border-slate-200 pl-4">
          <span className="absolute -left-[5px] top-1.5 h-2.5 w-2.5 rounded-full bg-blue-600" />
          <div className="text-sm font-medium text-slate-700">{ev.title}</div>
          <div className="text-xs text-slate-400">{new Date(ev.at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}</div>
          {ev.body ? <div className="mt-1 whitespace-pre-wrap text-sm text-slate-500">{ev.body}</div> : null}
        </li>
      ))}
    </ol>
  );
}

// ------------------------- Data hooks -------------------------

/** Fetch a single resource with manual reload. */
export function useDetail<T>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const reload = useCallback(() => setNonce((n) => n + 1), []);
  useEffect(() => {
    let live = true;
    api<T>(path)
      .then((d) => live && (setData(d), setError(null)))
      .catch((e) => live && setError((e as Error).message));
    return () => {
      live = false;
    };
  }, [path, nonce]);
  return { data, error, setError, reload };
}

// ------------------------- Reasoned action dialog -------------------------

export function ReasonDialog({
  title,
  message,
  confirmLabel,
  reasonLabel,
  reasonRequired,
  danger,
  onConfirm,
  onCancel,
  busy,
}: {
  title: string;
  message: string;
  confirmLabel: string;
  reasonLabel: string;
  reasonRequired?: boolean;
  danger?: boolean;
  onConfirm: (reason: string) => void;
  onCancel: () => void;
  busy?: boolean;
}) {
  const [reason, setReason] = useState("");
  return (
    <Modal title={title} onClose={onCancel}>
      <div className="text-sm text-slate-600">{message}</div>
      <div className="mt-3">
        <label className="label">{reasonLabel}</label>
        <textarea className="input" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
      <div className="mt-5 flex justify-end gap-2">
        <button className="btn-secondary" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button
          className={danger ? "btn-danger" : "btn-primary"}
          onClick={() => onConfirm(reason.trim())}
          disabled={busy || (reasonRequired ?? true ? reason.trim().length === 0 : false)}
        >
          {busy ? "Working…" : confirmLabel}
        </button>
      </div>
    </Modal>
  );
}

// ------------------------- Attachment panel -------------------------

export interface AttachmentItem {
  id: string;
  notes: string | null;
  category: string;
  createdAt: string;
  file: { id: string; originalName: string; url: string; mimeType: string; sizeBytes: number };
}

const CATEGORIES = ["GENERAL", "PHOTO", "DOCUMENT", "BEFORE", "DURING", "AFTER", "REPORT"];

/** List + upload + detach for one entity (entityType + entityId). */
export function AttachmentPanel({ entityType, entityId, canWrite, onChanged }: { entityType: string; entityId: string; canWrite: boolean; onChanged?: () => void }) {
  const { data, error, reload } = useDetail<{ items: AttachmentItem[] }>(`/api/attachments/${entityType}/${entityId}`);
  const [category, setCategory] = useState("GENERAL");
  const [busy, setBusy] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // T4: content is fetched through the authenticated endpoint
  const openFile = async (a: AttachmentItem) => {
    setBusy(true);
    setUploadError(null);
    try {
      await openStoredFile(a.file.id, a.file.originalName);
    } catch (e) {
      setUploadError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const upload = async (file: File) => {
    setBusy(true);
    setUploadError(null);
    try {
      await uploadTo(`/api/attachments/${entityType}/${entityId}?category=${category}`, file);
      reload();
      onChanged?.();
    } catch (e) {
      setUploadError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const detach = async (id: string) => {
    setBusy(true);
    setUploadError(null);
    try {
      await api(`/api/attachments/${id}`, { method: "DELETE" });
      reload();
      onChanged?.();
    } catch (e) {
      setUploadError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      {canWrite ? (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <select className="input max-w-[10rem]" value={category} onChange={(e) => setCategory(e.target.value)}>
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {humanize(c)}
              </option>
            ))}
          </select>
          <input
            ref={fileRef}
            type="file"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) upload(f);
              e.target.value = "";
            }}
          />
          <button className="btn-secondary" onClick={() => fileRef.current?.click()} disabled={busy}>
            {busy ? "Uploading…" : "+ Attach file"}
          </button>
        </div>
      ) : null}
      {uploadError ? <ErrorLine text={uploadError} /> : null}
      {error ? <ErrorLine text={error} /> : null}
      {!data ? (
        <Spinner />
      ) : data.items.length === 0 ? (
        <p className="text-sm text-slate-400">No attachments.</p>
      ) : (
        <ul className="space-y-2">
          {data.items.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-100 px-3 py-2">
              <div className="min-w-0">
                <button
                  type="button"
                  onClick={() => openFile(a)}
                  disabled={busy}
                  className="truncate text-left text-sm font-medium text-blue-700 hover:underline disabled:opacity-50"
                  title={a.file.originalName}
                >
                  {a.file.originalName}
                </button>
                <div className="text-xs text-slate-400">
                  <Chip value={a.category} /> · {Math.max(1, Math.round(a.file.sizeBytes / 1024))} KB ·{" "}
                  {new Date(a.createdAt).toLocaleDateString("en-GB")}
                </div>
              </div>
              {canWrite ? (
                <button className="btn-secondary !px-2.5 !py-1 text-xs" onClick={() => detach(a.id)} disabled={busy}>
                  Detach
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ErrorLine({ text }: { text: string }) {
  return <div className="mb-2 rounded border border-red-200 bg-red-50 px-3 py-1.5 text-xs text-red-700">{text}</div>;
}
