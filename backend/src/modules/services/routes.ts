// ============================================================
// /api/service-categories and /api/services - configurable service
// catalog (PART 02 §9). Administrators can add new categories.
// Service pricing and quotations are NOT part of PART 02.
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { listQuerySchema, buildOrderBy, pageWindow, parseBody } from "../../services/list-query.js";
import type { Page } from "../../types.js";

const codeField = z
  .string()
  .trim()
  .min(2)
  .max(40)
  .regex(/^[A-Z0-9_]+$/, "Use A-Z, digits and underscores")
  .transform((s) => s.toUpperCase());

/** Optional text: accepts null (JSON clients) and normalizes to "" */
const optText = (max: number) => z.string().trim().max(max).nullish().transform((v) => v ?? "");

const categorySchema = z.object({
  code: codeField,
  nameEn: z.string().trim().min(2).max(120),
  nameAr: optText(120),
  description: optText(400),
  sortOrder: z.coerce.number().int().min(0).max(999).nullish().transform((v) => v ?? 0),
  status: z.enum(["ACTIVE", "INACTIVE"]).optional().default("ACTIVE"),
});
const categoryUpdateSchema = categorySchema.partial();

const SERVICE_INCLUDE = {
  category: { select: { id: true, code: true, nameEn: true, nameAr: true } },
  skills: { select: { skill: { select: { id: true, code: true, nameEn: true, nameAr: true } } } },
} satisfies Prisma.ServiceInclude;

const serviceSchema = z.object({
  code: codeField,
  categoryId: z.string().min(1, "Select a category"),
  nameEn: z.string().trim().min(2).max(160),
  nameAr: optText(160),
  description: optText(1000),
  estimatedDurationMinutes: z.coerce.number().int().min(1).max(1440).nullish(),
  skillIds: z.array(z.string().min(1)).max(50).optional(),
  status: z.enum(["ACTIVE", "INACTIVE"]).optional().default("ACTIVE"),
});
const serviceUpdateSchema = serviceSchema.partial();

export default async function serviceRoutes(app: FastifyInstance) {
  // ---------------- Categories ----------------
  app.get("/categories", { preHandler: [app.requirePermission("services.read")] }, async (req) => {
    const items = await app.prisma.serviceCategory.findMany({
      where: { tenantId: req.user!.tenantId },
      include: { _count: { select: { services: true } } },
      orderBy: [{ sortOrder: "asc" }, { nameEn: "asc" }],
    });
    return { items: items.map((c) => ({ ...c, serviceCount: c._count.services, _count: undefined })) };
  });

  app.post("/categories", { preHandler: [app.requirePermission("services.manage")] }, async (req, reply) => {
    const body = parseBody(categorySchema, req.body);
    const tenantId = req.user!.tenantId;
    const exists = await app.prisma.serviceCategory.findFirst({ where: { tenantId, code: body.code } });
    if (exists) throw new AppError(409, "DUPLICATE", `Category code ${body.code} already exists`);
    const category = await app.prisma.serviceCategory.create({
      data: {
        tenantId,
        code: body.code,
        nameEn: body.nameEn,
        nameAr: body.nameAr || null,
        description: body.description || null,
        sortOrder: body.sortOrder,
        status: body.status,
        createdBy: req.user!.id,
        updatedBy: req.user!.id,
      },
    });
    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "services",
      action: "SERVICE_CATEGORY_CREATED",
      entityType: "ServiceCategory",
      entityId: category.id,
      after: { code: category.code, nameEn: category.nameEn },
      ...requestMeta(req),
    });
    reply.status(201);
    return { ...category, serviceCount: 0 };
  });

  app.patch<{ Params: { id: string } }>("/categories/:id", { preHandler: [app.requirePermission("services.manage")] }, async (req) => {
    const body = parseBody(categoryUpdateSchema, req.body);
    const tenantId = req.user!.tenantId;
    const before = await app.prisma.serviceCategory.findFirst({ where: { id: req.params.id, tenantId } });
    if (!before) throw new AppError(404, "NOT_FOUND", "Category not found");
    const category = await app.prisma.serviceCategory.update({
      where: { id: before.id },
      data: {
        updatedBy: req.user!.id,
        ...(body.code !== undefined ? { code: body.code } : {}),
        ...(body.nameEn !== undefined ? { nameEn: body.nameEn } : {}),
        ...(body.nameAr !== undefined ? { nameAr: body.nameAr || null } : {}),
        ...(body.description !== undefined ? { description: body.description || null } : {}),
        ...(body.sortOrder !== undefined ? { sortOrder: body.sortOrder } : {}),
        ...(body.status !== undefined ? { status: body.status } : {}),
      },
    });
    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "services",
      action: "SERVICE_CATEGORY_UPDATED",
      entityType: "ServiceCategory",
      entityId: category.id,
      before: { code: before.code, nameEn: before.nameEn, status: before.status },
      after: { code: category.code, nameEn: category.nameEn, status: category.status },
      ...requestMeta(req),
    });
    return category;
  });

  app.delete<{ Params: { id: string } }>("/categories/:id", { preHandler: [app.requirePermission("services.manage")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const category = await app.prisma.serviceCategory.findFirst({ where: { id: req.params.id, tenantId } });
    if (!category) throw new AppError(404, "NOT_FOUND", "Category not found");
    const inUse = await app.prisma.service.count({ where: { categoryId: category.id } });
    if (inUse > 0) throw new AppError(409, "CATEGORY_IN_USE", "Categories with services cannot be deleted - deactivate the category instead");
    await app.prisma.serviceCategory.delete({ where: { id: category.id } });
    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "services",
      action: "SERVICE_CATEGORY_DELETED",
      entityType: "ServiceCategory",
      entityId: category.id,
      before: { code: category.code, nameEn: category.nameEn },
      ...requestMeta(req),
    });
    return { ok: true };
  });

  // ---------------- Services ----------------
  app.get("/", { preHandler: [app.requirePermission("services.read")] }, async (req): Promise<Page<unknown>> => {
    const q = listQuerySchema
      .extend({
        q: z.string().trim().max(120).optional(),
        categoryId: z.string().max(40).optional(),
        status: z.enum(["ACTIVE", "INACTIVE"]).optional(),
        skillId: z.string().max(40).optional(),
      })
      .parse(req.query);
    const where: Prisma.ServiceWhereInput = {
      tenantId: req.user!.tenantId,
      ...(q.categoryId ? { categoryId: q.categoryId } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.skillId ? { skills: { some: { skillId: q.skillId } } } : {}),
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
      app.prisma.service.count({ where }),
      app.prisma.service.findMany({
        where,
        include: SERVICE_INCLUDE,
        orderBy: buildOrderBy(q, { code: "code", nameEn: "nameEn", createdAt: "createdAt" }),
        ...pageWindow(q),
      }),
    ]);
    return {
      items: items.map((s) => ({ ...s, skillList: s.skills.map((x) => x.skill), skills: undefined })),
      total,
      page: q.page,
      limit: q.limit,
    };
  });

  app.get<{ Params: { id: string } }>("/:id", { preHandler: [app.requirePermission("services.read")] }, async (req) => {
    const s = await app.prisma.service.findFirst({
      where: { id: req.params.id, tenantId: req.user!.tenantId },
      include: SERVICE_INCLUDE,
    });
    if (!s) throw new AppError(404, "NOT_FOUND", "Service not found");
    return { ...s, skillList: s.skills.map((x) => x.skill), skills: undefined };
  });

  app.post("/", { preHandler: [app.requirePermission("services.manage")] }, async (req, reply) => {
    const body = parseBody(serviceSchema, req.body);
    const tenantId = req.user!.tenantId;
    const category = await app.prisma.serviceCategory.findFirst({ where: { id: body.categoryId, tenantId } });
    if (!category) throw new AppError(400, "INVALID_CATEGORY", "The referenced category does not exist in this tenant");
    const exists = await app.prisma.service.findFirst({ where: { tenantId, code: body.code } });
    if (exists) throw new AppError(409, "DUPLICATE", `Service code ${body.code} already exists`);
    if (body.skillIds) {
      const skills = await app.prisma.skill.findMany({ where: { tenantId, id: { in: body.skillIds } } });
      if (skills.length !== new Set(body.skillIds).size) throw new AppError(400, "INVALID_SKILL", "One or more required skills do not exist");
    }

    const service = await app.prisma.service.create({
      data: {
        tenantId,
        code: body.code,
        categoryId: category.id,
        nameEn: body.nameEn,
        nameAr: body.nameAr || null,
        description: body.description || null,
        estimatedDurationMinutes: body.estimatedDurationMinutes ?? null,
        status: body.status,
        createdBy: req.user!.id,
        updatedBy: req.user!.id,
        skills: body.skillIds ? { create: body.skillIds.map((id) => ({ skillId: id })) } : undefined,
      },
      include: SERVICE_INCLUDE,
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "services",
      action: "SERVICE_CREATED",
      entityType: "Service",
      entityId: service.id,
      after: { code: service.code, nameEn: service.nameEn, categoryId: category.id, skillIds: body.skillIds ?? [] },
      ...requestMeta(req),
    });

    reply.status(201);
    return { ...service, skillList: service.skills.map((x) => x.skill), skills: undefined };
  });

  app.patch<{ Params: { id: string } }>("/:id", { preHandler: [app.requirePermission("services.manage")] }, async (req) => {
    const body = parseBody(serviceUpdateSchema, req.body);
    const tenantId = req.user!.tenantId;
    const before = await app.prisma.service.findFirst({ where: { id: req.params.id, tenantId } });
    if (!before) throw new AppError(404, "NOT_FOUND", "Service not found");
    if (body.categoryId) {
      const category = await app.prisma.serviceCategory.findFirst({ where: { id: body.categoryId, tenantId } });
      if (!category) throw new AppError(400, "INVALID_CATEGORY", "The referenced category does not exist in this tenant");
    }
    if (body.skillIds) {
      const skills = await app.prisma.skill.findMany({ where: { tenantId, id: { in: body.skillIds } } });
      if (skills.length !== new Set(body.skillIds).size) throw new AppError(400, "INVALID_SKILL", "One or more required skills do not exist");
    }

    const service = await app.prisma.$transaction(async (tx) => {
      if (body.skillIds) {
        await tx.serviceSkill.deleteMany({ where: { serviceId: before.id } });
        await tx.serviceSkill.createMany({ data: body.skillIds.map((id) => ({ serviceId: before.id, skillId: id })) });
      }
      return tx.service.update({
        where: { id: before.id },
        data: {
          updatedBy: req.user!.id,
          ...(body.code !== undefined ? { code: body.code } : {}),
          ...(body.categoryId !== undefined ? { categoryId: body.categoryId } : {}),
          ...(body.nameEn !== undefined ? { nameEn: body.nameEn } : {}),
          ...(body.nameAr !== undefined ? { nameAr: body.nameAr || null } : {}),
          ...(body.description !== undefined ? { description: body.description || null } : {}),
          ...(body.estimatedDurationMinutes !== undefined ? { estimatedDurationMinutes: body.estimatedDurationMinutes ?? null } : {}),
          ...(body.status !== undefined ? { status: body.status } : {}),
        },
        include: SERVICE_INCLUDE,
      });
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "services",
      action: "SERVICE_UPDATED",
      entityType: "Service",
      entityId: service.id,
      before: { nameEn: before.nameEn, status: before.status, estimatedDurationMinutes: before.estimatedDurationMinutes },
      after: { nameEn: service.nameEn, status: service.status, estimatedDurationMinutes: service.estimatedDurationMinutes },
      ...requestMeta(req),
    });

    return { ...service, skillList: service.skills.map((x) => x.skill), skills: undefined };
  });

  // Enable/disable without a full edit
  app.post<{ Params: { id: string } }>("/:id/status", { preHandler: [app.requirePermission("services.manage")] }, async (req) => {
    const body = parseBody(z.object({ status: z.enum(["ACTIVE", "INACTIVE"]) }), req.body);
    const tenantId = req.user!.tenantId;
    const before = await app.prisma.service.findFirst({ where: { id: req.params.id, tenantId } });
    if (!before) throw new AppError(404, "NOT_FOUND", "Service not found");
    const service = await app.prisma.service.update({
      where: { id: before.id },
      data: { status: body.status, updatedBy: req.user!.id },
    });
    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "services",
      action: body.status === "ACTIVE" ? "SERVICE_ENABLED" : "SERVICE_DISABLED",
      entityType: "Service",
      entityId: service.id,
      before: { status: before.status },
      after: { status: service.status },
      ...requestMeta(req),
    });
    return service;
  });
}
