// ============================================================
// /api/items, /api/item-categories, /api/uoms, /api/warehouses -
// Inventory MASTER DATA (PART 02 §10).
// PART 07 adds the transaction layer (registered below, same
// /api/inventory prefix): goods receipts, stock issues, balances,
// movements and valuation (receipts.ts / issues.ts / stock-reports.ts).
// Master-data "/:id" routes are registered AFTER the specific
// transaction routes so "/balances", "/receipts", ... never match them.
// ============================================================
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { listQuerySchema, buildOrderBy, pageWindow, parseBody } from "../../services/list-query.js";
import type { Page } from "../../types.js";
import stockReceiptRoutes from "./receipts.js";
import stockIssueRoutes from "./issues.js";
import stockReportRoutes from "./stock-reports.js";
import stockTransferRoutes from "./transfers.js";
import stockCountRoutes from "./counts.js";

const codeField = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[A-Za-z0-9_-]+$/, "Use letters, digits, underscores or dashes")
  .transform((s) => s.toUpperCase());

/** Optional text: accepts null (JSON clients) and normalizes to "" */
const optText = (max: number) => z.string().trim().max(max).nullish().transform((v) => v ?? "");

const ITEM_TYPES = ["SPARE_PART", "CONSUMABLE", "EQUIPMENT", "TOOL", "OTHER"] as const;

const decimal3 = z.coerce.number().min(0, "Must be zero or positive").max(1_000_000_000);

const categorySchema = z.object({
  code: codeField,
  nameEn: z.string().trim().min(2).max(120),
  nameAr: optText(120),
  description: optText(400),
});

const uomSchema = z.object({
  code: codeField,
  nameEn: z.string().trim().min(2).max(80),
  nameAr: optText(80),
});

const warehouseSchema = z.object({
  code: codeField,
  nameEn: z.string().trim().min(2).max(120),
  nameAr: optText(120),
  address: optText(400),
  isMain: z.boolean().optional().default(false),
  isActive: z.boolean().optional().default(true),
  notes: optText(1000),
});
const warehouseUpdateSchema = warehouseSchema.partial();

const itemSchema = z.object({
  code: codeField,
  nameEn: z.string().trim().min(2).max(160),
  nameAr: optText(160),
  categoryId: z.string().min(1, "Select a category"),
  uomId: z.string().min(1, "Select a unit of measurement"),
  itemType: z.enum(ITEM_TYPES),
  description: optText(1000),
  minStockLevel: decimal3.optional().default(0),
  reorderLevel: decimal3.optional().default(0),
  preferredSupplierId: z.string().max(40).nullish().transform((v) => v ?? ""),
  status: z.enum(["ACTIVE", "INACTIVE"]).optional().default("ACTIVE"),
});
const itemUpdateSchema = itemSchema.partial();

const ITEM_INCLUDE = {
  category: { select: { id: true, code: true, nameEn: true, nameAr: true } },
  uom: { select: { id: true, code: true, nameEn: true, nameAr: true } },
  preferredSupplier: { select: { id: true, code: true, name: true } },
} satisfies Prisma.InventoryItemInclude;

function serializeItem(i: Prisma.InventoryItemGetPayload<{ include: typeof ITEM_INCLUDE }>) {
  return {
    ...i,
    minStockLevel: i.minStockLevel.toNumber(),
    reorderLevel: i.reorderLevel.toNumber(),
  };
}

export default async function inventoryRoutes(app: FastifyInstance) {
  const READ = "inventory.master.read";
  const MANAGE = "inventory.master.manage";
  const tenantOf = (req: FastifyRequest) => req.user!.tenantId;

  // ---------------- PART 07 transaction routes (specific paths first) ----------------
  await app.register(stockReceiptRoutes, { prefix: "" });
  await app.register(stockIssueRoutes, { prefix: "" });
  await app.register(stockReportRoutes, { prefix: "" });
  // PART 09 - transfers and counts
  await app.register(stockTransferRoutes, { prefix: "" });
  await app.register(stockCountRoutes, { prefix: "" });

  // ---------------- Item categories ----------------
  app.get("/categories", { preHandler: [app.requireAnyPermission([READ, "inventory.transactions.view"])] }, async (req) => {
    const items = await app.prisma.itemCategory.findMany({
      where: { tenantId: tenantOf(req) },
      include: { _count: { select: { items: true } } },
      orderBy: { nameEn: "asc" },
    });
    return { items: items.map((c) => ({ ...c, itemCount: c._count.items, _count: undefined })) };
  });

  app.post("/categories", { preHandler: [app.requirePermission(MANAGE)] }, async (req, reply) => {
    const body = parseBody(categorySchema, req.body);
    const tenantId = tenantOf(req);
    const exists = await app.prisma.itemCategory.findFirst({ where: { tenantId, code: body.code } });
    if (exists) throw new AppError(409, "DUPLICATE", `Item category code ${body.code} already exists`);
    const category = await app.prisma.itemCategory.create({
      data: { tenantId, ...body, nameAr: body.nameAr || null, description: body.description || null, createdBy: req.user!.id, updatedBy: req.user!.id },
    });
    await writeAudit(app, {
      tenantId, userId: req.user!.id, module: "inventory", action: "ITEM_CATEGORY_CREATED",
      entityType: "ItemCategory", entityId: category.id, after: { code: category.code, nameEn: category.nameEn }, ...requestMeta(req),
    });
    reply.status(201);
    return { ...category, itemCount: 0 };
  });

  app.patch<{ Params: { id: string } }>("/categories/:id", { preHandler: [app.requirePermission(MANAGE)] }, async (req) => {
    const body = parseBody(categorySchema.partial(), req.body);
    const tenantId = tenantOf(req);
    const before = await app.prisma.itemCategory.findFirst({ where: { id: req.params.id, tenantId } });
    if (!before) throw new AppError(404, "NOT_FOUND", "Item category not found");
    const category = await app.prisma.itemCategory.update({
      where: { id: before.id },
      data: {
        updatedBy: req.user!.id,
        ...(body.code !== undefined ? { code: body.code } : {}),
        ...(body.nameEn !== undefined ? { nameEn: body.nameEn } : {}),
        ...(body.nameAr !== undefined ? { nameAr: body.nameAr || null } : {}),
        ...(body.description !== undefined ? { description: body.description || null } : {}),
      },
    });
    await writeAudit(app, {
      tenantId, userId: req.user!.id, module: "inventory", action: "ITEM_CATEGORY_UPDATED",
      entityType: "ItemCategory", entityId: category.id, before: { code: before.code, nameEn: before.nameEn }, after: { code: category.code, nameEn: category.nameEn }, ...requestMeta(req),
    });
    return category;
  });

  app.delete<{ Params: { id: string } }>("/categories/:id", { preHandler: [app.requirePermission(MANAGE)] }, async (req) => {
    const tenantId = tenantOf(req);
    const category = await app.prisma.itemCategory.findFirst({ where: { id: req.params.id, tenantId } });
    if (!category) throw new AppError(404, "NOT_FOUND", "Item category not found");
    const inUse = await app.prisma.inventoryItem.count({ where: { categoryId: category.id } });
    if (inUse > 0) throw new AppError(409, "CATEGORY_IN_USE", "Categories with items cannot be deleted");
    await app.prisma.itemCategory.delete({ where: { id: category.id } });
    await writeAudit(app, {
      tenantId, userId: req.user!.id, module: "inventory", action: "ITEM_CATEGORY_DELETED",
      entityType: "ItemCategory", entityId: category.id, before: { code: category.code }, ...requestMeta(req),
    });
    return { ok: true };
  });

  // ---------------- Units of measurement ----------------
  app.get("/uoms", { preHandler: [app.requireAnyPermission([READ, "inventory.transactions.view"])] }, async (req) => {
    const items = await app.prisma.unitOfMeasure.findMany({
      where: { tenantId: tenantOf(req) },
      include: { _count: { select: { items: true } } },
      orderBy: { code: "asc" },
    });
    return { items: items.map((u) => ({ ...u, itemCount: u._count.items, _count: undefined })) };
  });

  app.post("/uoms", { preHandler: [app.requirePermission(MANAGE)] }, async (req, reply) => {
    const body = parseBody(uomSchema, req.body);
    const tenantId = tenantOf(req);
    const exists = await app.prisma.unitOfMeasure.findFirst({ where: { tenantId, code: body.code } });
    if (exists) throw new AppError(409, "DUPLICATE", `Unit code ${body.code} already exists`);
    const uom = await app.prisma.unitOfMeasure.create({
      data: { tenantId, code: body.code, nameEn: body.nameEn, nameAr: body.nameAr || null, createdBy: req.user!.id, updatedBy: req.user!.id },
    });
    await writeAudit(app, {
      tenantId, userId: req.user!.id, module: "inventory", action: "UOM_CREATED",
      entityType: "UnitOfMeasure", entityId: uom.id, after: { code: uom.code, nameEn: uom.nameEn }, ...requestMeta(req),
    });
    reply.status(201);
    return { ...uom, itemCount: 0 };
  });

  app.patch<{ Params: { id: string } }>("/uoms/:id", { preHandler: [app.requirePermission(MANAGE)] }, async (req) => {
    const body = parseBody(uomSchema.partial(), req.body);
    const tenantId = tenantOf(req);
    const before = await app.prisma.unitOfMeasure.findFirst({ where: { id: req.params.id, tenantId } });
    if (!before) throw new AppError(404, "NOT_FOUND", "Unit of measurement not found");
    const uom = await app.prisma.unitOfMeasure.update({
      where: { id: before.id },
      data: {
        updatedBy: req.user!.id,
        ...(body.code !== undefined ? { code: body.code } : {}),
        ...(body.nameEn !== undefined ? { nameEn: body.nameEn } : {}),
        ...(body.nameAr !== undefined ? { nameAr: body.nameAr || null } : {}),
      },
    });
    await writeAudit(app, {
      tenantId, userId: req.user!.id, module: "inventory", action: "UOM_UPDATED",
      entityType: "UnitOfMeasure", entityId: uom.id, before: { code: before.code }, after: { code: uom.code }, ...requestMeta(req),
    });
    return uom;
  });

  app.delete<{ Params: { id: string } }>("/uoms/:id", { preHandler: [app.requirePermission(MANAGE)] }, async (req) => {
    const tenantId = tenantOf(req);
    const uom = await app.prisma.unitOfMeasure.findFirst({ where: { id: req.params.id, tenantId } });
    if (!uom) throw new AppError(404, "NOT_FOUND", "Unit of measurement not found");
    const inUse = await app.prisma.inventoryItem.count({ where: { uomId: uom.id } });
    if (inUse > 0) throw new AppError(409, "UOM_IN_USE", "Units used by items cannot be deleted");
    await app.prisma.unitOfMeasure.delete({ where: { id: uom.id } });
    await writeAudit(app, {
      tenantId, userId: req.user!.id, module: "inventory", action: "UOM_DELETED",
      entityType: "UnitOfMeasure", entityId: uom.id, before: { code: uom.code }, ...requestMeta(req),
    });
    return { ok: true };
  });

  // ---------------- Warehouses ----------------
  app.get("/warehouses", { preHandler: [app.requireAnyPermission([READ, "inventory.transactions.view"])] }, async (req) => {
    const items = await app.prisma.warehouse.findMany({
      where: { tenantId: tenantOf(req) },
      orderBy: [{ isMain: "desc" }, { nameEn: "asc" }],
    });
    return { items };
  });

  app.post("/warehouses", { preHandler: [app.requirePermission(MANAGE)] }, async (req, reply) => {
    const body = parseBody(warehouseSchema, req.body);
    const tenantId = tenantOf(req);
    const exists = await app.prisma.warehouse.findFirst({ where: { tenantId, code: body.code } });
    if (exists) throw new AppError(409, "DUPLICATE", `Warehouse code ${body.code} already exists`);
    if (body.isMain) {
      // only one main warehouse per tenant
      await app.prisma.warehouse.updateMany({ where: { tenantId, isMain: true }, data: { isMain: false } });
    }
    const warehouse = await app.prisma.warehouse.create({
      data: {
        tenantId, code: body.code, nameEn: body.nameEn, nameAr: body.nameAr || null,
        address: body.address || null, isMain: body.isMain, isActive: body.isActive, notes: body.notes || null,
        createdBy: req.user!.id, updatedBy: req.user!.id,
      },
    });
    await writeAudit(app, {
      tenantId, userId: req.user!.id, module: "inventory", action: "WAREHOUSE_CREATED",
      entityType: "Warehouse", entityId: warehouse.id, after: { code: warehouse.code, nameEn: warehouse.nameEn, isMain: warehouse.isMain }, ...requestMeta(req),
    });
    reply.status(201);
    return warehouse;
  });

  app.patch<{ Params: { id: string } }>("/warehouses/:id", { preHandler: [app.requirePermission(MANAGE)] }, async (req) => {
    const body = parseBody(warehouseUpdateSchema, req.body);
    const tenantId = tenantOf(req);
    const before = await app.prisma.warehouse.findFirst({ where: { id: req.params.id, tenantId } });
    if (!before) throw new AppError(404, "NOT_FOUND", "Warehouse not found");
    if (before.isMain && (body.isMain === false || body.isActive === false)) {
      throw new AppError(409, "MAIN_WAREHOUSE", "The main warehouse cannot be demoted or deactivated");
    }
    if (body.isMain === true) {
      await app.prisma.warehouse.updateMany({ where: { tenantId, isMain: true }, data: { isMain: false } });
    }
    const warehouse = await app.prisma.warehouse.update({
      where: { id: before.id },
      data: {
        updatedBy: req.user!.id,
        ...(body.code !== undefined ? { code: body.code } : {}),
        ...(body.nameEn !== undefined ? { nameEn: body.nameEn } : {}),
        ...(body.nameAr !== undefined ? { nameAr: body.nameAr || null } : {}),
        ...(body.address !== undefined ? { address: body.address || null } : {}),
        ...(body.isMain !== undefined ? { isMain: body.isMain } : {}),
        ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
        ...(body.notes !== undefined ? { notes: body.notes || null } : {}),
      },
    });
    await writeAudit(app, {
      tenantId, userId: req.user!.id, module: "inventory", action: "WAREHOUSE_UPDATED",
      entityType: "Warehouse", entityId: warehouse.id,
      before: { code: before.code, isMain: before.isMain, isActive: before.isActive },
      after: { code: warehouse.code, isMain: warehouse.isMain, isActive: warehouse.isActive }, ...requestMeta(req),
    });
    return warehouse;
  });
  // Warehouses are never deleted: deactivate instead (stock may
  // reference them in the future Inventory PART).

  // ---------------- Inventory items ----------------
  app.get("/", { preHandler: [app.requireAnyPermission([READ, "inventory.transactions.view"])] }, async (req): Promise<Page<unknown>> => {
    const q = listQuerySchema
      .extend({
        q: z.string().trim().max(120).optional(),
        categoryId: z.string().max(40).optional(),
        itemType: z.enum(ITEM_TYPES).optional(),
        status: z.enum(["ACTIVE", "INACTIVE"]).optional(),
        preferredSupplierId: z.string().max(40).optional(),
      })
      .parse(req.query);
    const where: Prisma.InventoryItemWhereInput = {
      tenantId: tenantOf(req),
      ...(q.categoryId ? { categoryId: q.categoryId } : {}),
      ...(q.itemType ? { itemType: q.itemType } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.preferredSupplierId ? { preferredSupplierId: q.preferredSupplierId } : {}),
      ...(q.q
        ? {
            OR: [
              { code: { contains: q.q, mode: "insensitive" } },
              { nameEn: { contains: q.q, mode: "insensitive" } },
              { nameAr: { contains: q.q } },
              { description: { contains: q.q, mode: "insensitive" } },
            ],
          }
        : {}),
    };
    const [total, items] = await Promise.all([
      app.prisma.inventoryItem.count({ where }),
      app.prisma.inventoryItem.findMany({
        where,
        include: ITEM_INCLUDE,
        orderBy: buildOrderBy(q, { code: "code", nameEn: "nameEn", createdAt: "createdAt" }),
        ...pageWindow(q),
      }),
    ]);
    return { items: items.map(serializeItem), total, page: q.page, limit: q.limit };
  });

  app.get<{ Params: { id: string } }>("/:id", { preHandler: [app.requirePermission(READ)] }, async (req) => {
    const item = await app.prisma.inventoryItem.findFirst({
      where: { id: req.params.id, tenantId: tenantOf(req) },
      include: ITEM_INCLUDE,
    });
    if (!item) throw new AppError(404, "NOT_FOUND", "Item not found");
    return serializeItem(item);
  });

  app.post("/", { preHandler: [app.requirePermission(MANAGE)] }, async (req, reply) => {
    const body = parseBody(itemSchema, req.body);
    const tenantId = tenantOf(req);
    const category = await app.prisma.itemCategory.findFirst({ where: { id: body.categoryId, tenantId } });
    if (!category) throw new AppError(400, "INVALID_CATEGORY", "The referenced item category does not exist in this tenant");
    const uom = await app.prisma.unitOfMeasure.findFirst({ where: { id: body.uomId, tenantId } });
    if (!uom) throw new AppError(400, "INVALID_UOM", "The referenced unit of measurement does not exist in this tenant");
    let supplier = null;
    if (body.preferredSupplierId) {
      supplier = await app.prisma.supplier.findFirst({ where: { id: body.preferredSupplierId, tenantId } });
      if (!supplier) throw new AppError(400, "INVALID_SUPPLIER", "The referenced preferred supplier does not exist in this tenant");
    }
    const exists = await app.prisma.inventoryItem.findFirst({ where: { tenantId, code: body.code } });
    if (exists) throw new AppError(409, "DUPLICATE", `Item code ${body.code} already exists`);

    const item = await app.prisma.inventoryItem.create({
      data: {
        tenantId,
        code: body.code,
        nameEn: body.nameEn,
        nameAr: body.nameAr || null,
        categoryId: category.id,
        uomId: uom.id,
        itemType: body.itemType,
        description: body.description || null,
        minStockLevel: body.minStockLevel,
        reorderLevel: body.reorderLevel,
        preferredSupplierId: supplier?.id ?? null,
        status: body.status,
        createdBy: req.user!.id,
        updatedBy: req.user!.id,
      },
      include: ITEM_INCLUDE,
    });
    await writeAudit(app, {
      tenantId, userId: req.user!.id, module: "inventory", action: "ITEM_CREATED",
      entityType: "InventoryItem", entityId: item.id,
      after: { code: item.code, nameEn: item.nameEn, itemType: item.itemType, categoryId: category.id, uomId: uom.id, preferredSupplierId: supplier?.id ?? null }, ...requestMeta(req),
    });
    reply.status(201);
    return serializeItem(item);
  });

  app.patch<{ Params: { id: string } }>("/:id", { preHandler: [app.requirePermission(MANAGE)] }, async (req) => {
    const body = parseBody(itemUpdateSchema, req.body);
    const tenantId = tenantOf(req);
    const before = await app.prisma.inventoryItem.findFirst({ where: { id: req.params.id, tenantId } });
    if (!before) throw new AppError(404, "NOT_FOUND", "Item not found");
    if (body.categoryId) {
      const c = await app.prisma.itemCategory.findFirst({ where: { id: body.categoryId, tenantId } });
      if (!c) throw new AppError(400, "INVALID_CATEGORY", "The referenced item category does not exist in this tenant");
    }
    if (body.uomId) {
      const u = await app.prisma.unitOfMeasure.findFirst({ where: { id: body.uomId, tenantId } });
      if (!u) throw new AppError(400, "INVALID_UOM", "The referenced unit of measurement does not exist in this tenant");
    }
    if (body.preferredSupplierId !== undefined && body.preferredSupplierId) {
      const s = await app.prisma.supplier.findFirst({ where: { id: body.preferredSupplierId, tenantId } });
      if (!s) throw new AppError(400, "INVALID_SUPPLIER", "The referenced preferred supplier does not exist in this tenant");
    }

    const item = await app.prisma.inventoryItem.update({
      where: { id: before.id },
      data: {
        updatedBy: req.user!.id,
        ...(body.code !== undefined ? { code: body.code } : {}),
        ...(body.nameEn !== undefined ? { nameEn: body.nameEn } : {}),
        ...(body.nameAr !== undefined ? { nameAr: body.nameAr || null } : {}),
        ...(body.categoryId !== undefined ? { categoryId: body.categoryId } : {}),
        ...(body.uomId !== undefined ? { uomId: body.uomId } : {}),
        ...(body.itemType !== undefined ? { itemType: body.itemType } : {}),
        ...(body.description !== undefined ? { description: body.description || null } : {}),
        ...(body.minStockLevel !== undefined ? { minStockLevel: body.minStockLevel } : {}),
        ...(body.reorderLevel !== undefined ? { reorderLevel: body.reorderLevel } : {}),
        ...(body.preferredSupplierId !== undefined ? { preferredSupplierId: body.preferredSupplierId || null } : {}),
        ...(body.status !== undefined ? { status: body.status } : {}),
      },
      include: ITEM_INCLUDE,
    });
    await writeAudit(app, {
      tenantId, userId: req.user!.id, module: "inventory", action: "ITEM_UPDATED",
      entityType: "InventoryItem", entityId: item.id,
      before: { nameEn: before.nameEn, itemType: before.itemType, minStockLevel: before.minStockLevel.toNumber(), reorderLevel: before.reorderLevel.toNumber() },
      after: { nameEn: item.nameEn, itemType: item.itemType, minStockLevel: item.minStockLevel.toNumber(), reorderLevel: item.reorderLevel.toNumber() }, ...requestMeta(req),
    });
    return serializeItem(item);
  });
  // Items are never deleted: set status INACTIVE (stock documents in
  // the future Inventory PART reference them).
}
