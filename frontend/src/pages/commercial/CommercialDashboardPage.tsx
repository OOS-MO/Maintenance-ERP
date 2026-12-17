// PART 04 §16-7: Commercial dashboard - quotation funnel, approval KPIs,
// inspection-fee collection, price-range usage and price-list coverage.
// Lightweight, read-only; every number comes from the database.
import { Link } from "react-router";
import { ErrorBanner, Spinner } from "../../components/ui";
import { PageHeader, fmtDate } from "../../components/master";
import { CommercialChip, fmtAmount } from "../../components/commercial";
import { OpsChip, PriorityChip, SectionCard, useDetail } from "../../components/ops";

interface CountValue {
  count: number;
  value: string;
}
interface CountAmount {
  count: number;
  amount: string;
}

interface CommercialDashboard {
  funnel: Record<string, CountValue>;
  approval: {
    decidedCount: number;
    approvedCount: number;
    approvalRate: number | null;
    averageQuotationValue: string | null;
    averageTimeToApprovalHours: number | null;
  };
  inspectionFees: {
    byStatus: Record<string, CountAmount>;
    byCollector: Record<string, CountAmount>;
    deductible: boolean;
    clearingNote: string;
  };
  priceRangeUsage: { finalPriceDiffering: number; overrides: number };
  topServices: { service: { code: string; nameEn: string; nameAr: string | null } | null; quotationLineCount: number; totalValue: string }[];
  priceListCoverage: { activeServices: number; pricedServices: number; coveragePercent: number | null };
  unapprovedExecutedJobs: {
    id: string;
    workOrderNumber: string;
    status: string;
    priority: string;
    executedWithoutApprovalReason: string | null;
    actualStartDate: string | null;
    customer: { firstName: string | null; lastName: string | null; companyName: string | null };
    hasQuotation: boolean;
  }[];
  pendingSupplementalQuotations: {
    id: string;
    quotationNumber: string;
    revision: number;
    status: string;
    addendumOfWorkOrder: { id: string; workOrderNumber: string } | null;
  }[];
}

const FUNNEL_ORDER = [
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
];

const customerLabel = (c: { firstName: string | null; lastName: string | null; companyName: string | null }) =>
  c.companyName ?? `${c.firstName ?? ""} ${c.lastName ?? ""}`.trim();

export default function CommercialDashboardPage() {
  const { data, error } = useDetail<CommercialDashboard>("/api/dashboard/commercial");

  if (!data) {
    return (
      <div>
        <PageHeader title="Commercial Dashboard / لوحة التجارية" subtitle="Quotation funnel, approvals, fees and pricing health" />
        {error ? <ErrorBanner error={error} /> : <Spinner />}
      </div>
    );
  }

  const funnelRows = FUNNEL_ORDER.filter((s) => data.funnel[s]);
  const coverage = data.priceListCoverage;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Commercial Dashboard / لوحة التجارية"
        subtitle="Quotation funnel, approval performance, inspection-fee collection and price-list coverage - no accounting entries here."
      />

      {error ? <ErrorBanner error={error} /> : null}

      <div className="grid gap-6 lg:grid-cols-3">
        {/* ---- funnel ---- */}
        <SectionCard title="Quotation funnel" subtitle="Count + value per status">
          {funnelRows.length === 0 ? (
            <p className="text-sm text-slate-400">No data yet - no quotations exist.</p>
          ) : (
            <ul className="space-y-2">
              {funnelRows.map((status) => (
                <li key={status} className="flex items-center justify-between gap-2 text-sm">
                  <CommercialChip value={status} />
                  <span className="text-slate-500">
                    {data.funnel[status].count} · <strong className="text-slate-700">{fmtAmount(data.funnel[status].value, "EGP")}</strong>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>

        {/* ---- approval KPIs ---- */}
        <SectionCard title="Approvals" subtitle="Customer decisions on sent quotations">
          <div className="space-y-3 text-sm">
            <div className="flex items-center justify-between">
              <span className="text-slate-500">Approval rate</span>
              <strong>{data.approval.approvalRate === null ? "No data yet" : `${Math.round(data.approval.approvalRate * 100)}% (${data.approval.approvedCount}/${data.approval.decidedCount})`}</strong>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-500">Average quotation value</span>
              <strong>{data.approval.averageQuotationValue ? fmtAmount(data.approval.averageQuotationValue, "EGP") : "No data yet"}</strong>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-500">Avg time to approval</span>
              <strong>
                {data.approval.averageTimeToApprovalHours === null
                  ? "No data yet"
                  : `${data.approval.averageTimeToApprovalHours < 24
                      ? `${Math.round(data.approval.averageTimeToApprovalHours)} h`
                      : `${(data.approval.averageTimeToApprovalHours / 24).toFixed(1)} d`}`}
              </strong>
            </div>
          </div>
        </SectionCard>

        {/* ---- inspection fees ---- */}
        <SectionCard title="Inspection fees" subtitle={data.inspectionFees.deductible ? "Deductible from the repair value" : "Not deductible"}>
          <ul className="space-y-2 text-sm">
            {["PENDING", "COLLECTED", "DEDUCTED", "WAIVED", "CANCELLED"]
              .filter((s) => data.inspectionFees.byStatus[s])
              .map((s) => (
                <li key={s} className="flex items-center justify-between gap-2">
                  <CommercialChip value={s} />
                  <span className="text-slate-500">
                    {data.inspectionFees.byStatus[s].count} · <strong className="text-slate-700">{fmtAmount(data.inspectionFees.byStatus[s].amount, "EGP")}</strong>
                  </span>
                </li>
              ))}
          </ul>
          {Object.keys(data.inspectionFees.byStatus).length === 0 ? <p className="text-sm text-slate-400">No data yet.</p> : null}
          <div className="mt-3 border-t border-slate-100 pt-3 text-xs text-slate-500">
            <div className="mb-1 font-semibold uppercase tracking-wider text-slate-400">By collector (COLLECTED / DEDUCTED)</div>
            {["COMPANY", "TECHNICIAN", "UNCOLLECTED"].map((k) => (
              <div key={k} className="flex items-center justify-between">
                <span>{k === "UNCOLLECTED" ? "Unrecorded collector" : k === "COMPANY" ? "Company" : "Technician"}</span>
                <span>
                  {data.inspectionFees.byCollector[k]
                    ? `${data.inspectionFees.byCollector[k].count} · ${fmtAmount(data.inspectionFees.byCollector[k].amount, "EGP")}`
                    : "—"}
                </span>
              </div>
            ))}
            <p className="mt-2 text-amber-700">{data.inspectionFees.clearingNote}</p>
          </div>
        </SectionCard>

        {/* ---- price range usage ---- */}
        <SectionCard title="Price-range usage" subtitle="Technician final prices vs the published base price">
          <div className="space-y-3 text-sm">
            <div className="flex items-center justify-between">
              <span className="text-slate-500">Final prices differing from base</span>
              <strong>{data.priceRangeUsage.finalPriceDiffering}</strong>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-500">Out-of-range overrides (audited)</span>
              <strong>{data.priceRangeUsage.overrides}</strong>
            </div>
          </div>
        </SectionCard>

        {/* ---- price list coverage ---- */}
        <SectionCard title="Price-list coverage" subtitle="Active services with a live published price">
          {coverage.activeServices === 0 ? (
            <p className="text-sm text-slate-400">No data yet - no active services.</p>
          ) : (
            <>
              <div className="mb-2 flex items-center justify-between text-sm">
                <span className="text-slate-500">Priced / active services</span>
                <strong>{coverage.pricedServices} / {coverage.activeServices}</strong>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                <div className="h-full rounded-full bg-blue-700" style={{ width: `${Math.round(coverage.coveragePercent ?? 0)}%` }} />
              </div>
              <p className="mt-1 text-xs text-slate-400">
                {coverage.coveragePercent === null ? "No data yet" : `${coverage.coveragePercent.toFixed(1)}% covered`}
              </p>
            </>
          )}
        </SectionCard>

        {/* ---- top services ---- */}
        <SectionCard title="Top services" subtitle="By quotation line value (approved / converted)">
          {data.topServices.length === 0 ? (
            <p className="text-sm text-slate-400">No data yet - no approved SERVICE lines.</p>
          ) : (
            <ul className="space-y-2">
              {data.topServices.map((row, i) => (
                <li key={i} className="flex items-center justify-between gap-2 text-sm">
                  <span className="truncate text-slate-700">
                    {row.service ? `${row.service.nameEn} (${row.service.code})` : "— deleted service —"}
                  </span>
                  <span className="shrink-0 text-slate-500">
                    {row.quotationLineCount} · <strong className="text-slate-700">{fmtAmount(row.totalValue, "EGP")}</strong>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>
      </div>

      {/* ---- unapproved executed jobs ---- */}
      <SectionCard title="Unapproved executed jobs" subtitle="Audited emergency exception (PART 04 §9)">
        {data.unapprovedExecutedJobs.length === 0 ? (
          <p className="text-sm text-slate-400">No data yet - every executed job has quotation approval.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200">
              <thead className="bg-slate-50">
                <tr>
                  <th className="table-th">Work order</th>
                  <th className="table-th">Customer</th>
                  <th className="table-th">Reason</th>
                  <th className="table-th">Started</th>
                  <th className="table-th">Priority</th>
                  <th className="table-th">Status</th>
                  <th className="table-th">Quotation</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.unapprovedExecutedJobs.map((wo) => (
                  <tr key={wo.id}>
                    <td className="table-td">
                      <Link className="font-mono text-xs font-medium text-blue-700 hover:underline" to={`/operations/work-orders/${wo.id}`}>
                        {wo.workOrderNumber}
                      </Link>
                    </td>
                    <td className="table-td">{customerLabel(wo.customer)}</td>
                    <td className="table-td max-w-64 text-xs text-slate-500">{wo.executedWithoutApprovalReason ?? "—"}</td>
                    <td className="table-td text-xs">{fmtDate(wo.actualStartDate)}</td>
                    <td className="table-td"><PriorityChip value={wo.priority} /></td>
                    <td className="table-td"><OpsChip value={wo.status} /></td>
                    <td className="table-td">
                      {wo.hasQuotation ? (
                        <span className="badge bg-emerald-100 text-emerald-700">Has quotation</span>
                      ) : (
                        <span className="badge bg-red-100 text-red-700">No quotation</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      {/* ---- pending supplemental quotations ---- */}
      <SectionCard title="Supplemental quotations pending decision" subtitle="Addendum quotations for additional work discovered on site">
        {data.pendingSupplementalQuotations.length === 0 ? (
          <p className="text-sm text-slate-400">No data yet - no supplemental quotations awaiting a customer decision.</p>
        ) : (
          <ul className="space-y-2">
            {data.pendingSupplementalQuotations.map((q) => (
              <li key={q.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-100 px-3 py-2">
                <div className="text-sm">
                  <Link className="font-mono text-xs font-medium text-blue-700 hover:underline" to={`/commercial/quotations/${q.id}`}>
                    {q.quotationNumber}
                  </Link>
                  <span className="ml-1 text-xs text-slate-400">rev {q.revision}</span>
                  {q.addendumOfWorkOrder ? (
                    <span className="ml-2 text-xs text-slate-400">
                      for{" "}
                      <Link className="text-blue-700 hover:underline" to={`/operations/work-orders/${q.addendumOfWorkOrder.id}`}>
                        {q.addendumOfWorkOrder.workOrderNumber}
                      </Link>
                    </span>
                  ) : null}
                </div>
                <CommercialChip value={q.status} />
              </li>
            ))}
          </ul>
        )}
      </SectionCard>
    </div>
  );
}
