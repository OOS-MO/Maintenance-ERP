// PART 09 - Stock transfers. Draft -> post (four-eyes: the poster must
// differ from the creator) -> reverse. Posting moves the stock between
// warehouses at the current weighted average with NO journal entries
// (the company still owns the stock, only its location changes).
// Reversal is blocked while the destination no longer holds the stock.
import { useEffect, useState } from "react";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ErrorBanner, Field, Modal, Pagination, Spinner } from "../../components/ui";
import { EmptyRow, PageHeader, fmtDate, useList } from "../../components/master";
import { Drawer, FinChip, KV, ReasonDialog, money, useAction, useOptions } from "../../components/finance";

interface TransferLine {
  id: string;
  itemId: string;
  quantity: string;
  unitCost: string;
  costAmount: string;
  item?: { id: string; code: string; nameEn: string; uom?: { code: string } | null } | null;
}
interface TransferRow {
  id: string;
  transferNumber: string;
  status: string;
  fromWarehouseId: string;
  toWarehouseId: string;
  transferDate: string;
  notes: string | null;
  reversalReason: string | null;
  fromWarehouse?: { id: string; code: string; nameEn: string } | null;
  toWarehouse?: { id: string; code: string; nameEn: string } | null;
  lines?: TransferLine[];
}
interface DraftLine {
  itemId: string;
  quantity: string;
}
const STATUSES = ["DRAFT", "POSTED", "REVERSED"];
const today = () => new Date().toISOString().slice(0, 10);
const newLine = (): DraftLine => ({ itemId: "", quantity: "1" });

export default function StockTransfersPage() {
  const { hasPermission } = useAuth();
  const list = useList<TransferRow>("/api/inventory/transfers", 20);
  const warehouses = useOptions("/api/inventory/warehouses");
  const items = useOptions("/api/inventory?limit=500&status=ACTIVE");
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState<TransferRow | null>(null);
  const [reverseFor, setReverseFor] = useState<TransferRow | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { busy, error: actionError, run } = useAction();
  const empty = { fromWarehouseId: "", toWarehouseId: "", transferDate: today(), notes: "", lines: [newLine()] as DraftLine[] };
  const [form, setForm] = useState(empty);
  useEffect(() => {
    if (!open || form.fromWarehouseId || warehouses.length < 2) return;
    const main = warehouses.find((w) => (w as { isMain?: boolean }).isMain) ?? warehouses[0];
    const other = warehouses.find((w) => w.id !== main.id);
    setForm((f) => ({ ...f, fromWarehouseId: main.id, ...(other ? { toWarehouseId: other.id } : {}) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, warehouses.length]);
  const whLabel = (id: string | null | undefined) => {
    const w = warehouses.find((x) => x.id === id);
    return w ? `${w.nameEn ?? w.code} (${w.code})` : "-";
  };
  const openDetail = async (id: string) => {
    try {
      setSel(await api<TransferRow>(`/api/inventory/transfers/${id}`));
    } catch (e) {
      list.setError((e as Error).message);
    }
  };
  const create = async () => {
    const body = {
      fromWarehouseId: form.fromWarehouseId,
      toWarehouseId: form.toWarehouseId,
      transferDate: form.transferDate,
      ...(form.notes ? { notes: form.notes } : {}),
      lines: form.lines.map((l) => ({ itemId: l.itemId, quantity: l.quantity })),
    };
    const done = await run(() => api("/api/inventory/transfers", { method: "POST", body: JSON.stringify(body) }));
    if (done) {
      setOpen(false);
      setForm(empty);
      setNotice("Stock transfer saved as draft. A different user must post it (four eyes).");
      list.reload();
    }
  };
  const act = async (r: TransferRow, action: string, body: unknown, msg: string) => {
    const done = await run(() => api(`/api/inventory/transfers/${r.id}/${action}`, { method: "POST", body: JSON.stringify(body ?? {}) }));
    if (done) {
      setNotice(`${r.transferNumber}: ${msg}`);
      list.reload();
      openDetail(r.id);
    }
    return done;
  };
  const linesValid = form.lines.length > 0 && form.lines.every((l) => l.itemId && Number(l.quantity) > 0) && form.fromWarehouseId && form.toWarehouseId && form.fromWarehouseId !== form.toWarehouseId;
  return (
    <div>
      <PageHeader title="Stock transfers" subtitle="Move stock between warehouses at the current weighted-average cost. No journal entries: the value only changes location. Posting requires a different user than the creator.">
        {hasPermission("inventory.transfers.create") ? (
          <button className="btn-primary" onClick={() => setOpen(true)}>
            + New transfer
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
                <th className="table-th">Transfer</th>
                <th className="table-th">Date</th>
                <th className="table-th">From</th>
                <th className="table-th">To</th>
                <th className="table-th">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {list.data.items.map((r) => (
                <tr key={r.id} className="cursor-pointer hover:bg-slate-50" onClick={() => openDetail(r.id)}>
                  <td className="table-td font-mono text-xs">{r.transferNumber}</td>
                  <td className="table-td text-slate-600">{fmtDate(r.transferDate)}</td>
                  <td className="table-td text-slate-600">{whLabel(r.fromWarehouseId)}</td>
                  <td className="table-td text-slate-600">{whLabel(r.toWarehouseId)}</td>
                  <td className="table-td">
                    <FinChip value={r.status} />
                  </td>
                </tr>
              ))}
              {list.data.items.length === 0 ? <EmptyRow colSpan={5} label="No stock transfers" /> : null}
            </tbody>
          </table>
          <Pagination page={list.page} limit={list.limit} total={list.data.total} onPageChange={list.setPage} />
        </div>
      ) : !list.error ? (
        <Spinner />
      ) : null}
      {open ? (
        <Modal title="New stock transfer" onClose={() => setOpen(false)} wide>
          <ErrorBanner error={actionError} />
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="From warehouse">
              <select className="input" value={form.fromWarehouseId} onChange={(e) => setForm({ ...form, fromWarehouseId: e.target.value })}>
                <option value="">Select...</option>
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.nameEn ?? w.code} ({w.code})
                  </option>
                ))}
              </select>
            </Field>
            <Field label="To warehouse">
              <select className="input" value={form.toWarehouseId} onChange={(e) => setForm({ ...form, toWarehouseId: e.target.value })}>
                <option value="">Select...</option>
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.nameEn ?? w.code} ({w.code})
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Transfer date">
              <input className="input" type="date" value={form.transferDate} onChange={(e) => setForm({ ...form, transferDate: e.target.value })} />
            </Field>
          </div>
          <h3 className="mb-2 mt-4 text-xs font-semibold uppercase text-slate-500">Lines</h3>
          <div className="space-y-2">
            {form.lines.map((l, i) => (
              <div key={i} className="grid grid-cols-12 gap-2 rounded border border-slate-100 p-2">
                <select className="input col-span-8" value={l.itemId} onChange={(e) => setForm({ ...form, lines: form.lines.map((x, j) => (j === i ? { ...x, itemId: e.target.value } : x)) })}>
                  <option value="">Select item...</option>
                  {items.map((it) => (
                    <option key={it.id} value={it.id}>
                      {it.code} - {it.nameEn}
                    </option>
                  ))}
                </select>
                <input className="input col-span-3" placeholder="Qty" inputMode="decimal" value={l.quantity} onChange={(e) => setForm({ ...form, lines: form.lines.map((x, j) => (j === i ? { ...x, quantity: e.target.value } : x)) })} />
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
            <button className="btn-primary" disabled={busy || !linesValid} onClick={create}>
              {busy ? "Saving..." : "Save draft transfer"}
            </button>
          </div>
        </Modal>
      ) : null}
      {sel ? (
        <Drawer title={`Stock transfer ${sel.transferNumber}`} onClose={() => setSel(null)} wide>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <FinChip value={sel.status} />
            {sel.status === "DRAFT" && hasPermission("inventory.transfers.post") ? (
              <button className="btn-primary !py-1 text-xs" disabled={busy} onClick={() => act(sel, "post", {}, "posted - stock moved.")}>
                Post transfer
              </button>
            ) : null}
            {sel.status === "POSTED" && hasPermission("inventory.transfers.reverse") ? (
              <button className="btn-danger !py-1 text-xs" onClick={() => setReverseFor(sel)}>
                Reverse
              </button>
            ) : null}
          </div>
          <ErrorBanner error={actionError} />
          <KV label="From warehouse">{sel.fromWarehouse ? `${sel.fromWarehouse.nameEn} (${sel.fromWarehouse.code})` : whLabel(sel.fromWarehouseId)}</KV>
          <KV label="To warehouse">{sel.toWarehouse ? `${sel.toWarehouse.nameEn} (${sel.toWarehouse.code})` : whLabel(sel.toWarehouseId)}</KV>
          <KV label="Transfer date">{fmtDate(sel.transferDate)}</KV>
          {sel.notes ? <KV label="Notes">{sel.notes}</KV> : null}
          {sel.status === "REVERSED" ? <KV label="Reversal reason">{sel.reversalReason ?? "-"}</KV> : null}
          {sel.lines ? (
            <>
              <h3 className="mb-2 mt-4 text-xs font-semibold uppercase text-slate-500">Lines</h3>
              <table className="min-w-full text-sm">
                <thead>
                  <tr>
                    <th className="table-th">Item</th>
                    <th className="table-th text-right">Qty</th>
                    <th className="table-th text-right">Unit cost</th>
                    <th className="table-th text-right">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {sel.lines.map((l) => (
                    <tr key={l.id}>
                      <td className="table-td font-mono text-xs">{l.item ? `${l.item.code} - ${l.item.nameEn}` : l.itemId}</td>
                      <td className="table-td text-right">{money(l.quantity)}</td>
                      <td className="table-td text-right">{sel.status === "DRAFT" ? "-" : money(l.unitCost)}</td>
                      <td className="table-td text-right">{sel.status === "DRAFT" ? "-" : money(l.costAmount)}</td>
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
          title={`Reverse stock transfer ${reverseFor.transferNumber}`}
          message="The stock is moved back to the source warehouse. Blocked when the destination no longer holds the transferred quantity."
          confirmLabel="Reverse transfer"
          danger
          busy={busy}
          onCancel={() => setReverseFor(null)}
          onConfirm={async (reason) => {
            const r = reverseFor;
            const done = await run(() => api(`/api/inventory/transfers/${r.id}/reverse`, { method: "POST", body: JSON.stringify({ reason }) }));
            if (done) {
              setReverseFor(null);
              setNotice(`Transfer ${r.transferNumber} reversed.`);
              list.reload();
              openDetail(r.id);
            }
          }}
        />
      ) : null}
    </div>
  );
}
