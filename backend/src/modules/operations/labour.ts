// ============================================================
// PART 08 - Work-order labour + costing
//
//  /api/work-orders/:id/labour
//    GET    list labour entries (work_orders.view)
//    POST   create one    (work_orders.update)
//    PATCH  /:labourId    (work_orders.update)
//    DELETE /:labourId     (work_orders.update)
//  /api/work-orders/:id/cost
//    GET    cost summary   (work_orders.view)
//
//  Labour amount = hours x hourlyRate, rounded HALF_UP to 2dp. The
//  hourly rate defaults to the labour.defaultHourlyRate setting; the
//  seeded default "0" means "not configured" and forces an explicit
//  rate (HOURLY_RATE_REQUIRED) so hours are never costed at zero
//  silently. NO accounting posting happens in PART 08 - the costing
//  report is read-only (parts cost = posted stock issues, revenue =
//  issued invoice lines).
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { parseBody } from "../../services/list-query.js";
import { getLabourSettings } from "../../services/settings.js";
import { D, roundMoney, type Decimal } from "../commercial/money.js";
import { ZDATE, notFound, toWire } from "../finance/common.js";

const ZHOURS = z
  .string()
  .trim()
  .regex(/^\d{1,4}(\.\d{1,2})?$/, "Hours must be a positive decimal string with at most 2 decimals");
const ZRATE = z
  .string()
  .trim()
  .regex(/^\d{1,10}(\.\d{1,4})?$/, "Hourly rate must be a non-negative decimal string with at most 4 decimals");

const labourCreateSchema = z.object({
  technicianId: z.string().min(1),
  date: ZDATE,
  hours: ZHOURS,
  hourlyRate: ZRATE.optional(),
  notes: z.string().trim().max(1000).optional(),
});
const labourPatchSchema = z.object({
  technicianId: z.string().min(1).optional(),
  date: ZDATE.optional(),
  hours: ZHOURS.optional(),
  hourlyRate: ZRATE.optional(),
  notes: z.string().trim().max(1000).optional(),
});

/** Invoice statuses whose lines count as realized revenue (issued). */
export const REVENUE_INVOICE_STATUSES = ["ISSUED", "PARTIALLY_PAID", "PAID"] as const;

/** Resolve + validate the inputs of one labour entry; returns the row. */
async function validateLabourEntry(
  app: FastifyInstance,
  tenantId: string,
  entry: { technicianId: string; date: Date; hours: string; hourlyRate?: string; notes?: string | null }
): Promise<{ technicianId: string; workDate: Date; hours: Decimal; hourlyRate: Decimal; amount: Decimal; notes: string | null }> {
  const technician = await app.prisma.technician.findFirst({ where: { id: entry.technicianId, tenantId } });
  if (!technician) throw new AppError(400, "INVALID_REFERENCE", "Technician does not exist in this tenant");
  if (technician.status !== "ACTIVE") throw new AppError(409, "TECHNICIAN_INACTIVE", `Technician ${technician.fullName} is ${technician.status}`);
  const hours = new D(entry.hours);
  if (!hours.greaterThan(0)) throw new AppError(400, "INVALID_HOURS", "Hours must be greater than zero");
  // rate resolution: explicit value -> labour.defaultHourlyRate setting
  // ("0" = not configured -> must be entered)
  const settings = await getLabourSettings(app, tenantId);
  const rate = new D(entry.hourlyRate ?? settings.defaultHourlyRate);
  if (!rate.greaterThan(0)) throw new AppError(400, "HOURLY_RATE_REQUIRED", "An hourly rate is required (the labour.defaultHourlyRate setting is not configured)");
  const amount = roundMoney(hours.times(rate));
  if (!amount.greaterThan(0)) throw new AppError(400, "INVALID_HOURS", "The labour amount must be greater than zero");
  return { technicianId: technician.id, workDate: entry.date, hours, hourlyRate: rate, amount, notes: entry.notes ?? null };
}

/** Load a work order (tenant-scoped, not deleted). */
async function loadWorkOrder(app: FastifyInstance, tenantId: string, id: string) {
  const wo = await app.prisma.workOrder.findFirst({ where: { id, tenantId, deletedAt: null } });
  if (!wo) notFound("Work order");
  return wo!;
}

/** Sum of posted (non-reversed) stock-issue costs linked to a work order. */
export async function partsCostOf(prisma: FastifyInstance["prisma"], tenantId: string, workOrderId: string, issueDateRange?: { gte: Date; lte: Date }): Promise<Decimal> {
  const rows = await prisma.stockIssue.aggregate({
    where: { tenantId, workOrderId, status: "POSTED", ...(issueDateRange ? { issueDate: issueDateRange } : {}) },
    _sum: { costTotal: true },
  });
  return new D((rows._sum.costTotal as string | null) ?? 0);
}

/** Revenue of issued invoices linked to the work order; null when no
 * issued invoice exists (margin stays null). Net of VAT: invoice line
 * totals (lineTotal), informational lines excluded. */
export async function revenueOf(prisma: FastifyInstance["prisma"], tenantId: string, workOrderId: string, issueDateRange?: { gte: Date; lte: Date }): Promise<{ revenue: Decimal | null; invoices: { invoiceId: string; invoiceNumber: string; lineTotal: string }[] }> {
  const invoices = await prisma.customerInvoice.findMany({
    where: { tenantId, workOrderId, status: { in: [...REVENUE_INVOICE_STATUSES] }, ...(issueDateRange ? { issueDate: issueDateRange } : {}) },
    select: { id: true, invoiceNumber: true, lines: { where: { isInformational: false }, select: { lineTotal: true } } },
  });
  const out: { invoiceId: string; invoiceNumber: string; lineTotal: string }[] = [];
  let sum = new D(0);
  for (const inv of invoices) {
    const lineTotal = roundMoney(inv.lines.reduce((s, l) => s.plus(new D(l.lineTotal)), new D(0)));
    out.push({ invoiceId: inv.id, invoiceNumber: inv.invoiceNumber, lineTotal: lineTotal.toString() });
    sum = sum.plus(lineTotal);
  }
  return { revenue: invoices.length > 0 ? sum : null, invoices: out };
}

export default async function labourRoutes(app: FastifyInstance) {
  // ---------------- Labour entries ----------------
  app.get<{ Params: { id: string } }>("/:id/labour", { preHandler: [app.requirePermission("work_orders.view")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const wo = await loadWorkOrder(app, tenantId, req.params.id);
    const items = await app.prisma.workOrderLabour.findMany({
      where: { tenantId, workOrderId: wo.id },
      orderBy: [{ workDate: "desc" }, { createdAt: "desc" }],
    });
    const technicians = await app.prisma.technician.findMany({ where: { tenantId, id: { in: items.map((l) => l.technicianId) } }, select: { id: true, code: true, fullName: true } });
    return toWire({ items: items.map((l) => ({ ...l, technician: technicians.find((t) => t.id === l.technicianId) ?? null })), total: items.length });
  });

  app.post<{ Params: { id: string } }>("/:id/labour", { preHandler: [app.requirePermission("work_orders.update")] }, async (req, reply) => {
    const body = parseBody(labourCreateSchema, req.body);
    const tenantId = req.user!.tenantId;
    const wo = await loadWorkOrder(app, tenantId, req.params.id);
    if (wo.status === "CANCELLED") throw new AppError(409, "INVALID_STATE", "Labour cannot be recorded on a CANCELLED work order");
    const row = await validateLabourEntry(app, tenantId, body);
    const created = await app.prisma.workOrderLabour.create({
      data: { tenantId, workOrderId: wo.id, ...row, createdBy: req.user!.id, updatedBy: req.user!.id },
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "work_orders", action: "WO_LABOUR_CREATED", entityType: "WorkOrderLabour", entityId: created.id, after: { workOrderId: wo.id, workOrderNumber: wo.workOrderNumber, technicianId: row.technicianId, date: row.workDate.toISOString().slice(0, 10), hours: row.hours.toString(), hourlyRate: row.hourlyRate.toString(), amount: row.amount.toString() }, ...requestMeta(req) });
    reply.status(201);
    return toWire(created);
  });

  app.patch<{ Params: { id: string; labourId: string } }>("/:id/labour/:labourId", { preHandler: [app.requirePermission("work_orders.update")] }, async (req) => {
    const body = parseBody(labourPatchSchema, req.body);
    const tenantId = req.user!.tenantId;
    const wo = await loadWorkOrder(app, tenantId, req.params.id);
    const existing = await app.prisma.workOrderLabour.findFirst({ where: { id: req.params.labourId, tenantId, workOrderId: wo.id } });
    if (!existing) notFound("Labour entry");
    const merged = {
      technicianId: body.technicianId ?? existing!.technicianId,
      date: body.date ?? existing!.workDate,
      hours: body.hours ?? existing!.hours.toString(),
      hourlyRate: body.hourlyRate ?? existing!.hourlyRate.toString(),
      notes: body.notes !== undefined ? body.notes || null : existing!.notes,
    };
    const row = await validateLabourEntry(app, tenantId, merged);
    const updated = await app.prisma.workOrderLabour.update({ where: { id: existing!.id }, data: { ...row, updatedBy: req.user!.id } });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "work_orders", action: "WO_LABOUR_UPDATED", entityType: "WorkOrderLabour", entityId: updated.id, before: { hours: existing!.hours.toString(), amount: existing!.amount.toString() }, after: { hours: row.hours.toString(), amount: row.amount.toString() }, ...requestMeta(req) });
    return toWire(updated);
  });

  app.delete<{ Params: { id: string; labourId: string } }>("/:id/labour/:labourId", { preHandler: [app.requirePermission("work_orders.update")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const wo = await loadWorkOrder(app, tenantId, req.params.id);
    const existing = await app.prisma.workOrderLabour.findFirst({ where: { id: req.params.labourId, tenantId, workOrderId: wo.id } });
    if (!existing) notFound("Labour entry");
    await app.prisma.workOrderLabour.delete({ where: { id: existing!.id } });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "work_orders", action: "WO_LABOUR_DELETED", entityType: "WorkOrderLabour", entityId: existing!.id, before: { hours: existing!.hours.toString(), amount: existing!.amount.toString() }, ...requestMeta(req) });
    return { ok: true };
  });

  // ---------------- Cost summary ----------------
  app.get<{ Params: { id: string } }>("/:id/cost", { preHandler: [app.requirePermission("work_orders.view")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const wo = await loadWorkOrder(app, tenantId, req.params.id);
    const [partsIssues, revenueInfo, labourSum] = await Promise.all([
      app.prisma.stockIssue.findMany({ where: { tenantId, workOrderId: wo.id, status: "POSTED" }, orderBy: { issueDate: "desc" }, select: { id: true, issueNumber: true, issueDate: true, costTotal: true } }),
      revenueOf(app.prisma, tenantId, wo.id),
      app.prisma.workOrderLabour.aggregate({ where: { tenantId, workOrderId: wo.id }, _sum: { amount: true } }),
    ]);
    const partsCost = roundMoney(partsIssues.reduce((s, i) => s.plus(new D(i.costTotal)), new D(0)));
    const labourCost = new D((labourSum._sum.amount as string | null) ?? 0);
    const totalCost = roundMoney(partsCost.plus(labourCost));
    const revenue = revenueInfo.revenue ? roundMoney(revenueInfo.revenue) : null;
    const margin = revenue === null ? null : roundMoney(revenue.minus(totalCost));
    return toWire({
      workOrder: { id: wo.id, workOrderNumber: wo.workOrderNumber, status: wo.status, currency: "EGP" },
      partsCost: partsCost.toString(),
      labourCost: labourCost.toString(),
      totalCost: totalCost.toString(),
      revenue: revenue === null ? null : revenue.toString(),
      margin: margin === null ? null : margin.toString(),
      partsIssues: partsIssues.map((i) => ({ ...i, costTotal: i.costTotal.toString(), issueDate: i.issueDate.toISOString() })),
      invoices: revenueInfo.invoices,
    });
  });
}
