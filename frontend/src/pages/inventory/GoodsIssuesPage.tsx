// PART 07 - Stock issues. Work-order / technician parts consumption posts
// COGS (Dr 5100 Parts / Cr 1400 Inventory) at the moving weighted average;
// internal use / write-off post an operating expense instead. Reversal is a
// goods return (stock back at the issued cost, posting reversed).
import { useEffect, useState } from "react";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ErrorBanner, Field, Modal, Pagination, Spinner } from "../../components/ui";
import { EmptyRow, PageHeader, fmtDate, humanize, useList } from "../../components/master";
import { Drawer, FinChip, JournalLink, KV, ReasonDialog, customerName, money, useAction, useOptions } from "../../components/finance";
type IssueType = "WORK_ORDER" | "TECHNICIAN" | "INTERNAL_USE" | "WRITE_OFF";
const ISSUE_TYPES: IssueType[] = ["WORK_ORDER", "TECHNICIAN", "INTERNAL_USE", "WRITE_OFF"];
interface IssueLine {
  id: string;
  itemId: string;
  quantity: string;
  unitCost: string;
  costAmount: string;
  item?: { id: string; code: string; nameEn: string } | null;
}
interface IssueRow {
  id: string;
  issueNumber: string;
  status: string;
  warehouseId: string;
  issueType: IssueType;
  workOrderId: string | null;
  technicianId: string | null;
  expenseAccountCode: string | null;
  reason: string | null;
  issueDate: string;
  costTotal: string;
  approvalRequired: boolean;
  reversalReason: string | null;
  journalEntryId: string | null;
  reversalEntryId: string | null;
  notes: string | null;
  warehouse?: { id: string; code: string; nameEn: string } | null;
  technician?: { id: string; code: string; firstName: string | null; lastName: string | null } | null;
  workOrder?: { id: string; workOrderNumber: string } | null;
  lines?: IssueLine[];
}
interface DraftLine {
  itemId: string;
  quantity: string;
}
const STATUSES = ["DRAFT", "PENDING_APPROVAL", "APPROVED", "POSTED", "REVERSED"];
const today = () => new Date().toISOString().slice(0, 10);
const newLine = (): DraftLine => ({ itemId: "", quantity: "1" });
export default function GoodsIssuesPage() {
  const { hasPermission } = useAuth();
  const list = useList<IssueRow>("/api/inventory/issues", 20);
  const warehouses = useOptions("/api/inventory/warehouses");
  const items = useOptions("/api/inventory?limit=500&status=ACTIVE");
  const technicians = useOptions(hasPermission("technicians.read") ? "/api/technicians?limit=300&status=ACTIVE" : null);
  const workOrders = useOptions(hasPermission("work_orders.view") ? "/api/work-orders?limit=300" : null);
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState<IssueRow | null>(null);
  const [reverseFor, setReverseFor] = useState<IssueRow | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { busy, error: actionError, run } = useAction();
  const empty = { warehouseId: "", issueType: "TECHNICIAN" as IssueType, technicianId: "", workOrderId: "", expenseAccountCode: "", reason: "", issueDate: today(), notes: "", lines: [newLine()] as DraftLine[] };
  const [form, setForm] = useState(empty);
  useEffect(() => {
    if (!open || form.warehouseId || !warehouses.length) return;
    const main = warehouses.find((w) => (w as { isMain?: boolean }).isMain) ?? warehouses[0];
    setForm((f) => ({ ...f, warehouseId: main.id }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, warehouses.length]);
  const woLabel = (wo: { id: string; workOrderNumber?: string; code?: string } | null | undefined) => {
    const num = wo && "workOrderNumber" in wo ? wo.workOrderNumber : undefined;
    return num ?? wo?.code ?? wo?.id ?? "-";
  };
  const techLabel = (id: string | null | undefined, inline?: IssueRow["technician"]) => {
    if (inline) return `${customerName(inline)} (${inline.code})`;
    const t = technicians.find((x) => x.id === id);
    return t ? `${customerName(t)} (${t.code})` : "-";
  };
  const whLabel = (id: string | null | undefined) => {
    const w = warehouses.find((x) => x.id === id);
    return w ? `${w.nameEn ?? w.code} (${w.code})` : "-";
  };
  const openDetail = async (id: string) => {
    try {
      setSel(await api<IssueRow>(`/api/inventory/issues/${id}`));
    } catch (e) {
      list.setError((e as Error).message);
    }
  };
  const create = async () => {
    const body = {
      warehouseId: form.warehouseId,
      issueType: form.issueType,
      ...(form.issueType === "WORK_ORDER" ? { workOrderId: form.workOrderId } : {}),
      ...(form.issueType === "TECHNICIAN" ? { technicianId: form.technicianId } : {}),
      ...((form.issueType === "INTERNAL_USE" || form.issueType === "WRITE_OFF") && form.expenseAccountCode ? { expenseAccountCode: form.expenseAccountCode } : {}),
      ...(form.issueType === "WRITE_OFF" && form.reason ? { reason: form.reason } : {}),
      issueDate: form.issueDate,
      ...(form.notes ? { notes: form.notes } : {}),
      lines: form.lines.map((l) => ({ itemId: l.itemId, quantity: l.quantity })),
    };
    const done = await run(() => api("/api/inventory/issues", { method: "POST", body: JSON.stringify(body) }));
    if (done) {
      setOpen(false);
      setForm(empty);
      setNotice("Stock issue saved as draft. Post it to move the stock out at the weighted-average cost.");
      list.reload();
    }
  };
  const act = async (r: IssueRow, action: string, body: unknown, msg: string) => {
    const done = await run(() => api(`/api/inventory/issues/${r.id}/${action}`, { method: "POST", body: JSON.stringify(body ?? {}) }));
    if (done) {
      setNotice(`${r.issueNumber}: ${msg}`);
      list.reload();
      openDetail(r.id);
    }
    return done;
  };
  const valid =
    form.lines.length > 0 &&
    form.lines.every((l) => l.itemId && Number(l.quantity) > 0) &&
    (form.issueType !== "WORK_ORDER" || form.workOrderId) &&
    (form.issueType !== "TECHNICIAN" || form.technicianId) &&
    (form.issueType !== "WRITE_OFF" || form.reason.trim().length >= 3);
  const target = (r: IssueRow) =>
    r.issueType === "WORK_ORDER" ? `WO ${woLabel(r.workOrder)}` : r.issueType === "TECHNICIAN" ? techLabel(r.technicianId, r.technician) : r.issueType === "WRITE_OFF" ? r.reason ?? "-" : `Expense ${r.expenseAccountCode ?? "5390"}`;
  return (
    <div>
      <PageHeader title="Stock issues" subtitle="Parts consumed on jobs post COGS at the moving weighted average; internal use and write-offs post an operating expense.">
        {hasPermission("inventory.issues.create") ? (
          <button className="btn-primary" onClick={() => setOpen(true)}>
            + New stock issue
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
        <select className="input max-w-48" value={list.filters.issueType ?? ""} onChange={(e) => list.setFilters({ ...list.filters, issueType: e.target.value })}>
          <option value="">All types</option>
          {ISSUE_TYPES.map((t) => (
            <option key={t} value={t}>
              {humanize(t)}
            </option>
          ))}
        </select>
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
                <th className="table-th">Issue</th>
                <th className="table-th">Date</th>
                <th className="table-th">Type</th>
                <th className="table-th">Job / recipient</th>
                <th className="table-th">Warehouse</th>
                <th className="table-th text-right">Cost</th>
                <th className="table-th">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {list.data.items.map((r) => (
                <tr key={r.id} className="cursor-pointer hover:bg-slate-50" onClick={() => openDetail(r.id)}>
                  <td className="table-td font-mono text-xs">{r.issueNumber}</td>
                  <td className="table-td text-slate-600">{fmtDate(r.issueDate)}</td>
                  <td className="table-td text-xs">{humanize(r.issueType)}</td>
                  <td className="table-td text-xs text-slate-600">{target(r)}</td>
                  <td className="table-td text-slate-600">{whLabel(r.warehouseId)}</td>
                  <td className="table-td text-right font-medium">{money(r.costTotal)}</td>
                  <td className="table-td">
                    <FinChip value={r.status} />
                  </td>
                </tr>
              ))}
              {list.data.items.length === 0 ? <EmptyRow colSpan={7} label="No stock issues" /> : null}
            </tbody>
          </table>
          <Pagination page={list.page} limit={list.limit} total={list.data.total} onPageChange={list.setPage} />
        </div>
      ) : !list.error ? (
        <Spinner />
      ) : null}
      {open ? (
        <Modal title="New stock issue" onClose={() => setOpen(false)} wide>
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
            <Field label="Issue date">
              <input className="input" type="date" value={form.issueDate} onChange={(e) => setForm({ ...form, issueDate: e.target.value })} />
            </Field>
            <Field label="Issue type" hint="Work order / technician -> COGS. Internal use / write-off -> operating expense.">
              <select className="input" value={form.issueType} onChange={(e) => setForm({ ...form, issueType: e.target.value as IssueType })}>
                {ISSUE_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {humanize(t)}
                  </option>
                ))}
              </select>
            </Field>
            {form.issueType === "WORK_ORDER" ? (
              <Field label="Work order">
                <select className="input" value={form.workOrderId} onChange={(e) => setForm({ ...form, workOrderId: e.target.value })}>
                  <option value="">Select work order...</option>
                  {workOrders.map((w) => (
                    <option key={w.id} value={w.id}>
                      {woLabel(w as { id: string; workOrderNumber?: string })}
                    </option>
                  ))}
                </select>
              </Field>
            ) : null}
            {form.issueType === "TECHNICIAN" ? (
              <Field label="Technician">
                <select className="input" value={form.technicianId} onChange={(e) => setForm({ ...form, technicianId: e.target.value })}>
                  <option value="">Select technician...</option>
                  {technicians.map((t) => (
                    <option key={t.id} value={t.id}>
                      {customerName(t)} ({t.code})
                    </option>
                  ))}
                </select>
              </Field>
            ) : null}
            {form.issueType === "INTERNAL_USE" || form.issueType === "WRITE_OFF" ? (
              <Field label="Expense account (optional)" hint="Defaults to 5390 (general expenses).">
                <input className="input font-mono" placeholder="5390" value={form.expenseAccountCode} onChange={(e) => setForm({ ...form, expenseAccountCode: e.target.value })} />
              </Field>
            ) : null}
            {form.issueType === "WRITE_OFF" ? (
              <Field label="Write-off reason (required)">
                <input className="input" value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} />
              </Field>
            ) : null}
          </div>
          <h3 className="mb-2 mt-4 text-xs font-semibold uppercase text-slate-500">Items</h3>
          <div className="space-y-2">
            {form.lines.map((l, i) => (
              <div key={i} className="grid grid-cols-12 gap-2 rounded border border-slate-100 p-2">
                <select className="input col-span-9" value={l.itemId} onChange={(e) => setForm({ ...form, lines: form.lines.map((x, j) => (j === i ? { ...x, itemId: e.target.value } : x)) })}>
                  <option value="">Select item...</option>
                  {items.map((it) => (
                    <option key={it.id} value={it.id}>
                      {it.code} - {it.nameEn}
                    </option>
                  ))}
                </select>
                <input className="input col-span-2" placeholder="Qty" inputMode="decimal" value={l.quantity} onChange={(e) => setForm({ ...form, lines: form.lines.map((x, j) => (j === i ? { ...x, quantity: e.target.value } : x)) })} />
                <button className="btn-secondary col-span-1 !px-2 text-xs" disabled={form.lines.length === 1} onClick={() => setForm({ ...form, lines: form.lines.filter((_, j) => j !== i) })}>
                  x
                </button>
              </div>
            ))}
          </div>
          <div className="mt-2">
            <button className="btn-secondary !py-1 text-xs" onClick={() => setForm({ ...form, lines: [...form.lines, newLine()] })}>
              + Add item
            </button>
          </div>
          <p className="mt-2 text-xs text-slate-500">Cost is calculated at posting time from the current moving weighted average.</p>
          <Field label="Notes">
            <textarea className="input mt-2" rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
          </Field>
          <div className="mt-4 flex justify-end gap-2">
            <button className="btn-secondary" onClick={() => setOpen(false)} disabled={busy}>
              Cancel
            </button>
            <button className="btn-primary" disabled={busy || !form.warehouseId || !valid} onClick={create}>
              {busy ? "Saving..." : "Save draft issue"}
            </button>
          </div>
        </Modal>
      ) : null}
      {sel ? (
        <Drawer title={`Stock issue ${sel.issueNumber}`} onClose={() => setSel(null)} wide>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <FinChip value={sel.status} />
            {sel.approvalRequired && sel.status === "DRAFT" ? <span className="text-xs text-amber-700">Approval required above the threshold</span> : null}
            {sel.status === "DRAFT" && hasPermission("inventory.issues.create") ? (
              <button className="btn-primary !py-1 text-xs" disabled={busy} onClick={() => act(sel, "submit", {}, "submitted.")}>
                Submit
              </button>
            ) : null}
            {sel.status === "PENDING_APPROVAL" && hasPermission("inventory.issues.approve") ? (
              <button className="btn-primary !py-1 text-xs" disabled={busy} onClick={() => act(sel, "approve", {}, "approved.")}>
                Approve
              </button>
            ) : null}
            {(sel.status === "APPROVED" || (sel.status === "DRAFT" && !sel.approvalRequired)) && hasPermission("inventory.issues.post") ? (
              <button className="btn-primary !py-1 text-xs" disabled={busy} onClick={() => act(sel, "post", {}, "posted; stock moved out.")}>
                Post issue
              </button>
            ) : null}
            {sel.status === "POSTED" && hasPermission("inventory.issues.reverse") ? (
              <button className="btn-danger !py-1 text-xs" onClick={() => setReverseFor(sel)}>
                Reverse (goods return)
              </button>
            ) : null}
          </div>
          <ErrorBanner error={actionError} />
          <KV label="Warehouse">{whLabel(sel.warehouseId)}</KV>
          <KV label="Type">{humanize(sel.issueType)}</KV>
          {sel.issueType === "WORK_ORDER" ? <KV label="Work order">{woLabel(sel.workOrder)}</KV> : null}
          {sel.issueType === "TECHNICIAN" ? <KV label="Technician">{techLabel(sel.technicianId, sel.technician)}</KV> : null}
          {sel.issueType === "INTERNAL_USE" || sel.issueType === "WRITE_OFF" ? <KV label="Expense account">{sel.expenseAccountCode ?? "5390"}</KV> : null}
          {sel.reason ? <KV label="Reason">{sel.reason}</KV> : null}
          <KV label="Issue date">{fmtDate(sel.issueDate)}</KV>
          <KV label="Cost">
            <span className="font-semibold">{money(sel.costTotal)}</span>
          </KV>
          {sel.status === "POSTED" ? (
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
              <h3 className="mb-2 mt-4 text-xs font-semibold uppercase text-slate-500">Items</h3>
              <table className="min-w-full text-sm">
                <thead>
                  <tr>
                    <th className="table-th">Item</th>
                    <th className="table-th text-right">Qty</th>
                    <th className="table-th text-right">Unit cost</th>
                    <th className="table-th text-right">Cost</th>
                  </tr>
                </thead>
                <tbody>
                  {sel.lines.map((l) => (
                    <tr key={l.id}>
                      <td className="table-td font-mono text-xs">{l.item ? `${l.item.code} - ${l.item.nameEn}` : l.itemId}</td>
                      <td className="table-td text-right">{money(l.quantity)}</td>
                      <td className="table-td text-right">{Number(l.unitCost) > 0 ? money(l.unitCost) : "-"}</td>
                      <td className="table-td text-right">{Number(l.costAmount) > 0 ? money(l.costAmount) : "-"}</td>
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
          title={`Reverse stock issue ${reverseFor.issueNumber}`}
          message="The stock returns to the warehouse at the issued cost and the COGS / expense posting is reversed."
          confirmLabel="Reverse issue"
          danger
          busy={busy}
          onCancel={() => setReverseFor(null)}
          onConfirm={async (reason) => {
            const r = reverseFor;
            const done = await run(() => api(`/api/inventory/issues/${r.id}/reverse`, { method: "POST", body: JSON.stringify({ reason }) }));
            if (done) {
              setReverseFor(null);
              setNotice(`Issue ${r.issueNumber} reversed.`);
              list.reload();
              openDetail(r.id);
            }
          }}
        />
      ) : null}
    </div>
  );
}
