// PART 09 - Stock counts (physical inventory). Draft -> post (four-eyes:
// the poster must differ from the creator) -> reverse. Posting compares
// the counted quantity with the system quantity: surplus moves in at the
// current average (or the entered unit cost), shortage moves out at the
// current average, and the NET value difference posts against the
// stock-adjustment expense account (Dr Inventory on surplus / Dr expense
// on shortage).
import { useEffect, useState } from "react";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ErrorBanner, Field, Modal, Pagination, Spinner } from "../../components/ui";
import { EmptyRow, PageHeader, fmtDate, useList } from "../../components/master";
import { Drawer, FinChip, JournalLink, KV, ReasonDialog, money, useAction, useOptions } from "../../components/finance";

interface CountLine {
  id: string;
  itemId: string;
  countedQty: string;
  systemQty: string;
  diffQty: string;
  unitCost: string;
  diffValue: string;
  item?: { id: string; code: string; nameEn: string; uom?: { code: string } | null } | null;
}
interface CountRow {
  id: string;
  countNumber: string;
  status: string;
  warehouseId: string;
  countDate: string;
  adjustmentTotal: string;
  currency: string;
  journalEntryId: string | null;
  reversalReason: string | null;
  reversalEntryId: string | null;
  notes: string | null;
  warehouse?: { id: string; code: string; nameEn: string } | null;
  lines?: CountLine[];
}
interface DraftLine {
  itemId: string;
  countedQty: string;
  unitCost: string;
}
const STATUSES = ["DRAFT", "POSTED", "REVERSED"];
const today = () => new Date().toISOString().slice(0, 10);
const newLine = (): DraftLine => ({ itemId: "", countedQty: "", unitCost: "" });

export default function StockCountsPage() {
  const { hasPermission } = useAuth();
  const list = useList<CountRow>("/api/inventory/counts", 20);
  const warehouses = useOptions("/api/inventory/warehouses");
  const items = useOptions("/api/inventory?limit=500&status=ACTIVE");
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState<CountRow | null>(null);
  const [reverseFor, setReverseFor] = useState<CountRow | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { busy, error: actionError, run } = useAction();
  const empty = { warehouseId: "", countDate: today(), notes: "", lines: [newLine()] as DraftLine[] };
  const [form, setForm] = useState(empty);
  useEffect(() => {
    if (!open || form.warehouseId || !warehouses.length) return;
    const main = warehouses.find((w) => (w as { isMain?: boolean }).isMain) ?? warehouses[0];
    setForm((f) => ({ ...f, warehouseId: main.id }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, warehouses.length]);
  const whLabel = (id: string | null | undefined) => {
    const w = warehouses.find((x) => x.id === id);
    return w ? `${w.nameEn ?? w.code} (${w.code})` : "-";
  };
  const openDetail = async (id: string) => {
    try {
      setSel(await api<CountRow>(`/api/inventory/counts/${id}`));
    } catch (e) {
      list.setError((e as Error).message);
    }
  };
  const create = async () => {
    const body = {
      warehouseId: form.warehouseId,
      countDate: form.countDate,
      ...(form.notes ? { notes: form.notes } : {}),
      lines: form.lines.map((l) => ({ itemId: l.itemId, countedQty: l.countedQty, ...(l.unitCost ? { unitCost: l.unitCost } : {}) })),
    };
    const done = await run(() => api("/api/inventory/counts", { method: "POST", body: JSON.stringify(body) }));
    if (done) {
      setOpen(false);
      setForm(empty);
      setNotice("Stock count saved as draft. A different user must post it (four eyes).");
      list.reload();
    }
  };
  const act = async (r: CountRow, action: string, body: unknown, msg: string) => {
    const done = await run(() => api(`/api/inventory/counts/${r.id}/${action}`, { method: "POST", body: JSON.stringify(body ?? {}) }));
    if (done) {
      setNotice(`${r.countNumber}: ${msg}`);
      list.reload();
      openDetail(r.id);
    }
    return done;
  };
  const linesValid = form.lines.length > 0 && form.lines.every((l) => l.itemId && l.countedQty !== "" && Number(l.countedQty) >= 0);
  const diffOf = (l: CountLine) => {
    const d = Number(l.diffQty ?? 0);
    if (sel?.status === "DRAFT") return "-";
    if (d > 0) return `+${money(l.diffQty)}`;
    return money(l.diffQty);
  };
  return (
    <div>
      <PageHeader title="Stock counts" subtitle="Record the physical quantity per item. Posting adjusts the stock (surplus in at the average or entered cost, shortage out at the average) and books the net difference against the stock-adjustment expense account.">
        {hasPermission("inventory.counts.create") ? (
          <button className="btn-primary" onClick={() => setOpen(true)}>
            + New stock count
          </button>
        ) : null}
      </PageHeader>
      {list.error ? <ErrorBanner error={list.error} /> : null}
      {notice ? <div className="mb-3 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{notice}</div> : null}
      <div className="mb-4 flex flex-wrap gap-2">
        <select className="input max-w-48" value={list.filters.status ?? ""} onChange={(e) => list.setFilters({ ...list.filters, status: e.target.value })}>
          <option value="">All statuses</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {s.replace(/_/g, " ").toLowerCase()}
            </option>
          ))}
        </select>
      </div>
      {list.data ? (
        <div className="card overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200">
            <thead className="bg-slate-50">
              <tr>
                <th className="table-th">Count</th>
                <th className="table-th">Date</th>
                <th className="table-th">Warehouse</th>
                <th className="table-th text-right">Adjustment</th>
                <th className="table-th">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {list.data.items.map((r) => (
                <tr key={r.id} className="cursor-pointer hover:bg-slate-50" onClick={() => openDetail(r.id)}>
                  <td className="table-td font-mono text-xs">{r.countNumber}</td>
                  <td className="table-td text-slate-600">{fmtDate(r.countDate)}</td>
                  <td className="table-td text-slate-600">{whLabel(r.warehouseId)}</td>
                  <td className={`table-td text-right font-medium ${Number(r.adjustmentTotal) > 0 ? "text-emerald-700" : Number(r.adjustmentTotal) < 0 ? "text-red-700" : ""}`}>
                    {r.status === "DRAFT" ? "-" : `${Number(r.adjustmentTotal) > 0 ? "+" : ""}${money(r.adjustmentTotal)} ${r.currency}`}
                  </td>
                  <td className="table-td">
                    <FinChip value={r.status} />
                  </td>
                </tr>
              ))}
              {list.data.items.length === 0 ? <EmptyRow colSpan={5} label="No stock counts" /> : null}
            </tbody>
          </table>
          <Pagination page={list.page} limit={list.limit} total={list.data.total} onPageChange={list.setPage} />
        </div>
      ) : !list.error ? (
        <Spinner />
      ) : null}
      {open ? (
        <Modal title="New stock count" onClose={() => setOpen(false)} wide>
          <ErrorBanner error={actionError} />
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Warehouse">
              <select className="input" value={form.warehouseId} onChange={(e) => setForm({ ...form, warehouseId: e.target.value })}>
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.nameEn ?? w.code} ({w.code})
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Count date">
              <input className="input" type="date" value={form.countDate} onChange={(e) => setForm({ ...form, countDate: e.target.value })} />
            </Field>
          </div>
          <h3 className="mb-2 mt-4 text-xs font-semibold uppercase text-slate-500">Counted lines</h3>
          <div className="space-y-2">
            {form.lines.map((l, i) => (
              <div key={i} className="grid grid-cols-12 gap-2 rounded border border-slate-100 p-2">
                <select className="input col-span-6" value={l.itemId} onChange={(e) => setForm({ ...form, lines: form.lines.map((x, j) => (j === i ? { ...x, itemId: e.target.value } : x)) })}>
                  <option value="">Select item...</option>
                  {items.map((it) => (
                    <option key={it.id} value={it.id}>
                      {it.code} - {it.nameEn}
                    </option>
                  ))}
                </select>
                <input className="input col-span-3" placeholder="Counted qty" inputMode="decimal" value={l.countedQty} onChange={(e) => setForm({ ...form, lines: form.lines.map((x, j) => (j === i ? { ...x, countedQty: e.target.value } : x)) })} />
                <input className="input col-span-2" placeholder="Unit cost" inputMode="decimal" title="Optional: value a surplus at this unit cost instead of the current average" value={l.unitCost} onChange={(e) => setForm({ ...form, lines: form.lines.map((x, j) => (j === i ? { ...x, unitCost: e.target.value } : x)) })} />
                <button className="btn-secondary col-span-1 !px-2 text-xs" disabled={form.lines.length === 1} onClick={() => setForm({ ...form, lines: form.lines.filter((_, j) => j !== i) })}>
                  x
                </button>
              </div>
            ))}
          </div>
          <div className="mt-2">
            <button className="btn-secondary !py-1 text-xs" onClick={() => setForm({ ...form, lines: [...form.lines, newLine()] })}>
              + Add line
            </button>
          </div>
          <Field label="Notes">
            <textarea className="input mt-2" rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
          </Field>
          <div className="mt-4 flex justify-end gap-2">
            <button className="btn-secondary" onClick={() => setOpen(false)} disabled={busy}>
              Cancel
            </button>
            <button className="btn-primary" disabled={busy || !form.warehouseId || !linesValid} onClick={create}>
              {busy ? "Saving..." : "Save draft count"}
            </button>
          </div>
        </Modal>
      ) : null}
      {sel ? (
        <Drawer title={`Stock count ${sel.countNumber}`} onClose={() => setSel(null)} wide>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <FinChip value={sel.status} />
            {sel.status === "DRAFT" && hasPermission("inventory.counts.post") ? (
              <button className="btn-primary !py-1 text-xs" disabled={busy} onClick={() => act(sel, "post", {}, "posted - stock adjusted.")}>
                Post count
              </button>
            ) : null}
            {sel.status === "POSTED" && hasPermission("inventory.counts.reverse") ? (
              <button className="btn-danger !py-1 text-xs" onClick={() => setReverseFor(sel)}>
                Reverse
              </button>
            ) : null}
          </div>
          <ErrorBanner error={actionError} />
          <KV label="Warehouse">{sel.warehouse ? `${sel.warehouse.nameEn} (${sel.warehouse.code})` : whLabel(sel.warehouseId)}</KV>
          <KV label="Count date">{fmtDate(sel.countDate)}</KV>
          {sel.status !== "DRAFT" ? (
            <KV label="Net adjustment">
              <span className={`font-semibold ${Number(sel.adjustmentTotal) > 0 ? "text-emerald-700" : Number(sel.adjustmentTotal) < 0 ? "text-red-700" : ""}`}>
                {Number(sel.adjustmentTotal) > 0 ? "+" : ""}
                {money(sel.adjustmentTotal)} {sel.currency}
              </span>
            </KV>
          ) : null}
          {sel.journalEntryId ? (
            <KV label="Journal">
              <JournalLink id={sel.journalEntryId} />
            </KV>
          ) : null}
          {sel.status === "REVERSED" ? (
            <>
              <KV label="Reversal reason">{sel.reversalReason ?? "-"}</KV>
              <KV label="Reversal journal">
                <JournalLink id={sel.reversalEntryId} />
              </KV>
            </>
          ) : null}
          {sel.notes ? <KV label="Notes">{sel.notes}</KV> : null}
          {sel.lines ? (
            <>
              <h3 className="mb-2 mt-4 text-xs font-semibold uppercase text-slate-500">Lines</h3>
              <table className="min-w-full text-sm">
                <thead>
                  <tr>
                    <th className="table-th">Item</th>
                    <th className="table-th text-right">Counted</th>
                    <th className="table-th text-right">System</th>
                    <th className="table-th text-right">Diff</th>
                    <th className="table-th text-right">Unit cost</th>
                    <th className="table-th text-right">Value</th>
                  </tr>
                </thead>
                <tbody>
                  {sel.lines.map((l) => (
                    <tr key={l.id}>
                      <td className="table-td font-mono text-xs">{l.item ? `${l.item.code} - ${l.item.nameEn}` : l.itemId}</td>
                      <td className="table-td text-right">{money(l.countedQty)}</td>
                      <td className="table-td text-right">{sel.status === "DRAFT" ? "-" : money(l.systemQty)}</td>
                      <td className="table-td text-right">{diffOf(l)}</td>
                      <td className="table-td text-right">{sel.status === "DRAFT" ? "-" : money(l.unitCost)}</td>
                      <td className="table-td text-right">{sel.status === "DRAFT" ? "-" : money(l.diffValue)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          ) : null}
        </Drawer>
      ) : null}
      {reverseFor ? (
        <ReasonDialog
          title={`Reverse stock count ${reverseFor.countNumber}`}
          message="Every adjustment is undone and the journal is reversed. Blocked when the surplus stock was already issued."
          confirmLabel="Reverse count"
          danger
          busy={busy}
          onCancel={() => setReverseFor(null)}
          onConfirm={async (reason) => {
            const r = reverseFor;
            const done = await run(() => api(`/api/inventory/counts/${r.id}/reverse`, { method: "POST", body: JSON.stringify({ reason }) }));
            if (done) {
              setReverseFor(null);
              setNotice(`Count ${r.countNumber} reversed.`);
              list.reload();
              openDetail(r.id);
            }
          }}
        />
      ) : null}
    </div>
  );
}
