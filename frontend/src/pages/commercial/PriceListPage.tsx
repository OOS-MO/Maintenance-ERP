// PART 04 §16-1: Price List - list published prices per service,
// publish/close price periods, printable AR/EN view. Prices are blanks
// the owner fills from the technicians' words - the "not configured"
// state is explicit, nothing is invented.
import { useState, type FormEvent } from "react";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ConfirmDialog, ErrorBanner, Field, Modal, Pagination, Spinner } from "../../components/ui";
import { EmptyRow, PageHeader, useList } from "../../components/master";
import { CommercialChip, fmtAmount } from "../../components/commercial";

interface PriceListEntry {
  service: { id: string; code: string; nameEn: string; nameAr: string | null };
  category: { id: string; code: string; nameEn: string; nameAr: string | null };
  price: {
    id: string;
    priceType: string;
    basePrice: string | null;
    minPrice: string | null;
    maxPrice: string | null;
    currency: string;
    warrantyDays: number | null;
    includesVat: boolean;
  } | null;
}

interface PriceRow {
  id: string;
  serviceId: string;
  priceType: string;
  basePrice: { toString(): string } | null;
  minPrice: { toString(): string } | null;
  maxPrice: { toString(): string } | null;
  currency: string;
  status: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  service: { id: string; code: string; nameEn: string };
}

const PRICE_TYPES = ["FIXED", "RANGE", "ON_INSPECTION", "NOT_PRICED"];

export default function PriceListPage() {
  const { hasPermission } = useAuth();
  const canManage = hasPermission("pricing.manage");
  const list = useList<PriceListEntry>("/api/pricing/price-list", 500);
  const history = useList<PriceRow>("/api/pricing/prices", 200);
  const [error, setError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [printData, setPrintData] = useState<{ company: { nameEn: string; nameAr: string }; categories: { nameEn: string; nameAr: string | null; services: unknown[] }[] } | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [closeTarget, setCloseTarget] = useState<PriceRow | null>(null);
  const [form, setForm] = useState({
    serviceId: "",
    priceType: "FIXED",
    basePrice: "",
    minPrice: "",
    maxPrice: "",
    warrantyDays: "14",
    supersedesPriceId: "",
    notes: "",
  });

  const priceText = (p: PriceListEntry["price"]) => {
    if (!p) return <span className="text-xs font-medium text-amber-700">Not configured</span>;
    if (p.priceType === "FIXED") return fmtAmount(p.basePrice, p.currency);
    if (p.priceType === "RANGE") return `${p.minPrice ?? "?"} – ${p.maxPrice ?? "?"} ${p.currency}`;
    return <span className="text-slate-400">—</span>;
  };

  const submitPrice = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setBusy(true);
    try {
      const payload: Record<string, unknown> = {
        serviceId: form.serviceId,
        priceType: form.priceType,
        currency: "EGP",
        warrantyDays: form.warrantyDays ? Number(form.warrantyDays) : undefined,
        notes: form.notes || undefined,
      };
      if (form.priceType === "FIXED") payload.basePrice = form.basePrice;
      if (form.priceType === "RANGE") {
        payload.minPrice = form.minPrice;
        payload.maxPrice = form.maxPrice;
      }
      if (form.supersedesPriceId) payload.supersedesPriceId = form.supersedesPriceId;
      await api("/api/pricing/prices", { method: "POST", body: JSON.stringify(payload) });
      setShowForm(false);
      list.reload();
      history.reload();
      setForm({ serviceId: "", priceType: "FIXED", basePrice: "", minPrice: "", maxPrice: "", warrantyDays: "14", supersedesPriceId: "", notes: "" });
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const closePeriod = async () => {
    if (!closeTarget) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/pricing/prices/${closeTarget.id}/close`, { method: "POST" });
      setCloseTarget(null);
      list.reload();
      history.reload();
    } catch (err) {
      setError((err as Error).message);
      setCloseTarget(null);
    } finally {
      setBusy(false);
    }
  };

  const openPrint = async () => {
    setError(null);
    try {
      const data = await api<{ company: { nameEn: string; nameAr: string }; categories: { nameEn: string; nameAr: string | null; services: unknown[] }[] }>("/api/pricing/price-list/print");
      setPrintData(data);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <div>
      <PageHeader title="Price List / قائمة الأسعار" subtitle="Published prices per service - fixed or range, with warranty. Prices are filled by the owner; the list starts empty by design.">
        <div className="flex gap-2">
          {hasPermission("quotations.export") ? (
            <button className="btn-secondary" onClick={openPrint}>Printable view</button>
          ) : null}
          {canManage ? (
            <button className="btn-primary" onClick={() => setShowForm(true)}>+ Publish price</button>
          ) : null}
        </div>
      </PageHeader>

      <ErrorBanner error={error} />
      {list.error ? <ErrorBanner error={list.error} /> : null}
      {list.data ? (
        <div className="card overflow-hidden">
          <table className="min-w-full divide-y divide-slate-200">
            <thead className="bg-slate-50">
              <tr>
                <th className="table-th">Service / البند</th>
                <th className="table-th">Category</th>
                <th className="table-th">Type</th>
                <th className="table-th">Price</th>
                <th className="table-th">Warranty</th>
                <th className="table-th">VAT incl.</th>
                {canManage ? <th className="table-th">Actions</th> : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {list.data.items.map((row) => (
                <tr key={row.service.id}>
                  <td className="table-td">
                    <div className="font-medium text-slate-800">{row.service.nameEn}</div>
                    <div className="text-xs text-slate-400" dir="rtl">{row.service.nameAr}</div>
                    <div className="text-xs text-slate-400">{row.service.code}</div>
                  </td>
                  <td className="table-td">{row.category.nameEn}</td>
                  <td className="table-td"><CommercialChip value={row.price?.priceType ?? "NOT_PRICED"} /></td>
                  <td className="table-td">{priceText(row.price)}</td>
                  <td className="table-td">{row.price?.warrantyDays ? `${row.price.warrantyDays} days` : "—"}</td>
                  <td className="table-td">{row.price ? (row.price.includesVat ? "Yes" : "No") : "—"}</td>
                  {canManage ? (
                    <td className="table-td">
                      <button
                        className="btn-secondary !px-2.5 !py-1 text-xs"
                        disabled={busy}
                        onClick={() => {
                          setForm({
                            serviceId: row.service.id,
                            priceType: row.price?.priceType === "RANGE" ? "RANGE" : "FIXED",
                            basePrice: "",
                            minPrice: "",
                            maxPrice: "",
                            warrantyDays: row.price?.warrantyDays ? String(row.price.warrantyDays) : "14",
                            supersedesPriceId: row.price?.id ?? "",
                            notes: "",
                          });
                          setShowForm(true);
                        }}
                      >
                        {row.price ? "Edit price" : "Set price"}
                      </button>
                    </td>
                  ) : null}
                </tr>
              ))}
              {list.data.items.length === 0 ? <EmptyRow colSpan={canManage ? 7 : 6} label="No services found" /> : null}
            </tbody>
          </table>
          <Pagination page={list.page} limit={list.limit ?? 500} total={list.data.total} onPageChange={list.setPage} />
        </div>
      ) : !list.error ? <Spinner /> : null}

      <div className="mt-8">
        <PageHeader title="Price history" subtitle="Immutable period rows: every edit closes the previous period and inserts a new one - history is never rewritten." />
        {history.error ? <ErrorBanner error={history.error} /> : null}
        {history.data ? (
          <div className="card overflow-hidden">
            <table className="min-w-full divide-y divide-slate-200">
              <thead className="bg-slate-50">
                <tr>
                  <th className="table-th">Service</th>
                  <th className="table-th">Type</th>
                  <th className="table-th">Amount</th>
                  <th className="table-th">Status</th>
                  <th className="table-th">From</th>
                  <th className="table-th">To</th>
                  {canManage ? <th className="table-th" /> : null}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {history.data.items.map((row) => (
                  <tr key={row.id}>
                    <td className="table-td">{row.service.nameEn}</td>
                    <td className="table-td"><CommercialChip value={row.priceType} /></td>
                    <td className="table-td">
                      {row.priceType === "RANGE"
                        ? `${row.minPrice} – ${row.maxPrice} EGP`
                        : fmtAmount(row.basePrice, "EGP")}
                    </td>
                    <td className="table-td"><CommercialChip value={row.status} /></td>
                    <td className="table-td">{new Date(row.effectiveFrom).toLocaleDateString("en-GB")}</td>
                    <td className="table-td">{row.effectiveTo ? new Date(row.effectiveTo).toLocaleDateString("en-GB") : "—"}</td>
                    {canManage ? (
                      <td className="table-td">
                        {row.status === "ACTIVE" && !row.effectiveTo ? (
                          <button className="btn-secondary !px-2.5 !py-1 text-xs" onClick={() => setCloseTarget(row)} disabled={busy}>
                            Close
                          </button>
                        ) : null}
                      </td>
                    ) : null}
                  </tr>
                ))}
                {history.data.items.length === 0 ? <EmptyRow colSpan={canManage ? 7 : 6} label="No price records yet" /> : null}
              </tbody>
            </table>
            <Pagination page={history.page} limit={history.limit ?? 200} total={history.data.total} onPageChange={history.setPage} />
          </div>
        ) : !history.error ? <Spinner /> : null}
      </div>

      {showForm ? (
        <Modal title={form.supersedesPriceId ? "Edit price (closes the current period)" : "Publish price"} onClose={() => setShowForm(false)}>
          <form onSubmit={submitPrice}>
            <ErrorBanner error={formError} />
            <Field label="Service">
              <select className="input" value={form.serviceId} onChange={(e) => setForm({ ...form, serviceId: e.target.value })} required>
                <option value="">Select a service…</option>
                {(list.data?.items ?? []).map((row) => (
                  <option key={row.service.id} value={row.service.id}>
                    {row.service.nameEn} ({row.category.nameEn})
                  </option>
                ))}
              </select>
            </Field>
            <div className="mt-3 grid grid-cols-2 gap-3">
              <Field label="Price type">
                <select className="input" value={form.priceType} onChange={(e) => setForm({ ...form, priceType: e.target.value })}>
                  {PRICE_TYPES.map((t) => (
                    <option key={t} value={t}>{t.replace("_", " ")}</option>
                  ))}
                </select>
              </Field>
              <Field label="Warranty (days)">
                <input className="input" type="number" min={0} value={form.warrantyDays} onChange={(e) => setForm({ ...form, warrantyDays: e.target.value })} />
              </Field>
            </div>
            {form.priceType === "FIXED" ? (
              <div className="mt-3">
                <Field label="Base price (EGP)">
                  <input className="input" placeholder="e.g. 250.00" value={form.basePrice} onChange={(e) => setForm({ ...form, basePrice: e.target.value })} required />
                </Field>
              </div>
            ) : null}
            {form.priceType === "RANGE" ? (
              <div className="mt-3 grid grid-cols-2 gap-3">
                <Field label="Minimum (EGP)">
                  <input className="input" value={form.minPrice} onChange={(e) => setForm({ ...form, minPrice: e.target.value })} required />
                </Field>
                <Field label="Maximum (EGP)">
                  <input className="input" value={form.maxPrice} onChange={(e) => setForm({ ...form, maxPrice: e.target.value })} required />
                </Field>
              </div>
            ) : null}
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" className="btn-secondary" onClick={() => setShowForm(false)} disabled={busy}>Cancel</button>
              <button type="submit" className="btn-primary" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
            </div>
          </form>
        </Modal>
      ) : null}

      {closeTarget ? (
        <ConfirmDialog
          title="Close price period"
          message={`Close the current price for ${closeTarget.service.nameEn}? It stays in history and can no longer be used for new quotations.`}
          confirmLabel="Close period"
          danger
          busy={busy}
          onConfirm={closePeriod}
          onCancel={() => setCloseTarget(null)}
        />
      ) : null}

      {printData ? (
        <Modal title="Printable price list / قائمة الأسعار" onClose={() => setPrintData(null)} wide>
          <div className="mb-4 flex items-center justify-between">
            <div>
              <div className="text-lg font-semibold">{printData.company.nameEn}</div>
              <div dir="rtl" className="text-sm text-slate-500">{printData.company.nameAr}</div>
            </div>
            <button className="btn-secondary !py-1.5" onClick={() => window.print()}>Print</button>
          </div>
          {printData.categories.map((cat) => (
            <div key={cat.nameEn} className="mb-5">
              <div className="mb-1 border-b border-slate-200 pb-1 text-sm font-semibold text-slate-800">
                {cat.nameEn} <span dir="rtl" className="text-slate-500">— {cat.nameAr}</span>
              </div>
              <ul className="divide-y divide-slate-100">
                {(cat.services as { nameEn: string; nameAr: string | null; priceType: string; basePrice: string | null; minPrice: string | null; maxPrice: string | null; currency: string; warrantyDays: number | null }[]).map((svc) => (
                  <li key={svc.nameEn} className="flex items-center justify-between py-1.5 text-sm">
                    <span>
                      {svc.nameEn} <span dir="rtl" className="text-slate-500"> / {svc.nameAr}</span>
                    </span>
                    <span className="font-medium">
                      {svc.priceType === "FIXED"
                        ? fmtAmount(svc.basePrice, svc.currency)
                        : svc.priceType === "RANGE"
                          ? `${svc.minPrice} – ${svc.maxPrice} ${svc.currency}`
                          : "On inspection"}
                      {svc.warrantyDays ? <span className="ml-2 text-xs text-slate-400">warranty {svc.warrantyDays}d</span> : null}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </Modal>
      ) : null}
    </div>
  );
}
