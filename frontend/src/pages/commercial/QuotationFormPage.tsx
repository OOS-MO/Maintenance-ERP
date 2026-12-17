// PART 04 §16-5: Quotation create/edit form. SERVICE line prices are
// resolved server-side (preview via POST /api/pricing/rules/evaluate);
// totals are always computed by the server with Decimal - the local
// preview here is informational only.
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { api, uploadFile } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ErrorBanner, Field, Spinner } from "../../components/ui";
import { PageHeader, useCatalog } from "../../components/master";
import { CommercialChip, fmtAmount, LINE_TYPES, PRIORITIES } from "../../components/commercial";
import { SectionCard } from "../../components/ops";

type LineType = (typeof LINE_TYPES)[number];

interface PriceSnapshot {
  priceType: "FIXED" | "RANGE" | "ON_INSPECTION" | "NOT_PRICED";
  basePrice: string | null;
  minPrice: string | null;
  maxPrice: string | null;
  finalUnitPrice: string;
  surchargePercent: number;
  surchargeMatches: { code: string; nameEn: string; nameAr: string | null; percent: number; type: string }[];
  technicianFinalPrice: string | null;
  pricedUrgent: boolean;
}

interface LineDraft {
  key: number;
  lineType: LineType;
  description: string;
  quantity: string;
  unitPrice: string;
  taxRate: string;
  serviceId: string;
  inventoryItemId: string;
  inspectionFeeId: string;
  supplierId: string;
  supplierInvoiceFileId: string;
  supplierInvoiceFileName: string;
  internalCost: string;
  technicianFinalPrice: string;
  priceOverride: boolean;
  overrideReason: string;
  snapshot: PriceSnapshot | null;
  evalError: string | null;
  evalCode: string | null;
  resolving: boolean;
}

interface QuotationDetailForEdit {
  id: string;
  quotationNumber: string;
  revision: number;
  status: string;
  serviceRequestId: string | null;
  customerId: string;
  propertyId: string;
  unit: string | null;
  categoryId: string;
  serviceId: string | null;
  priority: string;
  currency: string;
  scheduledFor: string | null;
  validUntil: string | null;
  warrantyDays: number | null;
  notesInternal: string | null;
  notesCustomer: string | null;
  terms: string | null;
  lines: {
    id: string;
    lineType: LineType;
    serviceId: string | null;
    inventoryItemId: string | null;
    inspectionFeeId: string | null;
    description: string;
    quantity: string;
    unitPrice: string;
    taxRate: string | null;
    supplierId: string | null;
    supplierInvoiceFileId: string | null;
    internalCost: string | null;
    priceSnapshot: Record<string, unknown> | null;
  }[];
}

interface Customer {
  id: string;
  code: string;
  firstName: string | null;
  lastName: string | null;
  companyName: string | null;
}
interface Property {
  id: string;
  code: string;
  name: string;
  customerId: string;
}
interface Category {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string | null;
}
interface Service {
  id: string;
  code: string;
  nameEn: string;
  categoryId: string;
}
interface Supplier {
  id: string;
  code: string;
  name: string;
}
interface InventoryItem {
  id: string;
  code: string;
  nameEn: string;
}
interface FeeOption {
  id: string;
  feeNumber: string;
  amount: string;
  currency: string;
  status: string;
  customer: { id: string; firstName: string | null; lastName: string | null; companyName: string | null };
}

const EDITABLE_STATUSES = new Set(["DRAFT", "PENDING_INTERNAL_APPROVAL"]);
const NEGATIVE_DECIMAL = /^-\d+(\.\d{1,2})?$/;

let lineKeySeq = 1;
const newLine = (lineType: LineType = "SERVICE"): LineDraft => ({
  key: lineKeySeq++,
  lineType,
  description: "",
  quantity: "1",
  unitPrice: "",
  taxRate: "",
  serviceId: "",
  inventoryItemId: "",
  inspectionFeeId: "",
  supplierId: "",
  supplierInvoiceFileId: "",
  supplierInvoiceFileName: "",
  internalCost: "",
  technicianFinalPrice: "",
  priceOverride: false,
  overrideReason: "",
  snapshot: null,
  evalError: null,
  evalCode: null,
  resolving: false,
});

const emptyHeader = {
  customerId: "",
  propertyId: "",
  unit: "",
  categoryId: "",
  serviceId: "",
  priority: "NORMAL",
  scheduledFor: "",
  currency: "EGP",
  validUntil: "",
  warrantyDays: "",
  notesInternal: "",
  notesCustomer: "",
  terms: "",
};

/** ISO string -> value usable in a datetime-local input (local time). */
function toLocalInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const fromLocalInput = (v: string): string | undefined => (v ? new Date(v).toISOString() : undefined);

/** Exact decimal-string parsing to a scaled integer (no float parsing of amounts). */
function scaled(v: string, scale: number): number | null {
  const m = /^(-)?(\d+)(?:\.(\d*))?$/.exec(v.trim());
  if (!m) return null;
  const sign = m[1] ? -1 : 1;
  const frac = (m[3] ?? "").slice(0, scale).padEnd(scale, "0");
  return sign * Number(`${m[2]}${frac}`);
}

/** Render a 5-decimal-scaled integer (price cents x qty mills) as "x.yz". */
function fmtScaled5(n: number): string {
  const neg = n < 0;
  const abs = Math.round(Math.abs(n));
  const s = String(abs).padStart(6, "0");
  return `${neg ? "-" : ""}${s.slice(0, -5)}.${s.slice(-5, -3)}`;
}

const customerLabel = (c: { firstName: string | null; lastName: string | null; companyName: string | null }) =>
  c.companyName ?? `${c.firstName ?? ""} ${c.lastName ?? ""}`.trim();

export default function QuotationFormPage() {
  const { id } = useParams<{ id: string }>();
  const editMode = Boolean(id);
  const navigate = useNavigate();
  const { hasPermission } = useAuth();
  const canOverridePrice = hasPermission("quotations.price.override");
  const canApplyDiscount = hasPermission("quotations.discount.apply");
  const canOverrideDiscount = hasPermission("quotations.discount.override");

  const customers = useCatalog<Customer>("/api/customers?limit=100");
  const properties = useCatalog<Property>("/api/properties?limit=100");
  const categories = useCatalog<Category>("/api/services/categories?limit=100");
  const services = useCatalog<Service>("/api/services?limit=100");
  const suppliers = useCatalog<Supplier>("/api/suppliers?limit=100");
  const inventoryItems = useCatalog<InventoryItem>("/api/inventory?limit=100");

  const [header, setHeader] = useState(emptyHeader);
  const [lines, setLines] = useState<LineDraft[]>([newLine()]);
  const [loading, setLoading] = useState(editMode);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [immutable, setImmutable] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [linkedServiceRequestId, setLinkedServiceRequestId] = useState<string | null>(null);
  const [fees, setFees] = useState<FeeOption[]>([]);
  const [feesError, setFeesError] = useState<string | null>(null);

  // PENDING + COLLECTED fees (the only statuses includable in a quotation)
  useEffect(() => {
    let live = true;
    Promise.all([
      api<{ items: FeeOption[] }>("/api/inspection-fees?status=PENDING&limit=100"),
      api<{ items: FeeOption[] }>("/api/inspection-fees?status=COLLECTED&limit=100"),
    ])
      .then(([pending, collected]) => live && setFees([...pending.items, ...collected.items]))
      .catch((e) => live && setFeesError((e as Error).message));
    return () => {
      live = false;
    };
  }, []);

  // Edit mode: load the quotation and prefill everything
  useEffect(() => {
    if (!editMode || !id) return;
    let live = true;
    setLoading(true);
    api<QuotationDetailForEdit>(`/api/quotations/${id}`)
      .then((q) => {
        if (!live) return;
        setLinkedServiceRequestId(q.serviceRequestId);
        setImmutable(!EDITABLE_STATUSES.has(q.status));
        setHeader({
          customerId: q.customerId,
          propertyId: q.propertyId,
          unit: q.unit ?? "",
          categoryId: q.categoryId,
          serviceId: q.serviceId ?? "",
          priority: q.priority,
          scheduledFor: toLocalInput(q.scheduledFor),
          currency: q.currency,
          validUntil: toLocalInput(q.validUntil),
          warrantyDays: q.warrantyDays !== null ? String(q.warrantyDays) : "",
          notesInternal: q.notesInternal ?? "",
          notesCustomer: q.notesCustomer ?? "",
          terms: q.terms ?? "",
        });
        // Auto fee-deduction DISCOUNT lines are regenerated by the server
        // from the INSPECTION_FEE line (D4) - never re-send them as manual
        // discount lines.
        setLines(
          q.lines
            .filter(
              (l) =>
                !(l.lineType === "DISCOUNT" && (l.priceSnapshot as { type?: string } | null)?.type === "INSPECTION_FEE_DEDUCTION")
            )
            .map((l) => fromDetailLine(l))
        );
      })
      .catch((e) => live && setLoadError((e as Error).message))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  if (editMode && loading) return <Spinner label="Loading quotation…" />;
  if (editMode && loadError) {
    return (
      <div>
        <PageHeader title="Edit quotation" subtitle="The quotation could not be loaded." />
        <ErrorBanner error={loadError} />
        <Link className="btn-secondary" to="/commercial/quotations">Back to quotations</Link>
      </div>
    );
  }

  const patchLine = (key: number, patch: Partial<LineDraft>) =>
    setLines((arr) => arr.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  const removeLine = (key: number) =>
    setLines((arr) => (arr.length <= 1 ? arr : arr.filter((l) => l.key !== key)));

  const customerProperties = properties.filter((p) => !header.customerId || p.customerId === header.customerId);
  const categoryServices = services.filter((s) => !header.categoryId || s.categoryId === header.categoryId);
  const customerFees = fees.filter((f) => !header.customerId || f.customer.id === header.customerId);

  // ---- local informational totals (the server recomputes with Decimal) ----
  const estimate = useMemo(() => {
    let total = 0;
    for (const l of lines) {
      const qty = scaled(l.quantity || "1", 3);
      if (qty === null) continue;
      if (l.lineType === "SERVICE") {
        if (!l.snapshot) continue;
        const unit = scaled(l.snapshot.finalUnitPrice, 2);
        if (unit === null) continue;
        total += unit * qty;
      } else {
        const unit = scaled(l.unitPrice || "0", 2);
        if (unit === null) continue;
        total += unit * qty;
      }
    }
    return total;
  }, [lines]);

  const buildPayload = (): Record<string, unknown> | string => {
    if (!header.customerId) return "Select a customer.";
    if (!header.propertyId) return "Select a property.";
    if (!header.categoryId) return "Select a category.";
    if (lines.length === 0) return "Add at least one line.";
    const payloadLines: Record<string, unknown>[] = [];
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      const base: Record<string, unknown> = {
        lineType: l.lineType,
        description: l.description.trim(),
        quantity: (l.quantity.trim() || "1"),
        sortOrder: i,
      };
      if (!base.description) return `Line ${i + 1}: a description is required.`;
      if (l.taxRate.trim()) base.taxRate = l.taxRate.trim();

      if (l.lineType === "SERVICE") {
        if (!l.serviceId) return `Line ${i + 1}: select the catalog service.`;
        base.serviceId = l.serviceId;
        if (l.technicianFinalPrice.trim()) base.technicianFinalPrice = l.technicianFinalPrice.trim();
        if (l.priceOverride) {
          if (!canOverridePrice) return `Line ${i + 1}: you do not hold quotations.price.override.`;
          if (!l.overrideReason.trim()) return `Line ${i + 1}: out-of-range overrides require a reason.`;
          base.priceOverride = true;
          base.overrideReason = l.overrideReason.trim();
        }
        if (l.internalCost.trim()) base.internalCost = l.internalCost.trim();
        // unitPrice is deliberately NOT sent: the server resolves it from the price list
      } else if (l.lineType === "INSPECTION_FEE") {
        if (!l.inspectionFeeId) return `Line ${i + 1}: select the inspection fee.`;
        base.inspectionFeeId = l.inspectionFeeId;
        base.unitPrice = l.unitPrice.trim() || "0";
      } else if (l.lineType === "DISCOUNT") {
        if (!canApplyDiscount) return `Line ${i + 1}: applying discounts requires the quotations.discount.apply permission.`;
        if (!NEGATIVE_DECIMAL.test(l.unitPrice.trim())) return `Line ${i + 1}: discount amounts must be negative (e.g. -50.00).`;
        base.unitPrice = l.unitPrice.trim();
        if (l.overrideReason.trim()) base.overrideReason = l.overrideReason.trim();
      } else {
        if (!/^\d+(\.\d{1,2})?$/.test(l.unitPrice.trim() || "0")) return `Line ${i + 1}: unit price must be a non-negative decimal.`;
        base.unitPrice = l.unitPrice.trim() || "0";
        if (l.lineType === "PART") {
          if (l.inventoryItemId) base.inventoryItemId = l.inventoryItemId;
          if (l.supplierId) base.supplierId = l.supplierId;
          if (l.supplierInvoiceFileId) base.supplierInvoiceFileId = l.supplierInvoiceFileId;
          if (l.internalCost.trim()) base.internalCost = l.internalCost.trim();
        }
      }
      payloadLines.push(base);
    }

    const payload: Record<string, unknown> = {
      customerId: header.customerId,
      propertyId: header.propertyId,
      categoryId: header.categoryId,
      priority: header.priority,
      currency: header.currency.trim().toUpperCase() || "EGP",
      lines: payloadLines,
      notesInternal: header.notesInternal,
      notesCustomer: header.notesCustomer,
      terms: header.terms,
    };
    if (header.unit.trim()) payload.unit = header.unit.trim();
    if (header.serviceId) payload.serviceId = header.serviceId;
    if (header.scheduledFor) payload.scheduledFor = fromLocalInput(header.scheduledFor);
    if (header.validUntil) payload.validUntil = fromLocalInput(header.validUntil);
    if (header.warrantyDays.trim()) payload.warrantyDays = Number(header.warrantyDays);
    if (editMode && linkedServiceRequestId) payload.serviceRequestId = linkedServiceRequestId;
    return payload;
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setSaveError(null);
    const payload = buildPayload();
    if (typeof payload === "string") {
      setSaveError(payload);
      return;
    }
    setBusy(true);
    try {
      if (editMode) {
        await api(`/api/quotations/${id}`, { method: "PATCH", body: JSON.stringify(payload) });
        navigate(`/commercial/quotations/${id}`);
      } else {
        const created = await api<{ id: string }>("/api/quotations", { method: "POST", body: JSON.stringify(payload) });
        navigate(`/commercial/quotations/${created.id}`);
      }
    } catch (err) {
      setSaveError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={editMode ? "Edit quotation" : "New quotation / عرض سعر جديد"}
        subtitle={
          editMode
            ? `Editing is allowed only while the quotation is DRAFT or pending internal approval - after that create a new revision.`
            : "SERVICE line prices are resolved by the server from the price list + surcharge rules; totals are always server-computed."
        }
      >
        <Link className="btn-secondary" to={editMode ? `/commercial/quotations/${id}` : "/commercial/quotations"}>
          {editMode ? "Back to quotation" : "Back to quotations"}
        </Link>
      </PageHeader>

      {immutable ? (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          This quotation is immutable - create a new revision instead (the form is read-only).
        </div>
      ) : null}

      <ErrorBanner error={saveError} />
      {feesError ? <ErrorBanner error={feesError} /> : null}

      <form onSubmit={save}>
        <fieldset disabled={immutable} className="space-y-6">
          {/* ---------------- a) header ---------------- */}
          <SectionCard title="Quotation header" subtitle="Customer, property, category and scheduling context">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <Field label="Customer">
                <select
                  className="input"
                  required
                  value={header.customerId}
                  onChange={(e) => setHeader({ ...header, customerId: e.target.value, propertyId: "" })}
                >
                  <option value="">Select a customer…</option>
                  {customers.map((c) => (
                    <option key={c.id} value={c.id}>{customerLabel(c)} ({c.code})</option>
                  ))}
                </select>
              </Field>
              <Field label="Property">
                <select className="input" required disabled={!header.customerId} value={header.propertyId} onChange={(e) => setHeader({ ...header, propertyId: e.target.value })}>
                  <option value="">Select a property…</option>
                  {customerProperties.map((p) => (
                    <option key={p.id} value={p.id}>{p.name} ({p.code})</option>
                  ))}
                </select>
              </Field>
              <Field label="Unit (optional)">
                <input className="input" placeholder="e.g. Villa 12 / apartment 3" value={header.unit} onChange={(e) => setHeader({ ...header, unit: e.target.value })} />
              </Field>
              <Field label="Category">
                <select className="input" required value={header.categoryId} onChange={(e) => setHeader({ ...header, categoryId: e.target.value, serviceId: "" })}>
                  <option value="">Select a category…</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>{c.nameEn}</option>
                  ))}
                </select>
              </Field>
              <Field label="Service (optional)">
                <select className="input" value={header.serviceId} onChange={(e) => setHeader({ ...header, serviceId: e.target.value })}>
                  <option value="">— none —</option>
                  {categoryServices.map((s) => (
                    <option key={s.id} value={s.id}>{s.nameEn}</option>
                  ))}
                </select>
              </Field>
              <Field label="Priority">
                <select className="input" value={header.priority} onChange={(e) => setHeader({ ...header, priority: e.target.value })}>
                  {PRIORITIES.map((p) => (
                    <option key={p} value={p}>{p.toLowerCase()}</option>
                  ))}
                </select>
              </Field>
              <Field label="Scheduled for">
                <input className="input" type="datetime-local" value={header.scheduledFor} onChange={(e) => setHeader({ ...header, scheduledFor: e.target.value })} />
              </Field>
              <Field label="Currency" hint="Base currency is EGP (Settings > Financial).">
                <input className="input" value={header.currency} onChange={(e) => setHeader({ ...header, currency: e.target.value.toUpperCase() })} />
              </Field>
              <Field label="Valid until" hint="Leave empty to use Settings > Pricing validity days (now + validity).">
                <input className="input" type="datetime-local" value={header.validUntil} onChange={(e) => setHeader({ ...header, validUntil: e.target.value })} />
              </Field>
              <Field label="Warranty (days)">
                <input className="input" type="number" min={0} max={3650} value={header.warrantyDays} onChange={(e) => setHeader({ ...header, warrantyDays: e.target.value })} />
              </Field>
            </div>
          </SectionCard>

          {/* ---------------- b) lines editor ---------------- */}
          <SectionCard
            title="Lines / البنود"
            subtitle="SERVICE prices are resolved from the price list; the technician's final price is required for RANGE services."
            actions={
              <button
                type="button"
                className="btn-secondary !px-3 !py-1.5 text-xs"
                onClick={() => setLines((arr) => [...arr, newLine()])}
              >
                + Add line
              </button>
            }
          >
            <div className="space-y-4">
              {lines.map((line, index) => (
                <LineEditor
                  key={line.key}
                  line={line}
                  index={index}
                  header={header}
                  categoryServices={categoryServices}
                  inventoryItems={inventoryItems}
                  suppliers={suppliers}
                  fees={customerFees}
                  canOverridePrice={canOverridePrice}
                  canApplyDiscount={canApplyDiscount}
                  canOverrideDiscount={canOverrideDiscount}
                  onPatch={(patch) => patchLine(line.key, patch)}
                  onRemove={() => removeLine(line.key)}
                  canRemove={lines.length > 1}
                />
              ))}
            </div>
          </SectionCard>

          {/* ---------------- c) notes ---------------- */}
          <SectionCard title="Notes & terms">
            <div className="grid gap-4 lg:grid-cols-3">
              <Field label="Internal notes (never printed)">
                <textarea className="input" rows={4} value={header.notesInternal} onChange={(e) => setHeader({ ...header, notesInternal: e.target.value })} />
              </Field>
              <Field label="Customer notes (printed)">
                <textarea className="input" rows={4} value={header.notesCustomer} onChange={(e) => setHeader({ ...header, notesCustomer: e.target.value })} />
              </Field>
              <Field label="Terms & conditions">
                <textarea className="input" rows={4} value={header.terms} onChange={(e) => setHeader({ ...header, terms: e.target.value })} />
              </Field>
            </div>
          </SectionCard>

          {/* ---------------- d) totals preview ---------------- */}
          <SectionCard title="Totals preview (informational)">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="text-lg font-semibold text-slate-800">
                {fmtAmount(fmtScaled5(estimate), header.currency.trim().toUpperCase() || "EGP")}
              </div>
              <p className="max-w-md text-xs text-slate-400">
                Local estimate before tax (positive lines + surcharge − discount). Final totals are computed by the server (Decimal) - this preview is informational only.
              </p>
            </div>
          </SectionCard>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              className="btn-secondary"
              onClick={() => navigate(editMode ? `/commercial/quotations/${id}` : "/commercial/quotations")}
              disabled={busy}
            >
              Cancel
            </button>
            <button type="submit" className="btn-primary" disabled={busy || immutable}>
              {busy ? "Saving…" : editMode ? "Save changes" : "Create quotation"}
            </button>
          </div>
        </fieldset>
      </form>
    </div>
  );
}

/** Map a loaded detail line back into an editable draft. */
function fromDetailLine(l: QuotationDetailForEdit["lines"][number]): LineDraft {
  const snap = (l.priceSnapshot ?? null) as PriceSnapshot | null;
  const draft = {
    ...newLine(l.lineType),
    description: l.description,
    quantity: l.quantity,
    unitPrice: l.unitPrice,
    taxRate: l.taxRate ?? "",
    serviceId: l.serviceId ?? "",
    inventoryItemId: l.inventoryItemId ?? "",
    inspectionFeeId: l.inspectionFeeId ?? "",
    supplierId: l.supplierId ?? "",
    supplierInvoiceFileId: l.supplierInvoiceFileId ?? "",
    supplierInvoiceFileName: "",
    internalCost: l.internalCost ?? "",
    technicianFinalPrice: snap?.technicianFinalPrice ?? "",
    snapshot: snap && snap.finalUnitPrice !== undefined ? snap : null,
  };
  return draft;
}

// ------------------------- one editable line -------------------------

function LineEditor({
  line,
  index,
  header,
  categoryServices,
  inventoryItems,
  suppliers,
  fees,
  canOverridePrice,
  canApplyDiscount,
  canOverrideDiscount,
  onPatch,
  onRemove,
  canRemove,
}: {
  line: LineDraft;
  index: number;
  header: { priority: string; scheduledFor: string };
  categoryServices: Service[];
  inventoryItems: InventoryItem[];
  suppliers: Supplier[];
  fees: FeeOption[];
  canOverridePrice: boolean;
  canApplyDiscount: boolean;
  canOverrideDiscount: boolean;
  onPatch: (patch: Partial<LineDraft>) => void;
  onRemove: () => void;
  canRemove: boolean;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  // Resolve the SERVICE price whenever the inputs that matter change.
  useEffect(() => {
    if (line.lineType !== "SERVICE" || !line.serviceId) return;
    let live = true;
    const t = setTimeout(async () => {
      onPatch({ resolving: true });
      try {
        const body: Record<string, unknown> = {
          serviceId: line.serviceId,
          priority: header.priority,
          quantity: line.quantity.trim() || "1",
        };
        if (header.scheduledFor) body.scheduledFor = fromLocalInput(header.scheduledFor);
        if (line.technicianFinalPrice.trim()) body.technicianFinalPrice = line.technicianFinalPrice.trim();
        const res = await api<{ snapshot: PriceSnapshot; lineTotal: string }>("/api/pricing/rules/evaluate", {
          method: "POST",
          body: JSON.stringify(body),
        });
        if (live) onPatch({ snapshot: res.snapshot, evalError: null, evalCode: null, resolving: false });
      } catch (err) {
        if (live) {
          const apiErr = err as Error & { code?: string };
          onPatch({ snapshot: null, evalError: apiErr.message, evalCode: apiErr.code ?? null, resolving: false });
        }
      }
    }, 350);
    return () => {
      live = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [line.lineType, line.serviceId, line.technicianFinalPrice, line.quantity, header.priority, header.scheduledFor]);

  const uploadInvoice = async (file: File) => {
    setUploading(true);
    setUploadError(null);
    try {
      const uploaded = await uploadFile(file);
      onPatch({ supplierInvoiceFileId: uploaded.id, supplierInvoiceFileName: uploaded.originalName });
    } catch (e) {
      setUploadError((e as Error).message);
    } finally {
      setUploading(false);
    }
  };

  const isRange = line.snapshot?.priceType === "RANGE";
  const outOfRange = line.evalError?.includes("PRICE_OUT_OF_RANGE") || line.evalCode === "PRICE_OUT_OF_RANGE";

  return (
    <div className="rounded-md border border-slate-200 p-4">
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">Line {index + 1}</span>
        <select
          className="input max-w-48"
          value={line.lineType}
          aria-label="Line type"
          onChange={(e) => {
            const lineType = e.target.value as LineType;
            const patch: Partial<LineDraft> = { lineType };
            if (lineType === "INSPECTION_FEE") patch.quantity = "1";
            if (lineType === "DISCOUNT") patch.unitPrice = line.unitPrice.startsWith("-") ? line.unitPrice : `-${line.unitPrice || "0"}`;
            onPatch(patch);
          }}
        >
          {LINE_TYPES.map((t) => (
            <option key={t} value={t}>{t.replace(/_/g, " ").toLowerCase()}</option>
          ))}
        </select>
        <div className="flex-1" />
        {canRemove ? (
          <button type="button" className="btn-danger !px-2.5 !py-1 text-xs" onClick={onRemove}>
            Remove
          </button>
        ) : null}
      </div>

      <div className="grid gap-3 lg:grid-cols-12">
        {line.lineType === "SERVICE" ? (
          <div className="lg:col-span-4">
            <Field label="Service (from the selected category)">
              <select className="input" required value={line.serviceId} onChange={(e) => onPatch({ serviceId: e.target.value })}>
                <option value="">Select a service…</option>
                {categoryServices.map((s) => (
                  <option key={s.id} value={s.id}>{s.nameEn}</option>
                ))}
              </select>
            </Field>
          </div>
        ) : null}

        {line.lineType === "INSPECTION_FEE" ? (
          <div className="lg:col-span-4">
            <Field label="Inspection fee (PENDING or COLLECTED)">
              <select
                className="input"
                required
                value={line.inspectionFeeId}
                onChange={(e) => {
                  const fee = fees.find((f) => f.id === e.target.value);
                  onPatch({
                    inspectionFeeId: e.target.value,
                    unitPrice: fee ? fee.amount : line.unitPrice,
                    description: line.description || (fee ? `Inspection fee ${fee.feeNumber}` : "Inspection fee"),
                  });
                }}
              >
                <option value="">Select a fee…</option>
                {fees.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.feeNumber} · {fmtAmount(f.amount, f.currency)} · {f.status.toLowerCase()}
                  </option>
                ))}
              </select>
            </Field>
          </div>
        ) : null}

        <div className={line.lineType === "SERVICE" || line.lineType === "INSPECTION_FEE" || line.lineType === "PART" ? "lg:col-span-5" : "lg:col-span-7"}>
          <Field label="Description">
            <input className="input" required maxLength={500} placeholder={line.lineType === "INSPECTION_FEE" ? "Inspection fee" : "Describe the line…"} value={line.description} onChange={(e) => onPatch({ description: e.target.value })} />
          </Field>
        </div>

        {line.lineType !== "SERVICE" ? (
          <>
            <div className="lg:col-span-2">
              <Field label="Quantity">
                <input className="input" placeholder="1" pattern="\d+(\.\d{1,3})?" value={line.quantity} onChange={(e) => onPatch({ quantity: e.target.value })} />
              </Field>
            </div>
            <div className="lg:col-span-2">
              <Field label={line.lineType === "DISCOUNT" ? "Amount (NEGATIVE)" : "Unit price"}>
                <input
                  className={line.lineType === "DISCOUNT" && line.unitPrice && !NEGATIVE_DECIMAL.test(line.unitPrice.trim()) ? "input border-red-400" : "input"}
                  placeholder={line.lineType === "DISCOUNT" ? "-50.00" : "0.00"}
                  value={line.unitPrice}
                  onChange={(e) => onPatch({ unitPrice: e.target.value })}
                />
              </Field>
            </div>
          </>
        ) : (
          <>
            <div className="lg:col-span-1">
              <Field label="Qty">
                <input className="input" placeholder="1" pattern="\d+(\.\d{1,3})?" value={line.quantity} onChange={(e) => onPatch({ quantity: e.target.value })} />
              </Field>
            </div>
            {isRange ? (
              <div className="lg:col-span-2">
                <Field label="Technician final price" hint={line.snapshot ? `range ${line.snapshot.minPrice ?? "?"} – ${line.snapshot.maxPrice ?? "?"}` : undefined}>
                  <input className="input" placeholder="e.g. 250.00" pattern="\d+(\.\d{1,2})?" value={line.technicianFinalPrice} onChange={(e) => onPatch({ technicianFinalPrice: e.target.value })} />
                </Field>
              </div>
            ) : null}
          </>
        )}

        {line.lineType === "PART" ? (
          <>
            <div className="lg:col-span-3">
              <Field label="Inventory item (optional)">
                <select className="input" value={line.inventoryItemId} onChange={(e) => onPatch({ inventoryItemId: e.target.value })}>
                  <option value="">— free text —</option>
                  {inventoryItems.map((it) => (
                    <option key={it.id} value={it.id}>{it.nameEn} ({it.code})</option>
                  ))}
                </select>
              </Field>
            </div>
            <div className="lg:col-span-3">
              <Field label="Supplier (optional)">
                <select className="input" value={line.supplierId} onChange={(e) => onPatch({ supplierId: e.target.value })}>
                  <option value="">— none —</option>
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
              </Field>
            </div>
            <div className="lg:col-span-4">
              <Field label="Supplier invoice">
                {line.supplierInvoiceFileName || (line.supplierInvoiceFileId && !line.supplierInvoiceFileName) ? (
                  <div className="flex items-center gap-2 text-sm text-slate-600">
                    <span className="truncate">{line.supplierInvoiceFileName || "Uploaded file (kept)"}</span>
                    <button type="button" className="btn-secondary !px-2 !py-0.5 text-xs" onClick={() => fileRef.current?.click()} disabled={uploading}>
                      Replace
                    </button>
                  </div>
                ) : (
                  <button type="button" className="btn-secondary w-full" onClick={() => fileRef.current?.click()} disabled={uploading}>
                    {uploading ? "Uploading…" : "+ Attach invoice"}
                  </button>
                )}
                <input
                  ref={fileRef}
                  type="file"
                  className="hidden"
                  onChange={(e: ChangeEvent<HTMLInputElement>) => {
                    const f = e.target.files?.[0];
                    if (f) void uploadInvoice(f);
                    e.target.value = "";
                  }}
                />
                {uploadError ? <p className="mt-1 text-xs text-red-600">{uploadError}</p> : null}
              </Field>
            </div>
            <div className="lg:col-span-2">
              <Field label="Internal cost (optional)">
                <input className="input" placeholder="e.g. 40.00" pattern="\d+(\.\d{1,2})?" value={line.internalCost} onChange={(e) => onPatch({ internalCost: e.target.value })} />
              </Field>
            </div>
          </>
        ) : null}

        {line.lineType === "SERVICE" ? (
          <div className="lg:col-span-2">
            <Field label="Internal cost (optional)">
              <input className="input" placeholder="e.g. 40.00" pattern="\d+(\.\d{1,2})?" value={line.internalCost} onChange={(e) => onPatch({ internalCost: e.target.value })} />
            </Field>
          </div>
        ) : null}

        {line.lineType !== "PART" && line.lineType !== "SERVICE" ? (
          <div className="lg:col-span-2">
            <Field label="Tax rate % (optional)">
              <input className="input" placeholder="e.g. 14" pattern="\d+(\.\d{1,2})?" value={line.taxRate} onChange={(e) => onPatch({ taxRate: e.target.value })} />
            </Field>
          </div>
        ) : null}
        {line.lineType === "PART" || line.lineType === "SERVICE" ? (
          <div className="lg:col-span-2">
            <Field label="Tax rate % (optional)">
              <input className="input" placeholder="e.g. 14" pattern="\d+(\.\d{1,2})?" value={line.taxRate} onChange={(e) => onPatch({ taxRate: e.target.value })} />
            </Field>
          </div>
        ) : null}
      </div>

      {/* ---- SERVICE resolution feedback ---- */}
      {line.lineType === "SERVICE" ? (
        <div className="mt-3 rounded-md bg-slate-50 p-3 text-sm">
          {line.resolving ? (
            <p className="text-slate-500">Resolving price…</p>
          ) : line.snapshot ? (
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <CommercialChip value={line.snapshot.priceType} />
                <span>
                  Resolved unit price: <strong>{fmtAmount(line.snapshot.finalUnitPrice, "EGP")}</strong>
                </span>
                {line.snapshot.surchargePercent > 0 ? (
                  <span className="text-amber-700">
                    Surcharge +{line.snapshot.surchargePercent}%:
                    {" "}
                    {line.snapshot.surchargeMatches.map((m) => `${m.nameEn} (+${m.percent}%)`).join(", ")}
                  </span>
                ) : (
                  <span className="text-slate-400">No surcharge applied</span>
                )}
                {line.snapshot.pricedUrgent ? <span className="badge bg-orange-100 text-orange-700">Priced urgent</span> : null}
              </div>
              <p className="text-xs text-slate-400">
                The server stores this snapshot at save time - quotations never read live prices afterwards.
              </p>
            </div>
          ) : line.evalError ? (
            <div className="space-y-1 text-red-700">
              <p>{line.evalError}</p>
              {outOfRange ? (
                canOverridePrice ? (
                  <div className="space-y-2 rounded border border-red-200 bg-white p-2">
                    <label className="flex items-center gap-2 text-sm font-medium">
                      <input type="checkbox" checked={line.priceOverride} onChange={(e) => onPatch({ priceOverride: e.target.checked })} />
                      Out-of-range override (audited)
                    </label>
                    {line.priceOverride ? (
                      <textarea
                        className="input"
                        rows={2}
                        placeholder="Override reason (required, stored in the audit trail)"
                        value={line.overrideReason}
                        onChange={(e) => onPatch({ overrideReason: e.target.value })}
                      />
                    ) : null}
                  </div>
                ) : (
                  <p className="text-xs">
                    You do not hold the <code>quotations.price.override</code> permission - bring the technician's price within the published range.
                  </p>
                )
              ) : null}
            </div>
          ) : (
            <p className="text-slate-400">Select a service to resolve its price from the price list.</p>
          )}
        </div>
      ) : null}

      {/* ---- DISCOUNT warnings ---- */}
      {line.lineType === "DISCOUNT" ? (
        <div className="mt-3 rounded-md bg-slate-50 p-3 text-xs text-slate-500">
          <p>
            Discounts above the configured limit require the override permission + a reason (Settings &gt; Pricing &gt; Quotations).
            {!canApplyDiscount ? " You do not hold quotations.discount.apply - the server will reject this line." : ""}
          </p>
          {canOverrideDiscount ? (
            <textarea
              className="input mt-2"
              rows={2}
              placeholder="Override reason (required when the discount exceeds the configured limit)"
              value={line.overrideReason}
              onChange={(e) => onPatch({ overrideReason: e.target.value })}
            />
          ) : (
            <p className="mt-1 text-amber-700">
              You do not hold quotations.discount.override - discounts above the limit will be rejected.
            </p>
          )}
        </div>
      ) : null}
    </div>
  );
}
