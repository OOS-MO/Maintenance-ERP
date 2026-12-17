// PART 04 §16-4: Quotations list - the commercial funnel. Rows link to
// the detail page; creation goes through the dedicated form page.
import { Link, useNavigate } from "react-router";
import { useAuth } from "../../auth/AuthContext";
import { ErrorBanner, Pagination, Spinner } from "../../components/ui";
import { EmptyRow, PageHeader, fmtDate, useCatalog, useList } from "../../components/master";
import { CommercialChip, PRIORITIES, QUOTATION_STATUSES, fmtAmount } from "../../components/commercial";
import { PriorityChip } from "../../components/ops";

interface QuotationRow {
  id: string;
  quotationNumber: string;
  revision: number;
  status: string;
  priority: string;
  currency: string;
  grandTotal: string;
  validUntil: string;
  isExpired: boolean;
  createdAt: string;
  customer: { id: string; code: string; firstName: string | null; lastName: string | null; companyName: string | null };
  property: { id: string; code: string; name: string };
  category: { id: string; nameEn: string };
  service: { id: string; nameEn: string } | null;
  serviceRequest: { id: string; requestNumber: string } | null;
  workOrder: { id: string; workOrderNumber: string } | null;
}

interface Customer {
  id: string;
  code: string;
  firstName: string | null;
  lastName: string | null;
  companyName: string | null;
}

const customerLabel = (c: { firstName: string | null; lastName: string | null; companyName: string | null }) =>
  c.companyName ?? `${c.firstName ?? ""} ${c.lastName ?? ""}`.trim();

export default function QuotationsPage() {
  const { hasPermission } = useAuth();
  const canCreate = hasPermission("quotations.create");
  const navigate = useNavigate();
  const list = useList<QuotationRow>("/api/quotations", 20);
  const customers = useCatalog<Customer>("/api/customers?limit=100");

  return (
    <div>
      <PageHeader
        title="Quotations / عروض الأسعار"
        subtitle="A quotation is the only source of a billable price - server-computed totals, immutable after sending, revised as rev n+1."
      >
        {canCreate ? (
          <button className="btn-primary" onClick={() => navigate("/commercial/quotations/new")}>+ New quotation</button>
        ) : null}
      </PageHeader>

      {list.error ? <ErrorBanner error={list.error} /> : null}

      <div className="mb-4 flex flex-wrap gap-2">
        <input
          className="input max-w-56"
          placeholder="Search number / customer…"
          value={list.q}
          onChange={(e) => list.setQ(e.target.value)}
        />
        <select
          className="input max-w-52"
          value={list.filters.status ?? ""}
          onChange={(e) => list.setFilters({ ...list.filters, status: e.target.value })}
        >
          <option value="">All statuses</option>
          {QUOTATION_STATUSES.map((s) => (
            <option key={s} value={s}>{s.replace(/_/g, " ").toLowerCase()}</option>
          ))}
        </select>
        <select
          className="input max-w-40"
          value={list.filters.priority ?? ""}
          onChange={(e) => list.setFilters({ ...list.filters, priority: e.target.value })}
        >
          <option value="">All priorities</option>
          {PRIORITIES.map((p) => (
            <option key={p} value={p}>{p.toLowerCase()}</option>
          ))}
        </select>
        <select
          className="input max-w-56"
          value={list.filters.customerId ?? ""}
          onChange={(e) => list.setFilters({ ...list.filters, customerId: e.target.value })}
        >
          <option value="">All customers</option>
          {customers.map((c) => (
            <option key={c.id} value={c.id}>{customerLabel(c)}</option>
          ))}
        </select>
        <input
          className="input max-w-44"
          type="date"
          aria-label="Created from"
          value={list.filters.dateFrom ?? ""}
          onChange={(e) => list.setFilters({ ...list.filters, dateFrom: e.target.value })}
        />
        <input
          className="input max-w-44"
          type="date"
          aria-label="Created to"
          value={list.filters.dateTo ?? ""}
          onChange={(e) => list.setFilters({ ...list.filters, dateTo: e.target.value })}
        />
        <input
          className="input max-w-36"
          type="number"
          min={0}
          step="0.01"
          placeholder="Min amount"
          aria-label="Minimum grand total"
          value={list.filters.minAmount ?? ""}
          onChange={(e) => list.setFilters({ ...list.filters, minAmount: e.target.value })}
        />
        <input
          className="input max-w-36"
          type="number"
          min={0}
          step="0.01"
          placeholder="Max amount"
          aria-label="Maximum grand total"
          value={list.filters.maxAmount ?? ""}
          onChange={(e) => list.setFilters({ ...list.filters, maxAmount: e.target.value })}
        />
      </div>

      {list.data ? (
        <div className="card overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200">
            <thead className="bg-slate-50">
              <tr>
                <th className="table-th">Quotation</th>
                <th className="table-th">Customer</th>
                <th className="table-th">Property</th>
                <th className="table-th">Priority</th>
                <th className="table-th">Status</th>
                <th className="table-th">Grand total</th>
                <th className="table-th">Valid until</th>
                <th className="table-th">Created</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {list.data.items.map((q) => (
                <tr key={q.id} className="hover:bg-slate-50">
                  <td className="table-td">
                    <Link className="font-mono text-xs font-medium text-blue-700 hover:underline" to={`/commercial/quotations/${q.id}`}>
                      {q.quotationNumber}
                    </Link>
                    <span className="ml-1 text-xs text-slate-400">rev {q.revision}</span>
                  </td>
                  <td className="table-td">{customerLabel(q.customer)}</td>
                  <td className="table-td text-slate-600">{q.property.name}</td>
                  <td className="table-td"><PriorityChip value={q.priority} /></td>
                  <td className="table-td">
                    <div className="flex flex-wrap items-center gap-1">
                      <CommercialChip value={q.status} />
                      {q.isExpired ? (
                        <span className="badge bg-amber-100 text-amber-700">Expired</span>
                      ) : null}
                    </div>
                  </td>
                  <td className="table-td font-medium">{fmtAmount(q.grandTotal, q.currency)}</td>
                  <td className="table-td text-slate-600">{fmtDate(q.validUntil)}</td>
                  <td className="table-td text-xs text-slate-400">{fmtDate(q.createdAt)}</td>
                </tr>
              ))}
              {list.data.items.length === 0 ? <EmptyRow colSpan={8} label="No quotations yet" /> : null}
            </tbody>
          </table>
          <Pagination page={list.page} limit={list.data.limit} total={list.data.total} onPageChange={list.setPage} />
        </div>
      ) : !list.error ? <Spinner /> : null}
    </div>
  );
}
