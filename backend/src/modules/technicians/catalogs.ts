// ============================================================
// /api/skills and /api/service-areas - shared technician/service
// catalogs (PART 02 §5, §9)
//
// Reads: any authenticated user holding technicians.read OR
// services.read (needed to render both technician profiles and the
// service catalog). Mutations: technicians.update (catalog upkeep is
// a technician-master-data operation).
// ============================================================
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { parseBody } from "../../services/list-query.js";

/** Authenticate once, then accept any of the listed permissions. */
const requireAny = (codes: string[]) =>
  async function (this: FastifyInstance, req: FastifyRequest, reply: FastifyReply) {
    await this.authenticate(req, reply);
    for (const code of codes) {
      if (req.user?.permissions.has(code)) return;
    }
    throw new AppError(403, "FORBIDDEN", `Missing permission: one of ${codes.join(", ")}`);
  };

const catalogItem = z.object({
  code: z
    .string()
    .trim()
    .min(2)
    .max(40)
    .regex(/^[A-Z0-9_]+$/, "Use A-Z, digits and underscores")
    .transform((s) => s.toUpperCase()),
  nameEn: z.string().trim().min(2).max(120),
  nameAr: z.string().trim().max(120).nullish().transform((v) => v ?? ""),
  description: z.string().trim().max(400).nullish().transform((v) => v ?? ""),
});
const catalogItemUpdate = catalogItem.partial();

export default async function catalogRoutes(app: FastifyInstance) {
  const canRead = requireAny(["technicians.read", "services.read"]);

  // ---------------- Skills ----------------
  app.get("/skills", { preHandler: canRead }, async (req) => {
    const items = await app.prisma.skill.findMany({
      where: { tenantId: req.user!.tenantId },
      orderBy: [{ nameEn: "asc" }],
    });
    return { items };
  });

  app.post("/skills", { preHandler: [app.requirePermission("technicians.update")] }, async (req, reply) => {
    const body = parseBody(catalogItem, req.body);
    const exists = await app.prisma.skill.findFirst({ where: { tenantId: req.user!.tenantId, code: body.code } });
    if (exists) throw new AppError(409, "DUPLICATE", `Skill code ${body.code} already exists`);
    const skill = await app.prisma.skill.create({
      data: {
        tenantId: req.user!.tenantId,
        code: body.code,
        nameEn: body.nameEn,
        nameAr: body.nameAr || null,
        description: body.description || null,
        createdBy: req.user!.id,
        updatedBy: req.user!.id,
      },
    });
    await writeAudit(app, {
      tenantId: req.user!.tenantId,
      userId: req.user!.id,
      module: "technicians",
      action: "SKILL_CREATED",
      entityType: "Skill",
      entityId: skill.id,
      after: { code: skill.code, nameEn: skill.nameEn },
      ...requestMeta(req),
    });
    reply.status(201);
    return skill;
  });

  app.patch<{ Params: { id: string } }>("/skills/:id", { preHandler: [app.requirePermission("technicians.update")] }, async (req) => {
    const body = parseBody(catalogItemUpdate, req.body);
    const before = await app.prisma.skill.findFirst({ where: { id: req.params.id, tenantId: req.user!.tenantId } });
    if (!before) throw new AppError(404, "NOT_FOUND", "Skill not found");
    const skill = await app.prisma.skill.update({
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
      tenantId: req.user!.tenantId,
      userId: req.user!.id,
      module: "technicians",
      action: "SKILL_UPDATED",
      entityType: "Skill",
      entityId: skill.id,
      before: { code: before.code, nameEn: before.nameEn },
      after: { code: skill.code, nameEn: skill.nameEn },
      ...requestMeta(req),
    });
    return skill;
  });

  app.delete<{ Params: { id: string } }>("/skills/:id", { preHandler: [app.requirePermission("technicians.update")] }, async (req) => {
    const skill = await app.prisma.skill.findFirst({ where: { id: req.params.id, tenantId: req.user!.tenantId } });
    if (!skill) throw new AppError(404, "NOT_FOUND", "Skill not found");
    const [techCount, serviceCount, specializationCount] = await Promise.all([
      app.prisma.technicianSkill.count({ where: { skillId: skill.id } }),
      app.prisma.serviceSkill.count({ where: { skillId: skill.id } }),
      app.prisma.technician.count({ where: { tenantId: req.user!.tenantId, specializationId: skill.id } }),
    ]);
    if (techCount > 0 || serviceCount > 0 || specializationCount > 0) {
      throw new AppError(409, "SKILL_IN_USE", "The skill is still assigned to technicians or services and cannot be deleted");
    }
    await app.prisma.skill.delete({ where: { id: skill.id } });
    await writeAudit(app, {
      tenantId: req.user!.tenantId,
      userId: req.user!.id,
      module: "technicians",
      action: "SKILL_DELETED",
      entityType: "Skill",
      entityId: skill.id,
      before: { code: skill.code, nameEn: skill.nameEn },
      ...requestMeta(req),
    });
    return { ok: true };
  });

  // ---------------- Service areas ----------------
  app.get("/service-areas", { preHandler: canRead }, async (req) => {
    const items = await app.prisma.serviceArea.findMany({
      where: { tenantId: req.user!.tenantId },
      orderBy: [{ nameEn: "asc" }],
    });
    return { items };
  });

  app.post("/service-areas", { preHandler: [app.requirePermission("technicians.update")] }, async (req, reply) => {
    const body = parseBody(catalogItem, req.body);
    const exists = await app.prisma.serviceArea.findFirst({ where: { tenantId: req.user!.tenantId, code: body.code } });
    if (exists) throw new AppError(409, "DUPLICATE", `Service area code ${body.code} already exists`);
    const area = await app.prisma.serviceArea.create({
      data: {
        tenantId: req.user!.tenantId,
        code: body.code,
        nameEn: body.nameEn,
        nameAr: body.nameAr || null,
        description: body.description || null,
        createdBy: req.user!.id,
        updatedBy: req.user!.id,
      },
    });
    await writeAudit(app, {
      tenantId: req.user!.tenantId,
      userId: req.user!.id,
      module: "technicians",
      action: "SERVICE_AREA_CREATED",
      entityType: "ServiceArea",
      entityId: area.id,
      after: { code: area.code, nameEn: area.nameEn },
      ...requestMeta(req),
    });
    reply.status(201);
    return area;
  });

  app.patch<{ Params: { id: string } }>("/service-areas/:id", { preHandler: [app.requirePermission("technicians.update")] }, async (req) => {
    const body = parseBody(catalogItemUpdate, req.body);
    const before = await app.prisma.serviceArea.findFirst({ where: { id: req.params.id, tenantId: req.user!.tenantId } });
    if (!before) throw new AppError(404, "NOT_FOUND", "Service area not found");
    const area = await app.prisma.serviceArea.update({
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
      tenantId: req.user!.tenantId,
      userId: req.user!.id,
      module: "technicians",
      action: "SERVICE_AREA_UPDATED",
      entityType: "ServiceArea",
      entityId: area.id,
      before: { code: before.code, nameEn: before.nameEn },
      after: { code: area.code, nameEn: area.nameEn },
      ...requestMeta(req),
    });
    return area;
  });

  app.delete<{ Params: { id: string } }>("/service-areas/:id", { preHandler: [app.requirePermission("technicians.update")] }, async (req) => {
    const area = await app.prisma.serviceArea.findFirst({ where: { id: req.params.id, tenantId: req.user!.tenantId } });
    if (!area) throw new AppError(404, "NOT_FOUND", "Service area not found");
    const inUse = await app.prisma.technicianServiceArea.count({ where: { serviceAreaId: area.id } });
    if (inUse > 0) throw new AppError(409, "SERVICE_AREA_IN_USE", "The service area is still assigned to technicians");
    await app.prisma.serviceArea.delete({ where: { id: area.id } });
    await writeAudit(app, {
      tenantId: req.user!.tenantId,
      userId: req.user!.id,
      module: "technicians",
      action: "SERVICE_AREA_DELETED",
      entityType: "ServiceArea",
      entityId: area.id,
      before: { code: area.code, nameEn: area.nameEn },
      ...requestMeta(req),
    });
    return { ok: true };
  });
}
