// Shared building blocks for PART 02 master-data pages.
// Follows the PART 01 visual identity (same table/badge classes).
import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../api/client";

export interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  limit: number;
}

/**
 * Search + filter + pagination state shared by every master-data list
 * page. Mirrors the backend list endpoints (q, page, limit, sortBy...).
 */
export function useList<T>(base: string, defaultLimit = 10) {
  const [data, setData] = useState<Paged<T> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [q, setQRaw] = useState("");
  const [filters, setFiltersRaw] = useState<Record<string, string>>({});
  const [nonce, setNonce] = useState(0);

  const setQ = useCallback((v: string) => {
    setPage(1);
    setQRaw(v);
  }, []);
  const setFilters = useCallback((f: Record<string, string>) => {
    setPage(1);
    setFiltersRaw(f);
  }, []);
  const reload = useCallback(() => setNonce((n) => n + 1), []);

  const qs = useMemo(() => {
    const params = new URLSearchParams({ page: String(page), limit: String(defaultLimit) });
    if (q) params.set("q", q);
    for (const [k, v] of Object.entries(filters)) if (v) params.set(k, v);
    return params.toString();
  }, [page, q, filters, nonce, defaultLimit]);

  useEffect(() => {
    let live = true;
    // keep previous rows visible while refetching (no flicker; matches PART 01 UX)
    api<Paged<T>>(`${base}?${qs}`)
      .then((d) => live && (setData(d), setError(null)))
      .catch((e) => live && setError((e as Error).message));
    return () => {
      live = false;
    };
    // nonce: explicit reload trigger even when the query string is identical
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base, qs, nonce]);

  return { data, error, setError, page, setPage, q, setQ, filters, setFilters, reload, limit: defaultLimit };
}

const TONES: Record<string, string> = {
  ACTIVE: "bg-emerald-100 text-emerald-700",
  INACTIVE: "bg-slate-200 text-slate-600",
  ARCHIVED: "bg-slate-200 text-slate-600",
  SUSPENDED: "bg-red-100 text-red-700",
  ON_LEAVE: "bg-amber-100 text-amber-700",
  UNAVAILABLE: "bg-amber-100 text-amber-700",
  PENDING: "bg-amber-100 text-amber-700",
  PENDING_APPROVAL: "bg-amber-100 text-amber-700",
  APPROVED: "bg-emerald-100 text-emerald-700",
  REJECTED: "bg-red-100 text-red-700",
  CANCELLED: "bg-slate-200 text-slate-600",
  DRAFT: "bg-blue-50 text-blue-700",
  ACTIVE_: "bg-emerald-100 text-emerald-700",
};

export function humanize(value: string): string {
  return value
    .replace(/_/g, " ")
    .toLowerCase()
    .replace(/^\w/, (c) => c.toUpperCase());
}

export function Chip({ value, className }: { value: string; className?: string }) {
  const tone = TONES[value] ?? "bg-slate-100 text-slate-600";
  return <span className={`badge ${className ?? tone}`}>{humanize(value)}</span>;
}

export function PageHeader({ title, subtitle, children }: { title: string; subtitle?: string; children?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 className="text-xl font-semibold text-slate-800">{title}</h1>
        {subtitle ? <p className="text-sm text-slate-500">{subtitle}</p> : null}
      </div>
      {children}
    </div>
  );
}

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-GB", { year: "numeric", month: "short", day: "numeric" });
}

export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
}

export function fmtMoney(amount: number, currency: string): string {
  return `${amount.toLocaleString("en-EG", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`;
}

export function EmptyRow({ colSpan, label = "No records found" }: { colSpan: number; label?: string }) {
  return (
    <tr>
      <td className="table-td py-8 text-center text-slate-400" colSpan={colSpan}>
        {label}
      </td>
    </tr>
  );
}

/** Options for a <select> fed by a plain catalog endpoint ({items}). */
export function useCatalog<T extends { id: string }>(path: string) {
  const [items, setItems] = useState<T[]>([]);
  useEffect(() => {
    api<{ items: T[] }>(path)
      .then((r) => setItems(r.items ?? []))
      .catch(() => setItems([]));
  }, [path]);
  return items;
}
