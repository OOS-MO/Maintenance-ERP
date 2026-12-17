// ============================================================
// /api/completion-checklists - Configurable completion checklist
// templates per service category (PART 03 §10).
// Read: work_orders.view · manage: work_orders.checklist.manage
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { parseBody } from "../../services/list-query.js";

const itemSchema = z.object({
  categoryId: z.string().min(1),
  label: z.string().trim().min(2).max(200),
  sortOrder: z.number().int().min(0).max(999).default(0),
});

export default async function checklistRoutes(app: FastifyInstance) {
  // ---------------- List (optionally per category) ----------------
  app.get("/", { preHandler: [app.requirePermission("work_orders.view")] }, async (req) => {
    const q = z.object({ categoryId: z.string().optional() }).parse(req.query);
    const items = await app.prisma.completionChecklistItem.findMany({
      where: { tenantId: req.user!.tenantId, ...(q.categoryId ? { categoryId: q.categoryId } : {}) },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      include: { category: { select: { id: true, code: true, nameEn: true } } },
    });
    return { items };
  });

  // ---------------- Create ----------------
  app.post("/", { preHandler: [app.requirePermission("work_orders.checklist.manage")] }, async (req, reply) => {
    const body = parseBody(itemSchema, req.body);
    const tenantId = req.user!.tenantId;
    const category = await app.prisma.serviceCategory.findFirst({ where: { id: body.categoryId, tenantId } });
    if (!category) throw new AppError(400, "INVALID_REFERENCE", "Service category does not exist in this tenant");

    const item = await app.prisma.completionChecklistItem.create({
      data: { tenantId, categoryId: body.categoryId, label: body.label, sortOrder: body.sortOrder, createdBy: req.user!.id },
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "work_orders",
      action: "CHECKLIST_ITEM_CREATED",
      entityType: "CompletionChecklistItem",
      entityId: item.id,
      after: { label: item.label, categoryCode: category.code, sortOrder: item.sortOrder },
      ...requestMeta(req),
    });

    reply.status(201);
    return item;
  });

  // ---------------- Update ----------------
  app.patch<{ Params: { id: string } }>("/:id", { preHandler: [app.requirePermission("work_orders.checklist.manage")] }, async (req) => {
    const body = parseBody(itemSchema.partial(), req.body);
    const tenantId = req.user!.tenantId;
    const before = await app.prisma.completionChecklistItem.findFirst({ where: { id: req.params.id, tenantId } });
    if (!before) throw new AppError(404, "NOT_FOUND", "Checklist item not found");
    if (body.categoryId) {
      const category = await app.prisma.serviceCategory.findFirst({ where: { id: body.categoryId, tenantId } });
      if (!category) throw new AppError(400, "INVALID_REFERENCE", "Service category does not exist in this tenant");
    }

    const item = await app.prisma.completionChecklistItem.update({
      where: { id: before.id },
      data: {
        updatedBy: req.user!.id,
        ...(body.categoryId !== undefined ? { categoryId: body.categoryId } : {}),
        ...(body.label !== undefined ? { label: body.label } : {}),
        ...(body.sortOrder !== undefined ? { sortOrder: body.sortOrder } : {}),
      },
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "work_orders",
      action: "CHECKLIST_ITEM_UPDATED",
      entityType: "CompletionChecklistItem",
      entityId: item.id,
      before: { label: before.label, sortOrder: before.sortOrder },
      after: { label: item.label, sortOrder: item.sortOrder },
      ...requestMeta(req),
    });

    return item;
  });

  // ---------------- Activate / deactivate ----------------
  app.post<{ Params: { id: string } }>("/:id/toggle", { preHandler: [app.requirePermission("work_orders.checklist.manage")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const before = await app.prisma.completionChecklistItem.findFirst({ where: { id: req.params.id, tenantId } });
    if (!before) throw new AppError(404, "NOT_FOUND", "Checklist item not found");
    const item = await app.prisma.completionChecklistItem.update({
      where: { id: before.id },
      data: { isActive: !before.isActive, updatedBy: req.user!.id },
    });
    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "work_orders",
      action: item.isActive ? "CHECKLIST_ITEM_ACTIVATED" : "CHECKLIST_ITEM_DEACTIVATED",
      entityType: "CompletionChecklistItem",
      entityId: item.id,
      before: { isActive: before.isActive },
      after: { isActive: item.isActive },
      ...requestMeta(req),
    });
    return item;
  });

  // ---------------- Delete (template only, not history) ----------------
  app.delete<{ Params: { id: string } }>("/:id", { preHandler: [app.requirePermission("work_orders.checklist.manage")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const before = await app.prisma.completionChecklistItem.findFirst({ where: { id: req.params.id, tenantId } });
    if (!before) throw new AppError(404, "NOT_FOUND", "Checklist item not found");
    await app.prisma.completionChecklistItem.delete({ where: { id: before.id } });
    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "work_orders",
      action: "CHECKLIST_ITEM_DELETED",
      entityType: "CompletionChecklistItem",
      entityId: before.id,
      before: { label: before.label, categoryId: before.categoryId },
      ...requestMeta(req),
    });
    return { ok: true };
  });
}
