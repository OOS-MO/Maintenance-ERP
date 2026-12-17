// Shared building blocks for PART 04 commercial pages. Follows the
// PART 01/02/03 visual identity (same badge/table/button classes).
import type { ReactNode } from "react";
import { humanize } from "./master";

// ------------------------- Quotation status chips -------------------------

const QUOTATION_TONES: Record<string, string> = {
  DRAFT: "bg-slate-100 text-slate-600",
  PENDING_INTERNAL_APPROVAL: "bg-amber-100 text-amber-700",
  READY_TO_SEND: "bg-indigo-50 text-indigo-700",
  SENT: "bg-blue-50 text-blue-700",
  CUSTOMER_APPROVED: "bg-emerald-100 text-emerald-700",
  CUSTOMER_REJECTED: "bg-red-100 text-red-700",
  EXPIRED: "bg-slate-200 text-slate-600",
  CANCELLED: "bg-slate-200 text-slate-600",
  SUPERSEDED: "bg-purple-50 text-purple-700",
  CONVERTED_TO_WORK_ORDER: "bg-emerald-100 text-emerald-700",
  // fee statuses
  PENDING: "bg-amber-100 text-amber-700",
  COLLECTED: "bg-emerald-100 text-emerald-700",
  DEDUCTED: "bg-emerald-100 text-emerald-700",
  WAIVED: "bg-purple-50 text-purple-700",
  ACTIVE: "bg-emerald-100 text-emerald-700",
  INACTIVE: "bg-slate-200 text-slate-600",
  ON_INSPECTION: "bg-amber-100 text-amber-700",
  NOT_PRICED: "bg-slate-100 text-slate-600",
  FIXED: "bg-blue-50 text-blue-700",
  RANGE: "bg-indigo-50 text-indigo-700",
};

export function CommercialChip({ value }: { value: string | null | undefined }) {
  if (!value) return <span className="badge bg-slate-100 text-slate-400">—</span>;
  return <span className={`badge ${QUOTATION_TONES[value] ?? "bg-slate-100 text-slate-600"}`}>{humanize(value)}</span>;
}

// ------------------------- Money formatting -------------------------

/** Decimal strings come from the API as canonical strings; render with
 * the currency code, never through floating point. */
export function fmtAmount(amount: string | { toString(): string } | null | undefined, currency: string | null | undefined): string {
  if (amount === null || amount === undefined) return "—";
  const value = typeof amount === "string" ? amount : amount.toString();
  const [int, frac] = value.split(".");
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${grouped}${frac ? "." + frac.slice(0, 2).padEnd(2, "0") : ".00"} ${currency ?? ""}`.trim();
}

// ------------------------- Layout helpers -------------------------

export function CommercialSectionCard({ title, subtitle, actions, children }: { title: string; subtitle?: string; actions?: ReactNode; children: ReactNode }) {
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

export const PRIORITIES = ["LOW", "NORMAL", "HIGH", "URGENT", "EMERGENCY"] as const;
export const QUOTATION_STATUSES = [
  "DRAFT",
  "PENDING_INTERNAL_APPROVAL",
  "READY_TO_SEND",
  "SENT",
  "CUSTOMER_APPROVED",
  "CUSTOMER_REJECTED",
  "EXPIRED",
  "CANCELLED",
  "SUPERSEDED",
  "CONVERTED_TO_WORK_ORDER",
] as const;
export const CHANNELS = ["PHONE", "WHATSAPP", "EMAIL", "SMS", "IN_PERSON", "OTHER"] as const;
export const LINE_TYPES = ["SERVICE", "LABOR", "PART", "INSPECTION_FEE", "SURCHARGE", "DISCOUNT", "OTHER"] as const;
