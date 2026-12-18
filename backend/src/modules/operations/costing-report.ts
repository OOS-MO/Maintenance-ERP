// ============================================================
// PART 08 - Work-order costing report
//
//  GET /api/reports/work-order-costing?from&to&page&limit&format=json|csv
//  Permission: work_orders.view
//
//  Period report: for every work order with activity in [from, to] -
//  labour entries (workDate), posted stock issues (issueDate) or issued
//  invoices (issueDate) - it totals
//    partsCost  = posted, non-reversed stock issues linked to the WO
//    labourCost = labour entries (hours x rate)
//    totalCost  = partsCost + labourCost
//    revenue    = issued invoice lines linked to the WO (null when no
//                 issued invoice exists; margin then null)
//  Read-only: nothing in this module posts or writes business data.
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../../plugins/errors.js";
import { listQuerySchema, pageWindow, buildOrderBy } from "../../services/list-query.js";
import { D, roundMoney, type Decimal } from "../commercial/money.js";
import { toWire } from "../finance/common.js";
import { partsCostOf, revenueOf, REVENUE_INVOICE_STATUSES } from "./labour.js";

const reportQuery = listQuerySchema.extend({
  from: z.coerce.date(),
  to: z.coerce.date(),
  format: z.enum(["json", "csv"]).optional(),
});

function toCsv(rows: (string | number | null | undefined)[][]): string {
  return rows
    .map((row) => row.map((cell) => {
      const v = cell === null || cell === undefined ? "" : String(cell);
      return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
    })
    .join(","))
    .join("\n");
}

function csvReply(reply: { header: (k: string, v: string) => unknown }, filename: string, csv: string) {
  reply.header("Content-Type", "text/csv; charset=utf-8");
  reply.header("Content-Disposition", `attachment; filename="${filename}"`);
  return csv;
}

export default async function costingReportRoutes(app: FastifyInstance) {
  app.get("/work-order-costing", { preHandler: [app.requirePermission("work_orders.view")] }, async (req, reply) => {
    const q = reportQuery.parse(req.query);
    if (q.to <= q.from) throw new AppError(400, "INVALID_RANGE", "The report range must have from <= to");
    const tenantId = req.user!.tenantId;
    const range = { gte: q.from, lte: q.to };

    // work orders with any activity inside the period
    const [labourWos, issueWos, invoiceWos] = await Promise.all([
      app.prisma.workOrderLabour.findMany({ where: { tenantId, workDate: range }, select: { workOrderId: true } }),
      app.prisma.stockIssue.findMany({ where: { tenantId, issueDate: range }, select: { workOrderId: true } }),
      app.prisma.customerInvoice.findMany({ where: { tenantId, issueDate: range, status: { in: [...REVENUE_INVOICE_STATUSES] } }, select: { workOrderId: true } }),
    ]);
    const ids = [...new Set([...labourWos, ...issueWos, ...invoiceWos].map((r) => r.workOrderId).filter((id): id is string => Boolean(id)))];
    const where = { tenantId, deletedAt: null, id: { in: ids.length > 0 ? ids : ["none"] } };
    const [total, workOrders] = await Promise.all([
      app.prisma.workOrder.count({ where }),
      app.prisma.workOrder.findMany({
        where,
        include: {
          customer: { select: { id: true, code: true, firstName: true, lastName: true, companyName: true } },
          property: { select: { id: true, code: true, name: true } },
        },
        orderBy: buildOrderBy(q, { workOrderNumber: "workOrderNumber", status: "status", createdAt: "createdAt", plannedStartDate: "plannedStartDate" }),
        ...pageWindow(q),
      }),
    ]);

    const items = [];
    let partsTotal = new D(0);
    let labourTotal = new D(0);
    let revenueTotal = new D(0);
    let marginTotal = new D(0);
    for (const wo of workOrders) {
      const [partsCost, labourSum, revenueInfo] = await Promise.all([
        partsCostOf(app.prisma, tenantId, wo.id, range),
        app.prisma.workOrderLabour.aggregate({ where: { tenantId, workOrderId: wo.id, workDate: range }, _sum: { amount: true } }),
        revenueOf(app.prisma, tenantId, wo.id, range),
      ]);
      const labourCost = new D((labourSum._sum.amount as string | null) ?? 0);
      const totalCost = roundMoney(partsCost.plus(labourCost));
      const revenue = revenueInfo.revenue === null ? null : roundMoney(revenueInfo.revenue);
      const margin = revenue === null ? null : roundMoney(revenue.minus(totalCost));
      partsTotal = partsTotal.plus(partsCost);
      labourTotal = labourTotal.plus(labourCost);
      if (revenue !== null) revenueTotal = revenueTotal.plus(revenue);
      if (margin !== null) marginTotal = marginTotal.plus(margin);
      items.push({
        workOrderId: wo.id,
        workOrderNumber: wo.workOrderNumber,
        status: wo.status,
        customer: wo.customer,
        property: wo.property,
        partsCost: partsCost.toString(),
        labourCost: labourCost.toString(),
        totalCost: totalCost.toString(),
        revenue: revenue === null ? null : revenue.toString(),
        margin: margin === null ? null : margin.toString(),
        marginPercent: revenue === null || revenue.isZero() ? null : margin!.times(100).div(revenue).toDecimalPlaces(2, D.ROUND_HALF_UP).toString(),
      });
    }

    if (q.format === "csv") {
      const csv = toCsv([
        ["Work order", "Status", "Customer", "Property", "Parts cost", "Labour cost", "Total cost", "Revenue", "Margin"],
        ...items.map((i) => [i.workOrderNumber, i.status, i.customer.companyName ?? `${i.customer.firstName ?? ""} ${i.customer.lastName ?? ""}`.trim(), i.property.name, i.partsCost, i.labourCost, i.totalCost, i.revenue ?? "", i.margin ?? ""]),
        ["", "", "TOTAL", "", partsTotal.toFixed(2), labourTotal.toFixed(2), roundMoney(partsTotal.plus(labourTotal)).toFixed(2), revenueTotal.toFixed(2), marginTotal.toFixed(2)],
      ]);
      return csvReply(reply, `work-order-costing-${q.from.toISOString().slice(0, 10)}_${q.to.toISOString().slice(0, 10)}.csv`, csv);
    }

    const totals = {
      partsCost: roundMoney(partsTotal).toString(),
      labourCost: roundMoney(labourTotal).toString(),
      totalCost: roundMoney(partsTotal.plus(labourTotal)).toString(),
      revenue: roundMoney(revenueTotal).toString(),
      margin: roundMoney(marginTotal).toString(),
    };
    return toWire({ from: q.from.toISOString(), to: q.to.toISOString(), items, total, page: q.page, limit: q.limit, totals });
  });
}
