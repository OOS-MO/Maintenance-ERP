// PART 07 - Goods receipts (GRN). Draft -> submit -> approve (if
// required) -> post: Dr Inventory 1400 + Dr Input VAT 1300 / Cr Accounts
// Payable 2110 (or the opening/contributed-stock account when no supplier).
// Posting moves the stock on hand at a moving weighted average; supplier
// payments (Payments page) settle the goods-receipt AP open item FIFO.
import { useEffect, useState } from "react";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ErrorBanner, Field, Modal, Pagination, Spinner } from "../../components/ui";
import { EmptyRow, PageHeader, fmtDate, useList } from "../../components/master";
import { Drawer, FinChip, JournalLink, KV, ReasonDialog, customerOptionLabel, money, useAction, useOptions } from "../../components/finance";
interface ReceiptLine {
  id: string;
  itemId: string;
  quantity: string;
  unitCost: string;
  amount: string;
  taxRate: string;
  taxAmount: string;
  item?: { id: string; code: string; nameEn: string; uom?: { code: string } | null } | null;
}
interface ReceiptRow {
  id: string;
  receiptNumber: string;
  status: string;
  warehouseId: string;
  supplierId: string | null;
  supplierReference: string | null;
  creditAccountCode: string | null;
  receiptDate: string;
  currency: string;
  subtotal: string;
  taxTotal: string;
  total: string;
  amountPaid: string;
  balance: string;
  approvalRequired: boolean;
  reversalReason: string | null;
  journalEntryId: string | null;
  reversalEntryId: string | null;
  notes: string | null;
  supplier?: { id: string; code: string; name: string } | null;
  warehouse?: { id: string; code: string; nameEn: string } | null;
  lines?: ReceiptLine[];
}
interface DraftLine {
  itemId: string;
  quantity: string;
  unitCost: string;
  taxRate: string;
}
const STATUSES = ["DRAFT", "PENDING_APPROVAL", "APPROVED", "POSTED", "REVERSED"];
const today = () => new Date().toISOString().slice(0, 10);
const newLine = (): DraftLine => ({ itemId: "", quantity: "1", unitCost: "", taxRate: "" });
export default function GoodsReceiptsPage() {
  const { hasPermission } = useAuth();
  const list = useList<ReceiptRow>("/api/inventory/receipts", 20);
  const suppliers = useOptions(hasPermission("suppliers.read") ? "/api/suppliers?limit=200" : null);
  const warehouses = useOptions("/api/inventory/warehouses");
  const items = useOptions("/api/inventory?limit=500&status=ACTIVE");
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState<ReceiptRow | null>(null);
  const [reverseFor, setReverseFor] = useState<ReceiptRow | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { busy, error: actionError, run } = useAction();
  const empty = { warehouseId: "", supplierId: "", supplierReference: "", creditAccountCode: "", receiptDate: today(), notes: "", lines: [newLine()] as DraftLine[] };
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
  const supplierLabel = (r: { supplier?: { name: string; code: string } | null; supplierId?: string | null }) =>
    r.supplier ? `${r.supplier.name} (${r.supplier.code})` : suppliers.find((s) => s.id === r.supplierId)?.name ?? null;
  const openDetail = async (id: string) => {
    try {
      setSel(await api<ReceiptRow>(`/api/inventory/receipts/${id}`));
    } catch (e) {
      list.setError((e as Error).message);
    }
  };
  const totals = form.lines.reduce(
    (t, l) => {
      const amount = Number(l.quantity || 0) * Number(l.unitCost || 0);
      const tax = (amount * Number(l.taxRate || 0)) / 100;
      return { subtotal: t.subtotal + amount, tax: t.tax + tax };
    },
    { subtotal: 0, tax: 0 },
  );
  const create = async () => {
    const body = {
      warehouseId: form.warehouseId,
      ...(form.supplierId ? { supplierId: form.supplierId } : {}),
      ...(form.supplierId && form.supplierReference ? { supplierReference: form.supplierReference } : {}),
      ...(!form.supplierId && form.creditAccountCode ? { creditAccountCode: form.creditAccountCode } : {}),
      receiptDate: form.receiptDate,
      ...(form.notes ? { notes: form.notes } : {}),
      lines: form.lines.map((l) => ({ itemId: l.itemId, quantity: l.quantity, unitCost: l.unitCost, ...(l.taxRate ? { taxRate: l.taxRate } : {}) })),
    };
    const done = await run(() => api("/api/inventory/receipts", { method: "POST", body: JSON.stringify(body) }));
    if (done) {
      setOpen(false);
      setForm(empty);
      setNotice("Goods receipt saved as draft. Submit and post it to move the stock in.");
      list.reload();
    }
  };
  const act = async (r: ReceiptRow, action: string, body: unknown, msg: string) => {
    const done = await run(() => api(`/api/inventory/receipts/${r.id}/${action}`, { method: "POST", body: JSON.stringify(body ?? {}) }));
    if (done) {
      setNotice(`${r.receiptNumber}: ${msg}`);
      list.reload();
      openDetail(r.id);
    }
    return done;
  };
  const linesValid = form.lines.length > 0 && form.lines.every((l) => l.itemId && Number(l.quantity) > 0 && Number(l.unitCost) > 0);
  return (
    <div>
      <PageHeader title="Goods receipts" subtitle="Receiving supplier / stock purchases posts Inventory (1400) against Accounts Payable (2110). Supplier payments settle receipts FIFO.">
        {hasPermission("inventory.receipts.create") ? (
          <button className="btn-primary" onClick={() => setOpen(true)}>
            + New goods receipt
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
        {suppliers.length ? (
          <select className="input max-w-60" value={list.filters.supplierId ?? ""} onChange={(e) => list.setFilters({ ...list.filters, supplierId: e.target.value })}>
            <option value="">All suppliers</option>
            {suppliers.map((s) => (
              <option key={s.id} value={s.id}>
                {customerOptionLabel(s)}
              </option>
            ))}
          </select>
        ) : null}
        <select className="input max-w-56" value={list.filters.warehouseId ?? ""} onChange={(e) => list.setFilters({ ...list.filters, warehouseId: e.target.value })}>
          <option value="">All warehouses</option>
          {warehouses.map((w) => (
            <option key={w.id} value={w.id}>
              {w.nameEn ?? w.code} ({w.code})
            </option>
          ))}
        </select>
      </div>
      {list.data ? (
        <div className="card overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200">
            <thead className="bg-slate-50">
              <tr>
                <th className="table-th">Receipt</th>
                <th className="table-th">Date</th>
                <th className="table-th">Warehouse</th>
                <th className="table-th">Supplier / source</th>
                <th className="table-th">Reference</th>
                <th className="table-th text-right">Total</th>
                <th className="table-th text-right">Balance</th>
                <th className="table-th">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {list.data.items.map((r) => (
                <tr key={r.id} className="cursor-pointer hover:bg-slate-50" onClick={() => openDetail(r.id)}>
                  <td className="table-td font-mono text-xs">{r.receiptNumber}</td>
                  <td className="table-td text-slate-600">{fmtDate(r.receiptDate)}</td>
                  <td className="table-td text-slate-600">{whLabel(r.warehouseId)}</td>
                  <td className="table-td">{supplierLabel(r) ?? <span className="text-xs text-slate-500">Contributed (Cr {r.creditAccountCode ?? "-"})</span>}</td>
                  <td className="table-td text-xs text-slate-500">{r.supplierReference ?? "-"}</td>
                  <td className="table-td text-right font-medium">
                    {money(r.total)} {r.currency}
                  </td>
                  <td className={`table-td text-right ${Number(r.balance) > 0 && r.status === "POSTED" ? "font-semibold text-red-700" : ""}`}>{money(r.balance)}</td>
                  <td className="table-td">
                    <FinChip value={r.status} />
                  </td>
                </tr>
              ))}
              {list.data.items.length === 0 ? <EmptyRow colSpan={8} label="No goods receipts" /> : null}
            </tbody>
          </table>
          <Pagination page={list.page} limit={list.limit} total={list.data.total} onPageChange={list.setPage} />
        </div>
      ) : !list.error ? (
        <Spinner />
      ) : null}
      {open ? (
        <Modal title="New goods receipt" onClose={() => setOpen(false)} wide>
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
            <Field label="Receipt date">
              <input className="input" type="date" value={form.receiptDate} onChange={(e) => setForm({ ...form, receiptDate: e.target.value })} />
            </Field>
            <Field label="Supplier" hint="Leave empty for contributed / opening stock (the stock is credited to the opening account).">
              <select className="input" value={form.supplierId} onChange={(e) => setForm({ ...form, supplierId: e.target.value })}>
                <option value="">No supplier (contributed stock)</option>
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {customerOptionLabel(s)}
                  </option>
                ))}
              </select>
            </Field>
            {form.supplierId ? (
              <Field label="Supplier reference" hint="Supplier invoice number - unique per supplier.">
                <input className="input" value={form.supplierReference} onChange={(e) => setForm({ ...form, supplierReference: e.target.value })} />
              </Field>
            ) : (
              <Field label="Credit account (optional)" hint="Defaults to the inventory setting openingCreditAccount (3100).">
                <input className="input font-mono" placeholder="3100" value={form.creditAccountCode} onChange={(e) => setForm({ ...form, creditAccountCode: e.target.value })} />
              </Field>
            )}
          </div>
          <h3 className="mb-2 mt-4 text-xs font-semibold uppercase text-slate-500">Lines</h3>
          <div className="space-y-2">
            {form.lines.map((l, i) => (
              <div key={i} className="grid grid-cols-12 gap-2 rounded border border-slate-100 p-2">
                <select className="input col-span-5" value={l.itemId} onChange={(e) => setForm({ ...form, lines: form.lines.map((x, j) => (j === i ? { ...x, itemId: e.target.value } : x)) })}>
                  <option value="">Select item...</option>
                  {items.map((it) => (
                    <option key={it.id} value={it.id}>
                      {it.code} - {it.nameEn}
                    </option>
                  ))}
                </select>
                <input className="input col-span-2" placeholder="Qty" inputMode="decimal" value={l.quantity} onChange={(e) => setForm({ ...form, lines: form.lines.map((x, j) => (j === i ? { ...x, quantity: e.target.value } : x)) })} />
                <input className="input col-span-2" placeholder="Unit cost" inputMode="decimal" value={l.unitCost} onChange={(e) => setForm({ ...form, lines: form.lines.map((x, j) => (j === i ? { ...x, unitCost: e.target.value } : x)) })} />
                <input className="input col-span-1" placeholder="VAT %" inputMode="decimal" value={l.taxRate} onChange={(e) => setForm({ ...form, lines: form.lines.map((x, j) => (j === i ? { ...x, taxRate: e.target.value } : x)) })} />
                <span className="col-span-1 self-center text-right text-xs text-slate-600">{money(Number(l.quantity || 0) * Number(l.unitCost || 0))}</span>
                <button className="btn-secondary col-span-1 !px-2 text-xs" disabled={form.lines.length === 1} onClick={() => setForm({ ...form, lines: form.lines.filter((_, j) => j !== i) })}>
                  x
                </button>
              </div>
            ))}
          </div>
          <div className="mt-2 flex items-center justify-between">
            <button className="btn-secondary !py-1 text-xs" onClick={() => setForm({ ...form, lines: [...form.lines, newLine()] })}>
              + Add line
            </button>
            <span className="text-sm text-slate-600">
              Subtotal {money(totals.subtotal)} + VAT {money(totals.tax)} = <b>{money(totals.subtotal + totals.tax)}</b>
            </span>
          </div>
          <Field label="Notes">
            <textarea className="input mt-2" rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
          </Field>
          <div className="mt-4 flex justify-end gap-2">
            <button className="btn-secondary" onClick={() => setOpen(false)} disabled={busy}>
              Cancel
            </button>
            <button className="btn-primary" disabled={busy || !form.warehouseId || !linesValid} onClick={create}>
              {busy ? "Saving..." : "Save draft receipt"}
            </button>
          </div>
        </Modal>
      ) : null}
      {sel ? (
        <Drawer title={`Goods receipt ${sel.receiptNumber}`} onClose={() => setSel(null)} wide>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <FinChip value={sel.status} />
            {sel.approvalRequired && sel.status === "DRAFT" ? <span className="text-xs text-amber-700">Approval required above the threshold</span> : null}
            {sel.status === "DRAFT" && hasPermission("inventory.receipts.create") ? (
              <button className="btn-primary !py-1 text-xs" disabled={busy} onClick={() => act(sel, "submit", {}, "submitted.")}>
                Submit
              </button>
            ) : null}
            {sel.status === "PENDING_APPROVAL" && hasPermission("inventory.receipts.approve") ? (
              <button className="btn-primary !py-1 text-xs" disabled={busy} onClick={() => act(sel, "approve", {}, "approved.")}>
                Approve
              </button>
            ) : null}
            {((sel.status === "APPROVED") || (sel.status === "DRAFT" && !sel.approvalRequired)) && hasPermission("inventory.receipts.post") ? (
              <button className="btn-primary !py-1 text-xs" disabled={busy} onClick={() => act(sel, "post", {}, "posted to inventory.")}>
                Post receipt
              </button>
            ) : null}
            {sel.status === "POSTED" && hasPermission("inventory.receipts.reverse") ? (
              <button className="btn-danger !py-1 text-xs" onClick={() => setReverseFor(sel)}>
                Reverse
              </button>
            ) : null}
          </div>
          <ErrorBanner error={actionError} />
          <KV label="Warehouse">{whLabel(sel.warehouseId)}</KV>
          <KV label="Supplier">{supplierLabel(sel) ?? `Contributed (Cr ${sel.creditAccountCode ?? "-"})`}</KV>
          {sel.supplierReference ? <KV label="Reference">{sel.supplierReference}</KV> : null}
          <KV label="Receipt date">{fmtDate(sel.receiptDate)}</KV>
          <KV label="Subtotal">{money(sel.subtotal)}</KV>
          <KV label="VAT">{money(sel.taxTotal)}</KV>
          <KV label="Total">
            <span className="font-semibold">
              {money(sel.total)} {sel.currency}
            </span>
          </KV>
          {sel.status === "POSTED" ? (
            <>
              <KV label="Paid">{money(sel.amountPaid)}</KV>
              <KV label="Balance">{money(sel.balance)}</KV>
              <KV label="Journal">
                <JournalLink id={sel.journalEntryId} />
              </KV>
            </>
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
                    <th className="table-th text-right">Qty</th>
                    <th className="table-th text-right">Unit cost</th>
                    <th className="table-th text-right">Amount</th>
                    <th className="table-th text-right">VAT</th>
                  </tr>
                </thead>
                <tbody>
                  {sel.lines.map((l) => (
                    <tr key={l.id}>
                      <td className="table-td font-mono text-xs">{l.item ? `${l.item.code} - ${l.item.nameEn}` : l.itemId}</td>
                      <td className="table-td text-right">{money(l.quantity)}</td>
                      <td className="table-td text-right">{money(l.unitCost)}</td>
                      <td className="table-td text-right">{money(l.amount)}</td>
                      <td className="table-td text-right">{money(l.taxAmount)}</td>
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
          title={`Reverse goods receipt ${reverseFor.receiptNumber}`}
          message="The stock is moved out again and the posting is reversed. Blocked when the received stock was already issued or the receipt has supplier payments."
          confirmLabel="Reverse receipt"
          danger
          busy={busy}
          onCancel={() => setReverseFor(null)}
          onConfirm={async (reason) => {
            const r = reverseFor;
            const done = await run(() => api(`/api/inventory/receipts/${r.id}/reverse`, { method: "POST", body: JSON.stringify({ reason }) }));
            if (done) {
              setReverseFor(null);
              setNotice(`Receipt ${r.receiptNumber} reversed.`);
              list.reload();
              openDetail(r.id);
            }
          }}
        />
      ) : null}
    </div>
  );
}
