// Shared building blocks for PART 06 finance pages. Same visual
// identity as PART 01-05 (badge/table/button classes). Every action
// here calls a real backend endpoint - there are no simulated buttons.
import { type ReactNode, useEffect, useState } from "react";
import { api, openStoredFile, uploadTo } from "../api/client";
import { humanize } from "./master";
import { Modal } from "./ui";

// ------------------------- Status chips -------------------------
const FIN_TONES: Record<string, string> = {
  DRAFT: "bg-blue-50 text-blue-700",
  PENDING_APPROVAL: "bg-amber-100 text-amber-700",
  ISSUED: "bg-sky-100 text-sky-700",
  PARTIALLY_PAID: "bg-indigo-100 text-indigo-700",
  PARTIALLY_REFUNDED: "bg-indigo-100 text-indigo-700",
  PAID: "bg-emerald-100 text-emerald-700",
  APPROVED: "bg-emerald-100 text-emerald-700",
  POSTED: "bg-emerald-100 text-emerald-700",
  SETTLED: "bg-emerald-100 text-emerald-700",
  REFUNDED: "bg-slate-200 text-slate-600",
  CREDITED: "bg-teal-100 text-teal-700",
  REJECTED: "bg-red-100 text-red-700",
  REVERSED: "bg-purple-50 text-purple-700",
  VOID: "bg-slate-200 text-slate-600",
  CANCELLED: "bg-slate-200 text-slate-600",
  OPEN: "bg-amber-100 text-amber-700",
  ACTIVE: "bg-emerald-100 text-emerald-700",
  INACTIVE: "bg-slate-200 text-slate-600",
};

export function FinChip({ value }: { value: string | null | undefined }) {
  if (!value) return <span className="badge bg-slate-100 text-slate-400">-</span>;
  return <span className={`badge ${FIN_TONES[value] ?? "bg-slate-100 text-slate-600"}`}>{humanize(value)}</span>;
}

// ------------------------- Formatting -------------------------
export function money(value: string | number | null | undefined): string {
  const n = typeof value === "number" ? value : Number(value ?? 0);
  if (!Number.isFinite(n)) return String(value ?? "");
  return n.toLocaleString("en-EG", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function customerName(c: { firstName?: string | null; lastName?: string | null; companyName?: string | null; name?: string | null; code?: string } | null | undefined): string {
  if (!c) return "-";
  return c.companyName || c.name || [c.firstName, c.lastName].filter(Boolean).join(" ") || c.code || "-";
}

// ------------------------- Catalog hooks -------------------------
export interface OptionRow {
  id: string;
  code?: string;
  firstName?: string | null;
  lastName?: string | null;
  companyName?: string | null;
  name?: string | null;
  nameEn?: string;
  fullName?: string;
  kind?: string;
  status?: string;
}

/** Fetch a list endpoint that returns {items} and keep it in state. */
export function useOptions(path: string | null): OptionRow[] {
  const [items, setItems] = useState<OptionRow[]>([]);
  useEffect(() => {
    if (!path) return;
    let live = true;
    api<{ items: OptionRow[] }>(path)
      .then((r) => live && setItems(r.items ?? []))
      .catch(() => live && setItems([]));
    return () => {
      live = false;
    };
  }, [path]);
  return items;
}

export function customerOptionLabel(o: OptionRow): string {
  return `${customerName(o)} (${o.code ?? ""})`;
}

// ------------------------- Reason dialog -------------------------
/** Small dialog that collects a required free-text reason (voids,
 * reversals, overrides). The caller performs the API call. */
export function ReasonDialog({
  title,
  message,
  confirmLabel,
  danger,
  minLength = 3,
  busy,
  onConfirm,
  onCancel,
  children,
}: {
  title: string;
  message?: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  minLength?: number;
  busy?: boolean;
  onConfirm: (reason: string) => void;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const [reason, setReason] = useState("");
  return (
    <Modal title={title} onClose={onCancel}>
      {message ? <div className="mb-3 text-sm text-slate-600">{message}</div> : null}
      {children}
      <label className="label mt-2">Reason (required, min {minLength} characters)</label>
      <textarea className="input" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
      <div className="mt-4 flex justify-end gap-2">
        <button className="btn-secondary" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button className={danger ? "btn-danger" : "btn-primary"} disabled={busy || reason.trim().length < minLength} onClick={() => onConfirm(reason.trim())}>
          {busy ? "Working..." : confirmLabel}
        </button>
      </div>
    </Modal>
  );
}

// ------------------------- Attachments -------------------------
export interface AttachmentRow {
  id: string;
  category: string;
  createdAt: string;
  file: { id: string; originalName: string; mimeType: string; sizeBytes: number };
}

/** List + upload attachments of a finance document (supplier bills,
 * expenses, invoices, receipts). Backend enforces the write permission
 * of the owning module and files.upload. */
export function AttachmentPanel({ entityType, entityId, onChanged, category = "PAYMENT_PROOF" }: { entityType: string; entityId: string; onChanged?: () => void; category?: string }) {
  const [items, setItems] = useState<AttachmentRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () =>
    api<{ items: AttachmentRow[] }>(`/api/attachments/${entityType}/${entityId}`)
      .then((r) => setItems(r.items))
      .catch((e: Error) => setError(e.message));
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entityType, entityId]);
  return (
    <div>
      {error ? <div className="mb-2 text-xs text-red-700">{error}</div> : null}
      {items.length === 0 ? <p className="text-xs text-slate-400">No attachments yet.</p> : null}
      <ul className="space-y-1">
        {items.map((a) => (
          <li key={a.id} className="flex items-center justify-between rounded border border-slate-100 px-2 py-1 text-xs">
            <button className="truncate text-blue-700 hover:underline" onClick={() => openStoredFile(a.file.id, a.file.originalName).catch((e: Error) => setError(e.message))}>
              {a.file.originalName}
            </button>
            <span className="text-slate-400">{humanize(a.category)}</span>
          </li>
        ))}
      </ul>
      <label className="btn-secondary mt-2 inline-flex cursor-pointer !py-1.5 text-xs">
        {busy ? "Uploading..." : "+ Attach file"}
        <input
          type="file"
          className="hidden"
          disabled={busy}
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (!f) return;
            setBusy(true);
            setError(null);
            try {
              await uploadTo(`/api/attachments/${entityType}/${entityId}?category=${encodeURIComponent(category)}`, f);
              await load();
              onChanged?.();
            } catch (err) {
              setError((err as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        />
      </label>
    </div>
  );
}

// ------------------------- Journal link -------------------------
export function JournalLink({ id, number }: { id?: string | null; number?: string | null }) {
  if (!id) return <span className="text-xs text-slate-400">-</span>;
  return (
    <a className="font-mono text-xs text-blue-700 hover:underline" href={`/accounting/journal-entries/${id}`}>
      {number ?? "journal"}
    </a>
  );
}

/** Run an async action with busy/error handling (real API call). */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, run };
}

// ------------------------- Simple detail drawer -------------------------
export function Drawer({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-slate-900/30" onClick={onClose}>
      <div className={`h-full w-full overflow-y-auto bg-white shadow-2xl ${wide ? "max-w-3xl" : "max-w-xl"}`} onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <div className="sticky top-0 flex items-center justify-between border-b border-slate-200 bg-white px-5 py-3">
          <h2 className="text-sm font-semibold text-slate-800">{title}</h2>
          <button className="rounded p-1 text-slate-400 hover:bg-slate-100" onClick={onClose} aria-label="Close">
            x
          </button>
        </div>
        <div className="px-5 py-4">{children}</div>
      </div>
    </div>
  );
}

export function KV({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-4 border-b border-slate-100 py-1.5 text-sm">
      <span className="text-slate-500">{label}</span>
      <span className="text-right text-slate-800">{children}</span>
    </div>
  );
}
