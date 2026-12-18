// PART 06 - Supplier bills (AP invoices). Draft -> submit -> approve (if
// required) -> post (needs the supplier invoice attachment). Posting:
// Dr expense accounts + Dr Inventory 1400 (PARTS lines - PART 08: parts
// are capitalised into stock) + Dr input VAT / Cr Accounts Payable.
// Payments are made from the Payments page (FIFO settles the open AP item).
import { useEffect, useState } from "react";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ErrorBanner, Field, Modal, Spinner } from "../../components/ui";
import { EmptyRow, PageHeader, fmtDate, useList } from "../../components/master";
import { AttachmentPanel, Drawer, FinChip, JournalLink, KV, ReasonDialog, money, useAction, useOptions, customerOptionLabel } from "../../components/finance";

interface BillLine {
  id: string;
  lineNo?: number;
  lineType: string;
  expenseAccountCode: string;
  description: string;
  amount: string;
  taxRate: string;
  taxAmount: string;
  lineTotal: string;
  // PART 08 - present on PARTS lines only
  itemId?: string | null;
  warehouseId?: string | null;
  quantity?: string | null;
  unitCost?: string | null;
}

interface BillRow {
  id: string;
  billNumber: string;
  supplierId: string;
  supplierReference: string | null;
  status: string;
  currency: string;
  billDate: string;
  dueDate: string;
  subtotal: string;
  taxTotal: string;
  total: string;
  amountPaid: string;
  balance: string;
  approvalRequired: boolean;
  notes: string | null;
  voidReason: string | null;
  journalEntryId: string | null;
  supplier?: { id: string; code: string; name: string } | null;
  lines?: BillLine[];
}

interface DraftLine {
  lineType: "EXPENSE" | "PARTS" | "SERVICES" | "OTHER";
  expenseAccountCode: string;
  description: string;
  amount: string;
  taxRate: string;
  // PART 08 - PARTS lines (capitalised into inventory)
  itemId: string;
  warehouseId: string;
  quantity: string;
}

const STATUSES = ["DRAFT", "PENDING_APPROVAL", "APPROVED", "POSTED", "VOID", "REVERSED"];
const today = () => new Date().toISOString().slice(0, 10);
const newLine = (): DraftLine => ({ lineType: "PARTS", expenseAccountCode: "5390", description: "", amount: "", taxRate: "", itemId: "", warehouseId: "", quantity: "" });

export default function SupplierBillsPage() {
  const { hasPermission } = useAuth();
  const list = useList<BillRow>("/api/finance/supplier-bills", 20);
  const suppliers = useOptions(hasPermission("suppliers.read") ? "/api/suppliers?limit=200" : null);
  const accounts = useOptions(hasPermission("settings.read") ? "/api/finance/accounts-by-type?type=EXPENSE" : null);
  // PART 08: item / warehouse selectors for PARTS lines (read requires an
  // inventory view permission; the bill creator picks where stock lands)
  const canReadStock = hasPermission("inventory.master.read") || hasPermission("inventory.transactions.view");
  const warehouses = useOptions(canReadStock ? "/api/inventory/warehouses" : null);
  const items = useOptions(canReadStock ? "/api/inventory?limit=500&status=ACTIVE" : null);
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState<BillRow | null>(null);
  const [voidFor, setVoidFor] = useState<BillRow | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { busy, error: actionError, run } = useAction();
  const empty = { supplierId: "", supplierReference: "", billDate: today(), dueDate: "", notes: "", lines: [newLine()] as DraftLine[] };
  const [form, setForm] = useState(empty);

  useEffect(() => {
    if (suppliers.length && !form.supplierId && open) setForm((f) => ({ ...f, supplierId: suppliers[0].id }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, suppliers.length]);

  const supplierLabel = (b: BillRow) => (b.supplier ? `${b.supplier.name} (${b.supplier.code})` : suppliers.find((s) => s.id === b.supplierId)?.name ?? "-");

  const openDetail = async (id: string) => {
    try {
      setSel(await api<BillRow>(`/api/finance/supplier-bills/${id}`));
    } catch (e) {
      setNotice(null);
      list.setError((e as Error).message);
    }
  };

  const total = form.lines.reduce((sum, l) => {
    const a = Number(l.amount || 0);
    const t = Number(l.taxRate || 0);
    return sum + a + (a * t) / 100;
  }, 0);

  const create = async () => {
    const body = {
      supplierId: form.supplierId,
      billDate: form.billDate,
      ...(form.supplierReference ? { supplierReference: form.supplierReference } : {}),
      ...(form.dueDate ? { dueDate: form.dueDate } : {}),
      ...(form.notes ? { notes: form.notes } : {}),
      lines: form.lines.map((l) => ({
        lineType: l.lineType,
        expenseAccountCode: l.expenseAccountCode,
        description: l.description,
        amount: l.amount,
        ...(l.taxRate ? { taxRate: l.taxRate } : {}),
        // PART 08: PARTS lines are capitalised into inventory
        ...(l.lineType === "PARTS" ? { itemId: l.itemId, warehouseId: l.warehouseId, quantity: l.quantity } : {}),
      })),
    };
    const done = await run(() => api("/api/finance/supplier-bills", { method: "POST", body: JSON.stringify(body) }));
    if (done) {
      setOpen(false);
      setForm(empty);
      setNotice("Supplier bill saved as draft. Attach the supplier invoice, then submit it.");
      list.reload();
    }
  };

  const act = async (b: BillRow, action: string, body: unknown, msg: string) => {
    const done = await run(() => api(`/api/finance/supplier-bills/${b.id}/${action}`, { method: "POST", body: JSON.stringify(body ?? {}) }));
    if (done) {
      setNotice(`${b.billNumber}: ${msg}`);
      list.reload();
      openDetail(b.id);
    }
    return done;
  };

  const linesValid =
    form.lines.length > 0 &&
    form.lines.every(
      (l) =>
        l.description.trim() &&
        Number(l.amount) > 0 &&
        l.expenseAccountCode &&
        (l.lineType !== "PARTS" || (l.itemId && l.warehouseId && Number(l.quantity) > 0))
    );

  return (
    <div>
      <PageHeader title="Supplier bills" subtitle="Bills from suppliers post Accounts Payable. Pay them from Payments (FIFO settles the oldest bills first).">
        {hasPermission("supplier_bills.create") ? (
          <button className="btn-primary" onClick={() => setOpen(true)}>
            + New supplier bill
          </button>
        ) : null}
      </PageHeader>
      {list.error ? <ErrorBanner error={list.error} /> : null}
      {notice ? <div className="mb-3 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{notice}</div> : null}
      <div className="mb-4 flex flex-wrap gap-2">
        <input className="input max-w-56" placeholder="Search number / reference..." value={list.q} onChange={(e) => list.setQ(e.target.value)} />
        <select className="input max-w-48" value={list.filters.status ?? ""} onChange={(e) => list.setFilters({ ...list.filters, status: e.target.value })}>
          <option value="">All statuses</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {s.replace(/_/g, " ").toLowerCase()}
            </option>
          ))}
        </select>
        <select className="input max-w-60" value={list.filters.supplierId ?? ""} onChange={(e) => list.setFilters({ ...list.filters, supplierId: e.target.value })}>
          <option value="">All suppliers</option>
          {suppliers.map((s) => (
            <option key={s.id} value={s.id}>
              {customerOptionLabel(s)}
            </option>
          ))}
        </select>
      </div>
      {list.data ? (
        <div className="card overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200">
            <thead className="bg-slate-50">
              <tr>
                <th className="table-th">Bill</th>
                <th className="table-th">Supplier</th>
                <th className="table-th">Reference</th>
                <th className="table-th">Date</th>
                <th className="table-th">Due</th>
                <th className="table-th text-right">Total</th>
                <th className="table-th text-right">Balance</th>
                <th className="table-th">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {list.data.items.map((b) => (
                <tr key={b.id} className="cursor-pointer hover:bg-slate-50" onClick={() => openDetail(b.id)}>
                  <td className="table-td font-mono text-xs">{b.billNumber}</td>
                  <td className="table-td">{supplierLabel(b)}</td>
                  <td className="table-td text-xs text-slate-500">{b.supplierReference ?? "-"}</td>
                  <td className="table-td text-slate-600">{fmtDate(b.billDate)}</td>
                  <td className="table-td text-slate-600">{fmtDate(b.dueDate)}</td>
                  <td className="table-td text-right font-medium">
                    {money(b.total)} {b.currency}
                  </td>
                  <td className={`table-td text-right ${Number(b.balance) > 0 && b.status === "POSTED" ? "font-semibold text-red-700" : ""}`}>{money(b.balance)}</td>
                  <td className="table-td">
                    <FinChip value={b.status} />
                  </td>
                </tr>
              ))}
              {list.data.items.length === 0 ? <EmptyRow colSpan={8} label="No supplier bills" /> : null}
            </tbody>
          </table>
        </div>
      ) : !list.error ? (
        <Spinner />
      ) : null}

      {open ? (
        <Modal title="New supplier bill" onClose={() => setOpen(false)} wide>
          <ErrorBanner error={actionError} />
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Supplier">
              <select className="input" value={form.supplierId} onChange={(e) => setForm({ ...form, supplierId: e.target.value })}>
                <option value="">Select supplier...</option>
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {customerOptionLabel(s)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Supplier reference" hint="Unique per supplier (duplicates are rejected).">
              <input className="input" value={form.supplierReference} onChange={(e) => setForm({ ...form, supplierReference: e.target.value })} />
            </Field>
            <Field label="Bill date">
              <input className="input" type="date" value={form.billDate} onChange={(e) => setForm({ ...form, billDate: e.target.value })} />
            </Field>
            <Field label="Due date (optional)" hint="Default from the supplier payment terms (e.g. NET_30).">
              <input className="input" type="date" value={form.dueDate} onChange={(e) => setForm({ ...form, dueDate: e.target.value })} />
            </Field>
          </div>
          <h3 className="mb-2 mt-4 text-xs font-semibold uppercase text-slate-500">Lines</h3>
          <div className="space-y-2">
            {form.lines.map((l, i) => (
              <div key={i} className="space-y-2 rounded border border-slate-100 p-2">
                <div className="grid grid-cols-12 gap-2">
                  <select
                    className="input col-span-3"
                    value={l.lineType}
                    onChange={(e) => setForm({ ...form, lines: form.lines.map((x, j) => (j === i ? { ...x, lineType: e.target.value as DraftLine["lineType"] } : x)) })}
                  >
                    <option value="PARTS">Parts</option>
                    <option value="SERVICES">Services</option>
                    <option value="EXPENSE">Expense</option>
                    <option value="OTHER">Other</option>
                  </select>
                  {l.lineType === "PARTS" ? (
                    <span className="col-span-3 self-center text-xs text-slate-500">Capitalised into Inventory 1400</span>
                  ) : (
                    <select className="input col-span-3" value={l.expenseAccountCode} onChange={(e) => setForm({ ...form, lines: form.lines.map((x, j) => (j === i ? { ...x, expenseAccountCode: e.target.value } : x)) })}>
                      {(accounts.length ? accounts : [{ id: "d", code: "5390", nameEn: "General expenses" }]).map((a) => (
                        <option key={a.id} value={a.code ?? "5390"}>
                          {a.code} {a.nameEn}
                        </option>
                      ))}
                    </select>
                  )}
                  <input className="input col-span-3" placeholder="Description" value={l.description} onChange={(e) => setForm({ ...form, lines: form.lines.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)) })} />
                  <input className="input col-span-2" placeholder="Amount" inputMode="decimal" value={l.amount} onChange={(e) => setForm({ ...form, lines: form.lines.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)) })} />
                  <input className="input col-span-1" placeholder="VAT %" inputMode="decimal" value={l.taxRate} onChange={(e) => setForm({ ...form, lines: form.lines.map((x, j) => (j === i ? { ...x, taxRate: e.target.value } : x)) })} />
                </div>
                {l.lineType === "PARTS" ? (
                  <div className="grid grid-cols-12 gap-2">
                    <select className="input col-span-5" value={l.itemId} onChange={(e) => setForm({ ...form, lines: form.lines.map((x, j) => (j === i ? { ...x, itemId: e.target.value } : x)) })}>
                      <option value="">Item (stock in)...</option>
                      {items.map((it) => (
                        <option key={it.id} value={it.id}>
                          {it.code} {it.nameEn}
                        </option>
                      ))}
                    </select>
                    <select className="input col-span-4" value={l.warehouseId} onChange={(e) => setForm({ ...form, lines: form.lines.map((x, j) => (j === i ? { ...x, warehouseId: e.target.value } : x)) })}>
                      <option value="">Warehouse...</option>
                      {warehouses.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.nameEn ?? w.name ?? w.code}
                        </option>
                      ))}
                    </select>
                    <input className="input col-span-3" placeholder="Quantity" inputMode="decimal" value={l.quantity} onChange={(e) => setForm({ ...form, lines: form.lines.map((x, j) => (j === i ? { ...x, quantity: e.target.value } : x)) })} />
                  </div>
                ) : null}
                <div className="flex justify-end">
                  <button className="btn-secondary !px-2 text-xs" disabled={form.lines.length === 1} onClick={() => setForm({ ...form, lines: form.lines.filter((_, j) => j !== i) })}>
                    Remove line
                  </button>
                </div>
              </div>
            ))}
          </div>
          <div className="mt-2 flex items-center justify-between">
            <button className="btn-secondary !py-1 text-xs" onClick={() => setForm({ ...form, lines: [...form.lines, newLine()] })}>
              + Add line
            </button>
            <span className="text-sm text-slate-600">Total (incl. VAT): {money(total)}</span>
          </div>
          <Field label="Notes">
            <textarea className="input mt-2" rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
          </Field>
          <div className="mt-4 flex justify-end gap-2">
            <button className="btn-secondary" onClick={() => setOpen(false)} disabled={busy}>
              Cancel
            </button>
            <button className="btn-primary" disabled={busy || !form.supplierId || !linesValid} onClick={create}>
              {busy ? "Saving..." : "Save draft bill"}
            </button>
          </div>
        </Modal>
      ) : null}

      {sel ? (
        <Drawer title={`Supplier bill ${sel.billNumber}`} onClose={() => setSel(null)} wide>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <FinChip value={sel.status} />
            {sel.status === "DRAFT" && hasPermission("supplier_bills.update") ? (
              <button className="btn-primary !py-1 text-xs" disabled={busy} onClick={() => act(sel, "submit", {}, "submitted.")}>
                Submit
              </button>
            ) : null}
            {sel.status === "PENDING_APPROVAL" && hasPermission("supplier_bills.approve") ? (
              <button className="btn-primary !py-1 text-xs" disabled={busy} onClick={() => act(sel, "approve", {}, "approved.")}>
                Approve
              </button>
            ) : null}
            {sel.status === "APPROVED" && hasPermission("supplier_bills.post") ? (
              <button className="btn-primary !py-1 text-xs" disabled={busy} onClick={() => act(sel, "post", {}, "posted to Accounts Payable.")}>
                Post bill
              </button>
            ) : null}
            {["DRAFT", "PENDING_APPROVAL", "APPROVED", "POSTED"].includes(sel.status) && hasPermission("supplier_bills.void") && Number(sel.amountPaid) === 0 ? (
              <button className="btn-danger !py-1 text-xs" onClick={() => setVoidFor(sel)}>
                Void
              </button>
            ) : null}
          </div>
          <ErrorBanner error={actionError} />
          <KV label="Supplier">{supplierLabel(sel)}</KV>
          {sel.supplierReference ? <KV label="Reference">{sel.supplierReference}</KV> : null}
          <KV label="Bill date">{fmtDate(sel.billDate)}</KV>
          <KV label="Due date">{fmtDate(sel.dueDate)}</KV>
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
          {sel.voidReason ? <KV label="Void reason">{sel.voidReason}</KV> : null}
          {sel.notes ? <KV label="Notes">{sel.notes}</KV> : null}
          {sel.lines ? (
            <>
              <h3 className="mb-2 mt-4 text-xs font-semibold uppercase text-slate-500">Lines</h3>
              <table className="min-w-full text-sm">
                <thead>
                  <tr>
                    <th className="table-th">Type</th>
                    <th className="table-th">Account</th>
                    <th className="table-th">Description</th>
                    <th className="table-th">Stock</th>
                    <th className="table-th text-right">Amount</th>
                    <th className="table-th text-right">VAT</th>
                    <th className="table-th text-right">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {sel.lines.map((l) => (
                    <tr key={l.id}>
                      <td className="table-td text-xs">{l.lineType.toLowerCase()}</td>
                      <td className="table-td font-mono text-xs">{l.lineType === "PARTS" ? `1400 (${l.expenseAccountCode})` : l.expenseAccountCode}</td>
                      <td className="table-td">{l.description}</td>
                      <td className="table-td text-xs text-slate-500">
                        {l.lineType === "PARTS" && l.quantity ? `${l.quantity} × ${l.unitCost ?? "-"} (item ${l.itemId ?? "-"})` : "-"}
                      </td>
                      <td className="table-td text-right">{money(l.amount)}</td>
                      <td className="table-td text-right">{money(l.taxAmount)}</td>
                      <td className="table-td text-right">{money(l.lineTotal)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          ) : null}
          <h3 className="mb-2 mt-4 text-xs font-semibold uppercase text-slate-500">Supplier invoice attachment</h3>
          <p className="mb-2 text-xs text-slate-500">Posting is blocked until at least one attachment exists (finance setting requireAttachment).</p>
          <AttachmentPanel entityType="SUPPLIER_BILL" entityId={sel.id} onChanged={() => openDetail(sel.id)} category="GENERAL" />
        </Drawer>
      ) : null}

      {voidFor ? (
        <ReasonDialog
          title={`Void supplier bill ${voidFor.billNumber}`}
          message={voidFor.status === "POSTED" ? "The posting will be reversed and the AP open item cancelled." : undefined}
          confirmLabel="Void bill"
          danger
          busy={busy}
          onCancel={() => setVoidFor(null)}
          onConfirm={async (reason) => {
            const b = voidFor;
            const done = await run(() => api(`/api/finance/supplier-bills/${b.id}/void`, { method: "POST", body: JSON.stringify({ reason }) }));
            if (done) {
              setVoidFor(null);
              setSel(null);
              setNotice(`Bill ${b.billNumber} voided.`);
              list.reload();
            }
          }}
        />
      ) : null}
    </div>
  );
}
