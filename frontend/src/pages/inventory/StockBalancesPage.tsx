// PART 07 - Stock levels & valuation.
//  Balances  - on-hand per item + warehouse (moving weighted average)
//  Movements - immutable stock movement ledger
//  Valuation - stock value by warehouse / category, reconciled with
//              the Inventory account (1400)
import { useEffect, useState } from "react";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ErrorBanner, Spinner } from "../../components/ui";
import { EmptyRow, PageHeader, fmtDate, humanize, useList } from "../../components/master";
import { KV, money, useOptions } from "../../components/finance";
interface BalanceRow {
  itemId: string;
  itemCode: string | null;
  itemName: string | null;
  warehouseId: string;
  warehouseCode: string | null;
  quantity: string;
  avgCost: string;
  value: string;
  reorderLevel: string;
  minStockLevel: string;
  belowReorder: boolean;
  belowMin: boolean;
  uom?: { code: string } | null;
}
interface MovementRow {
  id: string;
  movementType: string;
  documentType: string;
  documentNumber: string;
  quantity: string;
  unitCost: string;
  value: string;
  balanceQty: string;
  balanceValue: string;
  movementDate: string;
  item: { id: string; code: string; nameEn: string } | null;
}
interface Valuation {
  totalValue: string;
  itemCount: number;
  byWarehouse: { warehouseId: string; code: string; name: string; itemCount: number; value: string }[];
  byCategory: { categoryId: string; code: string; name: string; itemCount: number; value: string }[];
  items: { itemId: string; code: string; name: string; quantity: string; value: string; avgCost: string }[];
}
const TABS = [
  { key: "balances", label: "Stock balances" },
  { key: "movements", label: "Movement ledger" },
  { key: "valuation", label: "Valuation" },
] as const;
type Tab = (typeof TABS)[number]["key"];
const MOVEMENT_TYPES = ["RECEIPT", "ISSUE", "RECEIPT_REVERSAL", "ISSUE_REVERSAL"];
const signed = (v: string) => (Number(v) > 0 ? `+${money(v)}` : money(v));
export default function StockBalancesPage() {
  const { hasPermission } = useAuth();
  const [tab, setTab] = useState<Tab>("balances");
  const warehouses = useOptions("/api/inventory/warehouses");
  const items = useOptions("/api/inventory?limit=500");
  const tabs = TABS.filter((t) => t.key !== "valuation" || hasPermission("inventory.valuation.view"));
  return (
    <div>
      <PageHeader title="Stock levels & valuation" subtitle="On-hand stock at the moving weighted average, the movement ledger behind it and the stock value reconciliation." />
      <div className="mb-4 flex gap-1 border-b border-slate-200">
        {tabs.map((t) => (
          <button key={t.key} className={`-mb-px border-b-2 px-3 py-2 text-sm ${tab === t.key ? "border-blue-600 font-medium text-blue-700" : "border-transparent text-slate-500 hover:text-slate-700"}`} onClick={() => setTab(t.key)}>
            {t.label}
          </button>
        ))}
      </div>
      {tab === "balances" ? <BalancesTab warehouses={warehouses} /> : null}
      {tab === "movements" ? <MovementsTab warehouses={warehouses} items={items} /> : null}
      {tab === "valuation" ? <ValuationTab warehouses={warehouses} /> : null}
    </div>
  );
}
type Opt = { id: string; code?: string; nameEn?: string };
function BalancesTab({ warehouses }: { warehouses: Opt[] }) {
  const list = useList<BalanceRow>("/api/inventory/balances", 50);
  const lowStock = list.filters.lowStock === "true";
  return (
    <div>
      {list.error ? <ErrorBanner error={list.error} /> : null}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <input className="input max-w-56" placeholder="Search item code / name..." value={list.q} onChange={(e) => list.setQ(e.target.value)} />
        <select className="input max-w-56" value={list.filters.warehouseId ?? ""} onChange={(e) => list.setFilters({ ...list.filters, warehouseId: e.target.value })}>
          <option value="">All warehouses</option>
          {warehouses.map((w) => (
            <option key={w.id} value={w.id}>
              {w.nameEn ?? w.code} ({w.code})
            </option>
          ))}
        </select>
        <label className="flex items-center gap-2 text-sm text-slate-600">
          <input type="checkbox" checked={lowStock} onChange={(e) => list.setFilters({ ...list.filters, lowStock: e.target.checked ? "true" : "" })} />
          Below reorder / minimum level only
        </label>
      </div>
      {list.data ? (
        <div className="card overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200">
            <thead className="bg-slate-50">
              <tr>
                <th className="table-th">Item</th>
                <th className="table-th">Warehouse</th>
                <th className="table-th text-right">On hand</th>
                <th className="table-th text-right">Avg cost</th>
                <th className="table-th text-right">Value</th>
                <th className="table-th text-right">Reorder level</th>
                <th className="table-th">Flag</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {list.data.items.map((b) => (
                <tr key={`${b.itemId}:${b.warehouseId}`}>
                  <td className="table-td font-mono text-xs">{b.itemCode}</td>
                  <td className="table-td text-slate-600">{b.warehouseCode}</td>
                  <td className="table-td text-right">
                    {money(b.quantity)} {b.uom?.code ?? ""}
                  </td>
                  <td className="table-td text-right">{money(b.avgCost)}</td>
                  <td className="table-td text-right font-medium">{money(b.value)}</td>
                  <td className="table-td text-right text-slate-500">{money(b.reorderLevel)}</td>
                  <td className="table-td">{b.belowReorder || b.belowMin ? <span className="badge bg-red-100 text-red-700">{b.belowMin ? "below minimum" : "reorder"}</span> : null}</td>
                </tr>
              ))}
              {list.data.items.length === 0 ? <EmptyRow colSpan={7} label="No stock on hand" /> : null}
            </tbody>
          </table>
        </div>
      ) : !list.error ? (
        <Spinner />
      ) : null}
    </div>
  );
}
function MovementsTab({ warehouses, items }: { warehouses: Opt[]; items: Opt[] }) {
  const list = useList<MovementRow>("/api/inventory/movements", 50);
  return (
    <div>
      {list.error ? <ErrorBanner error={list.error} /> : null}
      <div className="mb-4 flex flex-wrap gap-2">
        <select className="input max-w-64" value={list.filters.itemId ?? ""} onChange={(e) => list.setFilters({ ...list.filters, itemId: e.target.value })}>
          <option value="">All items</option>
          {items.map((i) => (
            <option key={i.id} value={i.id}>
              {i.code} - {i.nameEn}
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
        <select className="input max-w-48" value={list.filters.movementType ?? ""} onChange={(e) => list.setFilters({ ...list.filters, movementType: e.target.value })}>
          <option value="">All movements</option>
          {MOVEMENT_TYPES.map((t) => (
            <option key={t} value={t}>
              {humanize(t)}
            </option>
          ))}
        </select>
        <input className="input max-w-48" placeholder="Document number..." value={list.filters.documentNumber ?? ""} onChange={(e) => list.setFilters({ ...list.filters, documentNumber: e.target.value })} />
      </div>
      {list.data ? (
        <div className="card overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200">
            <thead className="bg-slate-50">
              <tr>
                <th className="table-th">Date</th>
                <th className="table-th">Document</th>
                <th className="table-th">Type</th>
                <th className="table-th">Item</th>
                <th className="table-th text-right">Qty</th>
                <th className="table-th text-right">Unit cost</th>
                <th className="table-th text-right">Value</th>
                <th className="table-th text-right">Balance qty</th>
                <th className="table-th text-right">Balance value</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {list.data.items.map((m) => (
                <tr key={m.id}>
                  <td className="table-td text-slate-600">{fmtDate(m.movementDate)}</td>
                  <td className="table-td font-mono text-xs">{m.documentNumber}</td>
                  <td className="table-td text-xs">{humanize(m.movementType)}</td>
                  <td className="table-td font-mono text-xs">{m.item?.code ?? "-"}</td>
                  <td className={`table-td text-right ${Number(m.quantity) < 0 ? "text-red-700" : "text-emerald-700"}`}>{signed(m.quantity)}</td>
                  <td className="table-td text-right">{money(m.unitCost)}</td>
                  <td className="table-td text-right">{signed(m.value)}</td>
                  <td className="table-td text-right">{money(m.balanceQty)}</td>
                  <td className="table-td text-right">{money(m.balanceValue)}</td>
                </tr>
              ))}
              {list.data.items.length === 0 ? <EmptyRow colSpan={9} label="No stock movements" /> : null}
            </tbody>
          </table>
        </div>
      ) : !list.error ? (
        <Spinner />
      ) : null}
    </div>
  );
}
function ValuationTab({ warehouses }: { warehouses: Opt[] }) {
  const [wh, setWh] = useState("");
  const [data, setData] = useState<Valuation | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api<Valuation>(`/api/inventory/valuation${wh ? `?warehouseId=${encodeURIComponent(wh)}` : ""}`)
      .then((d) => live && (setData(d), setError(null)))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [wh]);
  return (
    <div>
      {error ? <ErrorBanner error={error} /> : null}
      <div className="mb-4">
        <select className="input max-w-56" value={wh} onChange={(e) => setWh(e.target.value)}>
          <option value="">All warehouses</option>
          {warehouses.map((w) => (
            <option key={w.id} value={w.id}>
              {w.nameEn ?? w.code} ({w.code})
            </option>
          ))}
        </select>
      </div>
      {data ? (
        <>
          <div className="mb-4 grid gap-3 sm:grid-cols-2">
            <div className="card p-4">
              <div className="text-xs uppercase text-slate-500">Total stock value</div>
              <div className="text-2xl font-semibold text-slate-800">{money(data.totalValue)}</div>
              <div className="text-xs text-slate-500">{data.itemCount} items with stock</div>
            </div>
            <div className="card p-4">
              <div className="mb-2 text-xs font-semibold uppercase text-slate-500">By warehouse</div>
              {data.byWarehouse.map((w) => (
                <KV key={w.warehouseId} label={`${w.name || w.code} (${w.itemCount})`}>
                  {money(w.value)}
                </KV>
              ))}
            </div>
          </div>
          <div className="grid gap-4 lg:grid-cols-3">
            <div className="card p-4">
              <div className="mb-2 text-xs font-semibold uppercase text-slate-500">By category</div>
              {data.byCategory.length === 0 ? <p className="text-xs text-slate-400">No stock.</p> : null}
              {data.byCategory.map((c) => (
                <KV key={c.categoryId || c.code} label={`${c.name} (${c.itemCount})`}>
                  {money(c.value)}
                </KV>
              ))}
            </div>
            <div className="card overflow-x-auto lg:col-span-2">
              <table className="min-w-full divide-y divide-slate-200">
                <thead className="bg-slate-50">
                  <tr>
                    <th className="table-th">Item</th>
                    <th className="table-th text-right">Qty</th>
                    <th className="table-th text-right">Avg cost</th>
                    <th className="table-th text-right">Value</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.items.map((i) => (
                    <tr key={i.itemId}>
                      <td className="table-td font-mono text-xs">{i.code}</td>
                      <td className="table-td text-right">{money(i.quantity)}</td>
                      <td className="table-td text-right">{money(i.avgCost)}</td>
                      <td className="table-td text-right font-medium">{money(i.value)}</td>
                    </tr>
                  ))}
                  {data.items.length === 0 ? <EmptyRow colSpan={4} label="No stock on hand" /> : null}
                </tbody>
              </table>
            </div>
          </div>
          <p className="mt-3 text-xs text-slate-500">The total equals the Inventory (1400) ledger balance for posted, non-reversed documents.</p>
        </>
      ) : !error ? (
        <Spinner />
      ) : null}
    </div>
  );
}
