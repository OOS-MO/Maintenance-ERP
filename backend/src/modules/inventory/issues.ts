// ============================================================
// PART 07 - Stock issues  /api/inventory/issues
//
//  GET    list, GET :id
//  POST   create DRAFT   (WORK_ORDER | TECHNICIAN | INTERNAL_USE | WRITE_OFF)
//  PATCH  :id             edit DRAFT
//  POST   :id/submit      DRAFT -> PENDING_APPROVAL | APPROVED
//  POST   :id/approve     four-eyes approval
//  POST   :id/post        stock out at moving weighted-average cost:
//                         WORK_ORDER / TECHNICIAN -> INVENTORY_COGS
//                           Dr COGS - Parts 5100 / Cr Inventory 1400
//                         INTERNAL_USE / WRITE_OFF -> INVENTORY_ISSUE
//                           Dr operating expense (default 5390) / Cr 1400
//  POST   :id/reverse     goods return: stock back in at the issued cost
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { listQuerySchema, buildOrderBy, pageWindow, parseBody } from "../../services/list-query.js";
import { getInventorySettings } from "../../services/settings.js";
import { allocateDocumentNumber } from "../../services/numbering.js";
import { D, roundMoney, type Decimal } from "../commercial/money.js";
import { ZDATE, lockTenantKey, notFound, postFinance, rateFor, requireReason, requireState, reverseFinance, toWire } from "../finance/common.js";
import { getBalance, issueCost, lockStock, moveStock, roundQty } from "./stock.js";
import { ZQTY, approvalFor, positiveQty } from "./receipts.js";

const ISSUE_TYPES = ["WORK_ORDER", "TECHNICIAN", "INTERNAL_USE", "WRITE_OFF"] as const;
const COGS_TYPES: string[] = ["WORK_ORDER", "TECHNICIAN"];

const lineSchema = z.object({ itemId: z.string().min(1), quantity: ZQTY });
const createSchema = z.object({
  warehouseId: z.string().min(1),
  issueType: z.enum(ISSUE_TYPES),
  workOrderId: z.string().min(1).optional(),
  technicianId: z.string().min(1).optional(),
  expenseAccountCode: z.string().trim().max(20).optional(),
  reason: z.string().trim().max(500).optional(),
  issueDate: ZDATE,
  notes: z.string().trim().max(2000).optional(),
  lines: z.array(lineSchema).min(1).max(200),
});
const patchSchema = createSchema.partial().omit({ warehouseId: true, issueType: true });
const reverseSchema = z.object({ reason: z.string().trim().min(3).max(500) });

type IssueLineInput = z.infer<typeof lineSchema>;

async function validateIssue(app: FastifyInstance, tenantId: string, data: { warehouseId: string; issueType: (typeof ISSUE_TYPES)[number]; workOrderId?: string | null; technicianId?: string | null; expenseAccountCode?: string | null; reason?: string | null; lines: IssueLineInput[] }) {
  const warehouse = await app.prisma.warehouse.findFirst({ where: { id: data.warehouseId, tenantId } });
  if (!warehouse) throw new AppError(400, "INVALID_REFERENCE", "Warehouse does not exist in this tenant");
  if (!warehouse!.isActive) throw new AppError(409, "WAREHOUSE_INACTIVE", `Warehouse ${warehouse!.code} is not active`);
  if (data.issueType === "WORK_ORDER") {
    if (!data.workOrderId) throw new AppError(400, "WORK_ORDER_REQUIRED", "Work-order issues must reference the work order the parts are used on");
    const wo = await app.prisma.workOrder.findFirst({ where: { id: data.workOrderId, tenantId } });
    if (!wo) throw new AppError(400, "INVALID_REFERENCE", "Work order does not exist in this tenant");
    if (wo!.status === "CANCELLED") throw new AppError(409, "INVALID_REFERENCE", `Work order ${wo!.workOrderNumber} is cancelled`);
  }
  if (data.issueType === "TECHNICIAN") {
    if (!data.technicianId) throw new AppError(400, "TECHNICIAN_REQUIRED", "Technician issues must reference the technician receiving the parts");
    const t = await app.prisma.technician.findFirst({ where: { id: data.technicianId, tenantId } });
    if (!t) throw new AppError(400, "INVALID_REFERENCE", "Technician does not exist in this tenant");
    if (t!.status !== "ACTIVE") throw new AppError(409, "INVALID_REFERENCE", `Technician ${t!.code} is not ACTIVE`);
  }
  if (data.issueType === "WRITE_OFF") requireReason(data.reason, "REASON_REQUIRED");
  if (data.expenseAccountCode) {
    const a = await app.prisma.account.findFirst({ where: { tenantId, code: data.expenseAccountCode, status: "ACTIVE", isPostable: true } });
    if (!a || a.type !== "EXPENSE") throw new AppError(400, "INVALID_ACCOUNT", `Expense account ${data.expenseAccountCode} does not exist, is not postable or is not an EXPENSE account`);
  }
  const rows: { itemId: string; quantity: Decimal; sortOrder: number }[] = [];
  let sortOrder = 1;
  for (const l of data.lines) {
    const qty = roundQty(new D(l.quantity));
    positiveQty(qty);
    const item = await app.prisma.inventoryItem.findFirst({ where: { id: l.itemId, tenantId } });
    if (!item) throw new AppError(400, "INVALID_REFERENCE", "Item does not exist in this tenant");
    if (item!.status !== "ACTIVE") throw new AppError(409, "ITEM_INACTIVE", `Item ${item!.code} is not active`);
    rows.push({ itemId: item!.id, quantity: qty, sortOrder: sortOrder++ });
  }
  return rows;
}

/** PART 07 weighted-average costing of one outbound line. Kept for the
 * WEIGHTED_AVERAGE path (and as the fallback); FIFO tenants cost through
 * `issueCost` (stock.ts), which dispatches on the valuation method. */
export function lineCost(quantity: Decimal, onHand: { quantity: Decimal; value: Decimal; avgCost: Decimal }): { unitCost: Decimal; cost: Decimal } {
  if (quantity.equals(onHand.quantity)) return { unitCost: onHand.avgCost, cost: roundMoney(onHand.value) };
  return { unitCost: onHand.avgCost, cost: roundMoney(quantity.times(onHand.avgCost)) };
}

export default async function stockIssueRoutes(app: FastifyInstance) {
  const view = { preHandler: [app.requirePermission("inventory.transactions.view")] };

  const load = async (tenantId: string, id: string) => {
    const r = await app.prisma.stockIssue.findFirst({ where: { id, tenantId }, include: { lines: { orderBy: { sortOrder: "asc" } } } });
    if (!r) notFound("Stock issue");
    return r!;
  };

  app.get("/issues", view, async (req) => {
    const q = listQuerySchema.extend({ status: z.string().optional(), issueType: z.string().optional(), warehouseId: z.string().optional(), workOrderId: z.string().optional(), technicianId: z.string().optional(), from: ZDATE.optional(), to: ZDATE.optional() }).parse(req.query);
    const where = {
      tenantId: req.user!.tenantId,
      ...(q.status ? { status: { in: q.status.split(",") as unknown as never[] } } : {}),
      ...(q.issueType ? { issueType: { in: q.issueType.split(",") as unknown as never[] } } : {}),
      ...(q.warehouseId ? { warehouseId: q.warehouseId } : {}),
      ...(q.workOrderId ? { workOrderId: q.workOrderId } : {}),
      ...(q.technicianId ? { technicianId: q.technicianId } : {}),
      ...(q.from || q.to ? { issueDate: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) } } : {}),
    };
    const [total, items] = await Promise.all([
      app.prisma.stockIssue.count({ where }),
      app.prisma.stockIssue.findMany({ where, orderBy: buildOrderBy(q, { issueDate: "issueDate", issueNumber: "issueNumber", createdAt: "createdAt" }), ...pageWindow(q), include: { lines: true } }),
    ]);
    return { total, page: q.page, limit: q.limit, items: toWire(items) };
  });

  app.get<{ Params: { id: string } }>("/issues/:id", view, async (req) => {
    const r = await load(req.user!.tenantId, req.params.id);
    const [warehouse, items, technician, workOrder] = await Promise.all([
      app.prisma.warehouse.findFirst({ where: { id: r.warehouseId, tenantId: req.user!.tenantId } }),
      app.prisma.inventoryItem.findMany({ where: { tenantId: req.user!.tenantId, id: { in: r.lines.map((l) => l.itemId) } }, include: { uom: { select: { code: true, nameEn: true } } } }),
      r.technicianId ? app.prisma.technician.findFirst({ where: { id: r.technicianId, tenantId: req.user!.tenantId } }) : null,
      r.workOrderId ? app.prisma.workOrder.findFirst({ where: { id: r.workOrderId, tenantId: req.user!.tenantId } }) : null,
    ]);
    return toWire({ ...r, warehouse, technician, workOrder, lines: r.lines.map((l) => ({ ...l, item: items.find((i) => i.id === l.itemId) ?? null })) });
  });

  app.post("/issues", { preHandler: [app.requirePermission("inventory.issues.create")] }, async (req, reply) => {
    const body = parseBody(createSchema, req.body);
    const tenantId = req.user!.tenantId;
    const rows = await validateIssue(app, tenantId, body);
    // estimated cost for the approval decision (current weighted average)
    let estimate = new D(0);
    for (const r of rows) {
      const c = await issueCost(app.prisma, tenantId, r.itemId, body.warehouseId, r.quantity);
      estimate = estimate.plus(c.cost);
    }
    estimate = roundMoney(estimate);
    const settings = await getInventorySettings(app, tenantId);
    const approval = approvalFor(settings.issues, estimate);
    const created = await app.prisma.$transaction(async (tx) => {
      const issueNumber = await allocateDocumentNumber(app, tenantId, "STOCK_ISSUE", body.issueDate, tx);
      return tx.stockIssue.create({
        data: {
          tenantId,
          issueNumber,
          status: "DRAFT",
          warehouseId: body.warehouseId,
          issueType: body.issueType,
          workOrderId: body.issueType === "WORK_ORDER" ? body.workOrderId! : null,
          technicianId: body.technicianId ?? null,
          expenseAccountCode: body.expenseAccountCode ?? null,
          reason: body.reason ?? null,
          issueDate: body.issueDate,
          costTotal: estimate,
          approvalRequired: approval.required,
          approvalThreshold: approval.threshold,
          notes: body.notes ?? null,
          createdBy: req.user!.id,
          updatedBy: req.user!.id,
          lines: { create: rows.map((r) => ({ tenantId, ...r })) },
        },
        include: { lines: true },
      });
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "inventory", action: "STOCK_ISSUE_CREATED", entityType: "StockIssue", entityId: created.id, after: { issueNumber: created.issueNumber, issueType: body.issueType, lines: rows.length, estimatedCost: estimate.toString(), approvalRequired: approval.required }, ...requestMeta(req) });
    reply.status(201);
    return toWire(created);
  });

  app.patch<{ Params: { id: string } }>("/issues/:id", { preHandler: [app.requirePermission("inventory.issues.create")] }, async (req) => {
    const body = parseBody(patchSchema, req.body);
    const tenantId = req.user!.tenantId;
    const r = await load(tenantId, req.params.id);
    requireState(r.status, ["DRAFT"], "Stock issue");
    const rows = await validateIssue(app, tenantId, {
      warehouseId: r.warehouseId,
      issueType: r.issueType as (typeof ISSUE_TYPES)[number],
      workOrderId: body.workOrderId !== undefined ? body.workOrderId : r.workOrderId,
      technicianId: body.technicianId !== undefined ? body.technicianId : r.technicianId,
      expenseAccountCode: body.expenseAccountCode !== undefined ? body.expenseAccountCode : r.expenseAccountCode,
      reason: body.reason !== undefined ? body.reason : r.reason,
      lines: body.lines ?? r.lines.map((l) => ({ itemId: l.itemId, quantity: l.quantity.toString() })),
    });
    let estimate = new D(0);
    for (const row of rows) {
      const c = await issueCost(app.prisma, tenantId, row.itemId, r.warehouseId, row.quantity);
      estimate = estimate.plus(c.cost);
    }
    estimate = roundMoney(estimate);
    const settings = await getInventorySettings(app, tenantId);
    const approval = approvalFor(settings.issues, estimate);
    const updated = await app.prisma.$transaction(async (tx) => {
      await lockTenantKey(tx, `issue:${tenantId}:${r.id}`);
      if (body.lines) await tx.stockIssueLine.deleteMany({ where: { tenantId, issueId: r.id } });
      return tx.stockIssue.update({
        where: { id: r.id },
        data: {
          workOrderId: body.workOrderId !== undefined ? body.workOrderId ?? null : r.workOrderId,
          technicianId: body.technicianId !== undefined ? body.technicianId ?? null : r.technicianId,
          expenseAccountCode: body.expenseAccountCode !== undefined ? body.expenseAccountCode ?? null : r.expenseAccountCode,
          reason: body.reason !== undefined ? body.reason ?? null : r.reason,
          issueDate: body.issueDate ?? r.issueDate,
          notes: body.notes !== undefined ? body.notes : r.notes,
          costTotal: estimate,
          approvalRequired: approval.required,
          approvalThreshold: approval.threshold,
          updatedBy: req.user!.id,
          ...(body.lines ? { lines: { create: rows.map((row) => ({ tenantId, ...row })) } } : {}),
        },
        include: { lines: true },
      });
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "inventory", action: "STOCK_ISSUE_UPDATED", entityType: "StockIssue", entityId: r.id, before: { estimatedCost: r.costTotal.toString() }, after: { estimatedCost: estimate.toString() }, ...requestMeta(req) });
    return toWire(updated);
  });

  app.post<{ Params: { id: string } }>("/issues/:id/submit", { preHandler: [app.requirePermission("inventory.issues.create")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const r = await load(tenantId, req.params.id);
    requireState(r.status, ["DRAFT"], "Stock issue");
    const updated = await app.prisma.stockIssue.update({ where: { id: r.id }, data: { status: r.approvalRequired ? "PENDING_APPROVAL" : "APPROVED", updatedBy: req.user!.id } });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "inventory", action: "STOCK_ISSUE_SUBMITTED", entityType: "StockIssue", entityId: r.id, after: { status: updated.status }, ...requestMeta(req) });
    return toWire(updated);
  });

  app.post<{ Params: { id: string } }>("/issues/:id/approve", { preHandler: [app.requirePermission("inventory.issues.approve")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const r = await load(tenantId, req.params.id);
    requireState(r.status, ["PENDING_APPROVAL"], "Stock issue");
    if (r.createdBy === req.user!.id) throw new AppError(409, "FOUR_EYES_VIOLATION", "The creator cannot approve the stock issue they created");
    const updated = await app.prisma.stockIssue.update({ where: { id: r.id }, data: { status: "APPROVED", approvedBy: req.user!.id, approvedAt: new Date(), updatedBy: req.user!.id } });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "inventory", action: "STOCK_ISSUE_APPROVED", entityType: "StockIssue", entityId: r.id, after: { issueNumber: r.issueNumber }, ...requestMeta(req) });
    return toWire(updated);
  });

  app.post<{ Params: { id: string } }>("/issues/:id/post", { preHandler: [app.requirePermission("inventory.issues.post")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const result = await app.prisma.$transaction(async (tx) => {
      const r0 = await tx.stockIssue.findFirst({ where: { id: req.params.id, tenantId } });
      if (!r0) notFound("Stock issue");
      if (!(r0!.status === "APPROVED" || (r0!.status === "DRAFT" && !r0!.approvalRequired))) {
        requireState(r0!.status, ["APPROVED"], "Stock issue");
      }
      await lockTenantKey(tx, `issue:${tenantId}:${r0!.id}`);
      const r = await tx.stockIssue.findUniqueOrThrow({ where: { id: r0!.id }, include: { lines: { orderBy: { sortOrder: "asc" } } } });
      if (r.status === "POSTED") throw new AppError(409, "ALREADY_POSTED", `Stock issue ${r.issueNumber} is already posted`);
      const warehouse = await tx.warehouse.findFirst({ where: { id: r.warehouseId, tenantId } });
      if (!warehouse || !warehouse.isActive) throw new AppError(409, "WAREHOUSE_INACTIVE", "The warehouse of this issue is not active");
      await lockStock(tx, tenantId, r.lines.map((l) => ({ itemId: l.itemId, warehouseId: r.warehouseId })));
      const items = await tx.inventoryItem.findMany({ where: { tenantId, id: { in: r.lines.map((l) => l.itemId) } }, select: { id: true, code: true } });
      let costTotal = new D(0);
      const costs: { lineId: string; unitCost: Decimal; cost: Decimal; quantity: Decimal; itemId: string; itemCode: string }[] = [];
      // validate + cost first (fail before any write)
      for (const l of r.lines) {
        const code = items.find((i) => i.id === l.itemId)?.code ?? l.itemId;
        const b = await getBalance(tx, tenantId, l.itemId, r.warehouseId);
        if (b.quantity.lessThan(new D(l.quantity))) {
          throw new AppError(409, "INSUFFICIENT_STOCK", `Not enough stock of ${code} in warehouse ${warehouse.code}: on hand ${b.quantity.toString()}, requested ${new D(l.quantity).toString()}`);
        }
        // method-aware cost (weighted average or FIFO layer consumption)
        const { unitCost, cost } = await issueCost(tx, tenantId, l.itemId, r.warehouseId, new D(l.quantity));
        costTotal = costTotal.plus(cost);
        costs.push({ lineId: l.id, unitCost, cost, quantity: new D(l.quantity), itemId: l.itemId, itemCode: code });
      }
      costTotal = roundMoney(costTotal);
      const issueDate = r.issueDate;
      for (const c of costs) {
        await moveStock(tx, {
          tenantId,
          itemId: c.itemId,
          warehouseId: r.warehouseId,
          quantity: c.quantity.neg(),
          value: c.cost.neg(),
          movementType: "ISSUE",
          documentType: "STOCK_ISSUE",
          documentId: r.id,
          documentNumber: r.issueNumber,
          lineId: c.lineId,
          movementDate: issueDate,
          userId: req.user!.id,
          itemCode: c.itemCode,
        });
        await tx.stockIssueLine.update({ where: { id: c.lineId }, data: { unitCost: c.unitCost, costAmount: c.cost } });
      }
      let posted: { entryId: string; entryNumber: string } | null = null;
      if (costTotal.greaterThan(0)) {
        const rate = await rateFor(tx, tenantId, r.currency, issueDate);
        const isCogs = COGS_TYPES.includes(r.issueType);
        posted = await postFinance(app, tx, {
          tenantId,
          userId: req.user!.id,
          sourceType: "STOCK_ISSUE",
          sourceId: r.id,
          sourceNumber: r.issueNumber,
          description: `Stock issue ${r.issueNumber} (${warehouse.code}, ${r.issueType})`,
          entryDate: issueDate,
          currency: r.currency,
          rate,
          eventType: isCogs ? "INVENTORY_COGS" : "INVENTORY_ISSUE",
          amounts: isCogs
            ? { COGS: costTotal, INVENTORY: costTotal }
            : { INVENTORY: costTotal, expenseByCode: { [r.expenseAccountCode ?? "5390"]: costTotal } },
          dims: { technicianId: r.technicianId },
          idempotencyKey: `STOCK_ISSUE:StockIssue:${r.id}:POST`,
        });
        if (posted) await tx.stockIssue.update({ where: { id: r.id }, data: { exchangeRate: rate } });
      }
      const updated = await tx.stockIssue.update({ where: { id: r.id }, data: { status: "POSTED", costTotal, postedBy: req.user!.id, postedAt: new Date(), journalEntryId: posted?.entryId ?? null, updatedBy: req.user!.id } });
      return { issue: updated, posted };
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "inventory", action: "STOCK_ISSUE_POSTED", entityType: "StockIssue", entityId: result.issue.id, after: { issueNumber: result.issue.issueNumber, issueType: result.issue.issueType, cost: result.issue.costTotal.toString(), journal: result.posted?.entryNumber ?? null }, ...requestMeta(req) });
    return toWire({ ...result.issue, journalEntryNumber: result.posted?.entryNumber ?? null });
  });

  app.post<{ Params: { id: string } }>("/issues/:id/reverse", { preHandler: [app.requirePermission("inventory.issues.reverse")] }, async (req) => {
    const body = parseBody(reverseSchema, req.body);
    const tenantId = req.user!.tenantId;
    const updated = await app.prisma.$transaction(async (tx) => {
      const r0 = await tx.stockIssue.findFirst({ where: { id: req.params.id, tenantId } });
      if (!r0) notFound("Stock issue");
      requireState(r0!.status, ["POSTED"], "Stock issue");
      await lockTenantKey(tx, `issue:${tenantId}:${r0!.id}`);
      const r = await tx.stockIssue.findUniqueOrThrow({ where: { id: r0!.id }, include: { lines: { orderBy: { sortOrder: "asc" } } } });
      await lockStock(tx, tenantId, r.lines.map((l) => ({ itemId: l.itemId, warehouseId: r.warehouseId })));
      for (const l of r.lines) {
        await moveStock(tx, {
          tenantId,
          itemId: l.itemId,
          warehouseId: r.warehouseId,
          quantity: new D(l.quantity),
          value: new D(l.costAmount),
          movementType: "ISSUE_REVERSAL",
          documentType: "STOCK_ISSUE",
          documentId: r.id,
          documentNumber: r.issueNumber,
          lineId: l.id,
          movementDate: new Date(),
          userId: req.user!.id,
        });
      }
      const reversed = r.journalEntryId
        ? await reverseFinance(app, tx, { tenantId, userId: req.user!.id, originalId: r.journalEntryId, reason: `Stock issue ${r.issueNumber} reversed: ${body.reason}`, description: `Reversal of stock issue ${r.issueNumber}`, sourceTypeOverride: "STOCK_ISSUE" })
        : null;
      return tx.stockIssue.update({ where: { id: r.id }, data: { status: "REVERSED", reversedBy: req.user!.id, reversedAt: new Date(), reversalReason: body.reason, reversalEntryId: reversed?.entryId ?? null, updatedBy: req.user!.id } });
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "inventory", action: "STOCK_ISSUE_REVERSED", entityType: "StockIssue", entityId: updated.id, after: { issueNumber: updated.issueNumber, reason: body.reason }, ...requestMeta(req) });
    return toWire(updated);
  });
}
