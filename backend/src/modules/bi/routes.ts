// ============================================================
// PART 11 - BI dashboards  /api/bi/*
//
// Read-only aggregations over POSTED business data, each endpoint
// scoped to a period [from, to] (+ filters) and to the caller's
// tenant. Nothing in this module writes business data. Every section
// also has a CSV export endpoint with the same filters:
//
//   GET /operations   jobs by status / priority, completions,
//                     SLA-overdue work orders
//   GET /finance      revenue (issued invoices), cash in / out
//                     (posted receipts / payments), AR + AP ageing
//   GET /inventory    stock value by warehouse, low stock, issue
//                     volume from the movement ledger
//   GET /technicians  per-technician jobs, hours, labour, parts
//                     cost and revenue
//   GET /<section>/export   the same numbers as CSV
//
// Permission: bi.view (BI_VIEWER system role).
// ============================================================
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { AppError } from "../../plugins/errors.js";
import { D, roundMoney, type Decimal } from "../commercial/money.js";
import { ZDATE, agingBucket, daysOverdue, toWire } from "../finance/common.js";

const rangeQuery = z.object({ from: ZDATE, to: ZDATE });

/** Work-order states that are finished for SLA purposes. */
const TERMINAL_WO = ["DRAFT", "PENDING_APPROVAL", "COMPLETED", "PENDING_VERIFICATION", "VERIFIED", "CLOSED", "CANCELLED"] as const;
/** Issued-and-later invoice states count as posted revenue. */
const REVENUE_INVOICE_STATUSES = ["ISSUED", "PARTIALLY_PAID", "PAID"] as const;

function parseRange(query: unknown) {
  const q = rangeQuery.parse(query);
  if (q.to < q.from) throw new AppError(400, "INVALID_RANGE", "The report range must have from <= to");
  return q;
}

function toCsv(rows: (string | number | null | undefined)[][]): string {
  return rows
    .map((row) => row.map((cell) => {
      const v = cell === null || cell === undefined ? "" : String(cell);
      return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
    }).join(","))
    .join("\n");
}

function csvReply(reply: FastifyReply, filename: string, csv: string) {
  reply.header("Content-Type", "text/csv; charset=utf-8");
  reply.header("Content-Disposition", `attachment; filename="${filename}"`);
  return csv;
}

const stamp = (from: Date, to: Date) => `${from.toISOString().slice(0, 10)}_${to.toISOString().slice(0, 10)}`;

/** Money on the wire: always 2 decimal places (e.g. "1000.00"). */
const m2 = (v: Decimal) => roundMoney(v).toFixed(2);

/** Sum of non-informational line totals of the given invoices (net revenue). */
async function invoiceLinesRevenue(prisma: FastifyInstance["prisma"], where: object): Promise<Decimal> {
  const invoices = await prisma.customerInvoice.findMany({ where, select: { lines: { where: { isInformational: false }, select: { lineTotal: true } } } });
  let sum = new D(0);
  for (const inv of invoices) for (const l of inv.lines) sum = sum.plus(new D(l.lineTotal));
  return roundMoney(sum);
}

/** Ageing buckets of one open-item kind (openAmount per bucket). */
async function ageingOf(prisma: FastifyInstance["prisma"], kind: "customerOpenItem" | "supplierOpenItem", tenantId: string, today: Date) {
  const rows = kind === "customerOpenItem"
    ? await prisma.customerOpenItem.findMany({ where: { tenantId, status: "OPEN" } })
    : await prisma.supplierOpenItem.findMany({ where: { tenantId, status: "OPEN" } });
  const buckets: Record<string, Decimal> = { CURRENT: new D(0), "1-30": new D(0), "31-60": new D(0), "61-90": new D(0), "90+": new D(0) };
  let total = new D(0);
  for (const r of rows) {
    const b = agingBucket(r.dueDate, today);
    const open = new D(r.openAmount);
    buckets[b] = buckets[b]!.plus(open);
    total = total.plus(open);
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(buckets)) out[k] = m2(v);
  return { buckets: out, total: m2(total) };
}

export default async function biRoutes(app: FastifyInstance) {
  const view = { preHandler: [app.requirePermission("bi.view")] };
  type Q = FastifyRequest["query"];

  // ---------------- Operations ----------------
  const operationsFilters = z.object({ priority: z.string().optional(), status: z.string().optional(), categoryId: z.string().optional() });

  app.get("/operations", view, async (req) => {
    const { from, to } = parseRange(req.query);
    const tenantId = req.user!.tenantId;
    const filters = operationsFilters.parse(req.query);
    const range = { gte: from, lte: to };
    const where = {
      tenantId,
      deletedAt: null,
      createdAt: range,
      ...(filters.priority ? { priority: filters.priority as never } : {}),
      ...(filters.status ? { status: { in: filters.status.split(",") as unknown as never[] } } : {}),
      ...(filters.categoryId ? { categoryId: filters.categoryId } : {}),
    };
    const [byStatus, byPriority, completed] = await Promise.all([
      app.prisma.workOrder.groupBy({ by: ["status"], where, _count: { _all: true } }),
      app.prisma.workOrder.groupBy({ by: ["priority"], where, _count: { _all: true } }),
      app.prisma.workOrder.count({ where: { tenantId, deletedAt: null, actualCompletionDate: range } }),
    ]);
    // SLA: active jobs whose planned completion date is already in the past
    const now = new Date();
    const overdueWhere = { tenantId, deletedAt: null, status: { notIn: [...TERMINAL_WO] }, plannedCompletionDate: { lt: now } };
    const [overdueCount, overdueRows] = await Promise.all([
      app.prisma.workOrder.count({ where: overdueWhere }),
      app.prisma.workOrder.findMany({
        where: overdueWhere,
        orderBy: { plannedCompletionDate: "asc" },
        take: 100,
        include: { customer: { select: { id: true, code: true, firstName: true, lastName: true, companyName: true } } },
      }),
    ]);
    return toWire({
      from: from.toISOString(),
      to: to.toISOString(),
      jobsByStatus: byStatus.map((r) => ({ status: r.status, count: r._count._all })).sort((a, b) => b.count - a.count),
      jobsByPriority: byPriority.map((r) => ({ priority: r.priority, count: r._count._all })).sort((a, b) => b.count - a.count),
      completedInPeriod: completed,
      overdue: {
        count: overdueCount,
        items: overdueRows.map((wo) => ({
          workOrderNumber: wo.workOrderNumber,
          status: wo.status,
          priority: wo.priority,
          customer: wo.customer.companyName ?? [wo.customer.firstName, wo.customer.lastName].filter(Boolean).join(" "),
          plannedCompletionDate: wo.plannedCompletionDate,
          daysOverdue: wo.plannedCompletionDate ? daysOverdue(wo.plannedCompletionDate, now) : null,
        })),
      },
    });
  });

  app.get("/operations/export", view, async (req, reply) => {
    const { from, to } = parseRange(req.query);
    const tenantId = req.user!.tenantId;
    const filters = operationsFilters.parse(req.query);
    const where = {
      tenantId,
      deletedAt: null,
      createdAt: { gte: from, lte: to },
      ...(filters.priority ? { priority: filters.priority as never } : {}),
      ...(filters.status ? { status: { in: filters.status.split(",") as unknown as never[] } } : {}),
      ...(filters.categoryId ? { categoryId: filters.categoryId } : {}),
    };
    const [byStatus, byPriority, completed, overdue] = await Promise.all([
      app.prisma.workOrder.groupBy({ by: ["status"], where, _count: { _all: true } }),
      app.prisma.workOrder.groupBy({ by: ["priority"], where, _count: { _all: true } }),
      app.prisma.workOrder.count({ where: { tenantId, deletedAt: null, actualCompletionDate: { gte: from, lte: to } } }),
      app.prisma.workOrder.count({ where: { tenantId, deletedAt: null, status: { notIn: [...TERMINAL_WO] }, plannedCompletionDate: { lt: new Date() } } }),
    ]);
    const csv = toCsv([
      ["Metric", "Value"],
      ["Jobs by status", ""],
      ...byStatus.map((r) => [r.status, r._count._all]),
      ["Jobs by priority", ""],
      ...byPriority.map((r) => [r.priority, r._count._all]),
      ["Completed in period", completed],
      ["Overdue (active, planned completion passed)", overdue],
    ]);
    return csvReply(reply, `bi-operations-${stamp(from, to)}.csv`, csv);
  });

  // ---------------- Finance ----------------
  async function financeData(req: FastifyRequest) {
    const { from, to } = parseRange(req.query);
    const tenantId = req.user!.tenantId;
    const range = { gte: from, lte: to };
    const [revenue, cashIn, cashOut, ar, ap] = await Promise.all([
      invoiceLinesRevenue(app.prisma, { tenantId, status: { in: [...REVENUE_INVOICE_STATUSES] }, issueDate: range }),
      app.prisma.customerReceipt.aggregate({ where: { tenantId, status: "POSTED", receiptDate: range }, _sum: { amount: true } }),
      app.prisma.payment.aggregate({ where: { tenantId, status: "POSTED", paymentDate: range }, _sum: { amount: true } }),
      ageingOf(app.prisma, "customerOpenItem", tenantId, new Date()),
      ageingOf(app.prisma, "supplierOpenItem", tenantId, new Date()),
    ]);
    return {
      from: from.toISOString(),
      to: to.toISOString(),
      revenue: revenue.toFixed(2),
      cashIn: m2(new D((cashIn._sum.amount as string | null) ?? 0)),
      cashOut: m2(new D((cashOut._sum.amount as string | null) ?? 0)),
      arAgeing: ar.buckets,
      arOpenTotal: ar.total,
      apAgeing: ap.buckets,
      apOpenTotal: ap.total,
    };
  }

  app.get("/finance", view, async (req) => toWire(await financeData(req)));

  app.get("/finance/export", view, async (req, reply) => {
    const d = await financeData(req);
    const csv = toCsv([
      ["Metric", "Amount"],
      ["Revenue (issued invoices, net of VAT)", d.revenue],
      ["Cash in (posted receipts)", d.cashIn],
      ["Cash out (posted payments)", d.cashOut],
      ["AR ageing", ""],
      ...Object.entries(d.arAgeing).map(([k, v]) => [`AR ${k}`, v]),
      ["AR open total", d.arOpenTotal],
      ["AP ageing", ""],
      ...Object.entries(d.apAgeing).map(([k, v]) => [`AP ${k}`, v]),
      ["AP open total", d.apOpenTotal],
    ]);
    return csvReply(reply, `bi-finance-${stamp(new Date(d.from), new Date(d.to))}.csv`, csv);
  });

  // ---------------- Inventory ----------------
  async function inventoryData(req: FastifyRequest) {
    const { from, to } = parseRange(req.query);
    const tenantId = req.user!.tenantId;
    const filters = z.object({ warehouseId: z.string().optional() }).parse(req.query);
    const range = { gte: from, lte: to };
    // current stock value snapshot (by warehouse)
    const balances = await app.prisma.stockBalance.findMany({ where: { tenantId, ...(filters.warehouseId ? { warehouseId: filters.warehouseId } : {}) } });
    const warehouses = await app.prisma.warehouse.findMany({ where: { tenantId } });
    const byWh = new Map<string, Decimal>();
    let stockValue = new D(0);
    for (const b of balances) {
      const v = new D(b.value);
      byWh.set(b.warehouseId, (byWh.get(b.warehouseId) ?? new D(0)).plus(v));
      stockValue = stockValue.plus(v);
    }
    // low stock: below reorder level or below minimum
    const items = await app.prisma.inventoryItem.findMany({ where: { tenantId, id: { in: balances.map((b) => b.itemId) } }, select: { id: true, code: true, nameEn: true, reorderLevel: true, minStockLevel: true } });
    const lowStock = balances
      .map((b) => {
        const item = items.find((i) => i.id === b.itemId);
        if (!item) return null;
        const qty = new D(b.quantity);
        const reorder = new D(item.reorderLevel);
        const min = new D(item.minStockLevel);
        const belowReorder = reorder.greaterThan(0) && qty.lessThanOrEqualTo(reorder);
        const belowMin = min.greaterThan(0) && qty.lessThan(min);
        if (!belowReorder && !belowMin) return null;
        return {
          itemCode: item.code,
          itemName: item.nameEn,
          warehouse: warehouses.find((w) => w.id === b.warehouseId)?.code ?? null,
          quantity: qty.toString(),
          reorderLevel: reorder.toString(),
          minStockLevel: min.toString(),
          value: m2(new D(b.value)),
          belowMin,
        };
      })
      .filter((r): r is NonNullable<typeof r> => r !== null)
      .sort((a, b) => a.itemCode.localeCompare(b.itemCode));
    // issue volume straight from the immutable movement ledger
    const movements = await app.prisma.inventoryMovement.findMany({
      where: { tenantId, movementType: "ISSUE", movementDate: range, ...(filters.warehouseId ? { warehouseId: filters.warehouseId } : {}) },
      select: { warehouseId: true, value: true, documentType: true },
    });
    let issueValue = new D(0);
    const issuesByWh = new Map<string, Decimal>();
    const issuesByDoc = new Map<string, Decimal>();
    for (const m of movements) {
      const v = new D(m.value).abs();
      issueValue = issueValue.plus(v);
      issuesByWh.set(m.warehouseId, (issuesByWh.get(m.warehouseId) ?? new D(0)).plus(v));
      issuesByDoc.set(m.documentType, (issuesByDoc.get(m.documentType) ?? new D(0)).plus(v));
    }
    return {
      from: from.toISOString(),
      to: to.toISOString(),
      stockValue: m2(stockValue),
      byWarehouse: [...byWh.entries()].map(([id, v]) => ({ warehouse: warehouses.find((w) => w.id === id)?.code ?? id, value: m2(v) })).sort((a, b) => a.warehouse.localeCompare(b.warehouse)),
      lowStock,
      issueVolume: {
        count: movements.length,
        value: m2(issueValue),
        byWarehouse: [...issuesByWh.entries()].map(([id, v]) => ({ warehouse: warehouses.find((w) => w.id === id)?.code ?? id, value: m2(v) })).sort((a, b) => a.warehouse.localeCompare(b.warehouse)),
        byDocumentType: [...issuesByDoc.entries()].map(([doc, v]) => ({ documentType: doc, value: m2(v) })).sort((a, b) => a.documentType.localeCompare(b.documentType)),
      },
    };
  }

  app.get("/inventory", view, async (req) => toWire(await inventoryData(req)));

  app.get("/inventory/export", view, async (req, reply) => {
    const d = await inventoryData(req);
    const csv = toCsv([
      ["Metric", "Value"],
      ["Stock value (current)", d.stockValue],
      ["Stock value by warehouse", ""],
      ...d.byWarehouse.map((r) => [r.warehouse, r.value]),
      ["Issue volume (movement ledger)", d.issueVolume.count, d.issueVolume.value],
      ["Issues by warehouse", ""],
      ...d.issueVolume.byWarehouse.map((r) => [r.warehouse, r.value]),
      ["Low stock items", "Quantity", "Reorder level", "Min level", "Value"],
      ...d.lowStock.map((r) => [`${r.itemCode} - ${r.itemName} (${r.warehouse})`, r.quantity, r.reorderLevel, r.minStockLevel, r.value]),
    ]);
    return csvReply(reply, `bi-inventory-${stamp(new Date(d.from), new Date(d.to))}.csv`, csv);
  });

  // ---------------- Technician performance ----------------
  async function technicianData(req: FastifyRequest) {
    const { from, to } = parseRange(req.query);
    const tenantId = req.user!.tenantId;
    const range = { gte: from, lte: to };
    const technicians = await app.prisma.technician.findMany({ where: { tenantId }, select: { id: true, code: true, fullName: true, status: true } });
    // completed jobs per primary technician
    const completed = await app.prisma.workOrder.groupBy({
      by: ["primaryTechnicianId"],
      where: { tenantId, deletedAt: null, actualCompletionDate: range, primaryTechnicianId: { not: null } },
      _count: { _all: true },
    });
    // labour hours + cost per technician
    const labour = await app.prisma.workOrderLabour.groupBy({
      by: ["technicianId"],
      where: { tenantId, workDate: range },
      _sum: { hours: true, amount: true },
    });
    // parts cost: direct TECHNICIAN issues + WORK_ORDER issues of the tech's primary jobs
    const techIssues = await app.prisma.stockIssue.groupBy({
      by: ["technicianId"],
      where: { tenantId, status: "POSTED", issueDate: range, technicianId: { not: null } },
      _sum: { costTotal: true },
    });
    const woIssueRows = await app.prisma.stockIssue.findMany({
      where: { tenantId, status: "POSTED", issueDate: range, issueType: "WORK_ORDER", workOrderId: { not: null } },
      select: { costTotal: true, workOrderId: true },
    });
    const woIds = [...new Set(woIssueRows.map((r) => r.workOrderId).filter((id): id is string => Boolean(id)))];
    const primaryOf = new Map((await app.prisma.workOrder.findMany({ where: { tenantId, id: { in: woIds } }, select: { id: true, primaryTechnicianId: true } })).map((w) => [w.id, w.primaryTechnicianId]));
    const woPartsByTech = new Map<string, Decimal>();
    for (const r of woIssueRows) {
      const tech = r.workOrderId ? primaryOf.get(r.workOrderId) : null;
      if (!tech) continue;
      woPartsByTech.set(tech, (woPartsByTech.get(tech) ?? new D(0)).plus(new D(r.costTotal)));
    }
    // revenue: issued invoices linked to the tech's primary jobs
    const invoices = await app.prisma.customerInvoice.findMany({
      where: { tenantId, status: { in: [...REVENUE_INVOICE_STATUSES] }, issueDate: range, workOrderId: { not: null } },
      select: { workOrderId: true, lines: { where: { isInformational: false }, select: { lineTotal: true } } },
    });
    const invWoIds = [...new Set(invoices.map((i) => i.workOrderId).filter((id): id is string => Boolean(id)))];
    const invPrimaryOf = new Map((await app.prisma.workOrder.findMany({ where: { tenantId, id: { in: invWoIds } }, select: { id: true, primaryTechnicianId: true } })).map((w) => [w.id, w.primaryTechnicianId]));
    const revenueByTech = new Map<string, Decimal>();
    for (const inv of invoices) {
      const tech = inv.workOrderId ? invPrimaryOf.get(inv.workOrderId) : null;
      if (!tech) continue;
      const sum = inv.lines.reduce((s: Decimal, l) => s.plus(new D(l.lineTotal)), new D(0));
      revenueByTech.set(tech, (revenueByTech.get(tech) ?? new D(0)).plus(sum));
    }
    const jobs = new Map(completed.map((r) => [r.primaryTechnicianId!, r._count._all]));
    const hoursByTech = new Map<string, { hours: Decimal; amount: Decimal }>();
    for (const l of labour) hoursByTech.set(l.technicianId, { hours: new D(l._sum.hours ?? 0), amount: new D(l._sum.amount ?? 0) });
    const techIssuesMap = new Map(techIssues.map((r) => [r.technicianId!, new D(r._sum.costTotal ?? 0)]));

    const items = technicians.map((t) => {
      const hours = hoursByTech.get(t.id);
      const partsCost = (techIssuesMap.get(t.id) ?? new D(0)).plus(woPartsByTech.get(t.id) ?? new D(0));
      return {
        technicianId: t.id,
        code: t.code,
        fullName: t.fullName,
        status: t.status,
        jobsCompleted: jobs.get(t.id) ?? 0,
        hours: hours ? hours.hours.toFixed(2) : "0.00",
        labourCost: hours ? m2(hours.amount) : "0.00",
        partsCost: m2(partsCost),
        revenue: m2(revenueByTech.get(t.id) ?? new D(0)),
      };
    }).sort((a, b) => b.jobsCompleted - a.jobsCompleted || a.code.localeCompare(b.code));
    const totals = {
      jobsCompleted: items.reduce((s, i) => s + i.jobsCompleted, 0),
      hours: items.reduce((s, i) => s.plus(new D(i.hours)), new D(0)).toFixed(2),
      labourCost: m2(items.reduce((s, i) => s.plus(new D(i.labourCost)), new D(0))),
      partsCost: m2(items.reduce((s, i) => s.plus(new D(i.partsCost)), new D(0))),
      revenue: m2(items.reduce((s, i) => s.plus(new D(i.revenue)), new D(0))),
    };
    return { from: from.toISOString(), to: to.toISOString(), items, totals };
  }

  app.get("/technicians", view, async (req) => toWire(await technicianData(req)));

  app.get("/technicians/export", view, async (req, reply) => {
    const d = await technicianData(req);
    const csv = toCsv([
      ["Technician", "Code", "Status", "Jobs completed", "Hours", "Labour cost", "Parts cost", "Revenue"],
      ...d.items.map((i) => [i.fullName, i.code, i.status, i.jobsCompleted, i.hours, i.labourCost, i.partsCost, i.revenue]),
      ["TOTAL", "", "", d.totals.jobsCompleted, d.totals.hours, d.totals.labourCost, d.totals.partsCost, d.totals.revenue],
    ]);
    return csvReply(reply, `bi-technicians-${stamp(new Date(d.from), new Date(d.to))}.csv`, csv);
  });
}
