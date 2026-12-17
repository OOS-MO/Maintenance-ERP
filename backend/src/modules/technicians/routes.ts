// ============================================================
// /api/technicians - Technician profiles, skills, service areas,
// agreements and status management (PART 02 §5)
//
// Leave/availability routes: leaves.ts / availability.ts (same prefix)
// Rewards: /api/rewards (rewards.ts) + per-technician sub-resource here
// via the shared module registration in app.ts.
// ============================================================
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { allocateDocumentNumber } from "../../services/numbering.js";
import { normalizePhone } from "../../services/phones.js";
import { listQuerySchema, buildOrderBy, pageWindow, parseBody } from "../../services/list-query.js";
import type { Page } from "../../types.js";
import { TECHNICIAN_STATUSES, TECHNICIAN_TYPES, phoneSchema, workScheduleSchema, assertTechnician, assertCatalogRows } from "./shared.js";

const SORTABLE = {
  code: "code",
  fullName: "fullName",
  createdAt: "createdAt",
  status: "status",
} as const;

export const technicianListQuery = listQuerySchema.extend({
  q: z.string().trim().max(120).optional(),
  technicianType: z.enum(TECHNICIAN_TYPES).optional(),
  status: z.enum(TECHNICIAN_STATUSES).optional(),
  specializationId: z.string().max(40).optional(),
});

const technicianBase = z.object({
  fullName: z.string().trim().min(2).max(160),
  nameAr: z.string().trim().max(160).optional().default(""),
  nameEn: z.string().trim().max(160).optional().default(""),
  mobile: phoneSchema,
  whatsapp: z.union([phoneSchema, z.literal("")]).optional(),
  email: z.union([z.string().trim().toLowerCase().email().max(160), z.literal("")]).optional(),
  technicianType: z.enum(TECHNICIAN_TYPES),
  specializationId: z.string().max(40).optional().default(""),
  joiningDate: z.coerce.date().optional(),
  emergencyContactName: z.string().trim().max(120).optional().default(""),
  emergencyContactPhone: z.union([phoneSchema, z.literal("")]).optional(),
  workSchedule: workScheduleSchema.nullable().optional(),
  notes: z.string().trim().max(2000).optional().default(""),
  // Set-on-create relations (replaced wholesale later via PUT)
  skillIds: z.array(z.string().min(1)).max(50).optional(),
  serviceAreaIds: z.array(z.string().min(1)).max(50).optional(),
});

export const createTechnicianSchema = technicianBase;
export const updateTechnicianSchema = technicianBase.partial().extend({
  // profile updates never touch status directly (separate guarded route)
  status: z.undefined().optional(),
});

const TECHNICIAN_INCLUDE = {
  specialization: { select: { id: true, code: true, nameEn: true, nameAr: true } },
  secondarySkills: { select: { skill: { select: { id: true, code: true, nameEn: true, nameAr: true } } } },
  serviceAreas: { select: { serviceArea: { select: { id: true, code: true, nameEn: true, nameAr: true } } } },
  _count: { select: { agreements: true, leaves: true, rewards: true } },
} satisfies Prisma.TechnicianInclude;

type LoadedTechnician = Prisma.TechnicianGetPayload<{ include: typeof TECHNICIAN_INCLUDE }>;

function toPublicTechnician(t: LoadedTechnician) {
  return {
    ...t,
    skills: t.secondarySkills.map((s) => s.skill),
    serviceAreaList: t.serviceAreas.map((s) => s.serviceArea),
    agreementCount: t._count.agreements,
    leaveCount: t._count.leaves,
    rewardCount: t._count.rewards,
    secondarySkills: undefined,
    serviceAreas: undefined,
    _count: undefined,
  };
}

export default async function technicianRoutes(app: FastifyInstance) {
  // ---------------- List ----------------
  app.get("/", { preHandler: [app.requirePermission("technicians.read")] }, async (req): Promise<Page<unknown>> => {
    const q = technicianListQuery.parse(req.query);
    const where: Prisma.TechnicianWhereInput = {
      tenantId: req.user!.tenantId,
      ...(q.technicianType ? { technicianType: q.technicianType } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.specializationId ? { specializationId: q.specializationId } : {}),
      ...(q.q
        ? {
            OR: [
              { code: { contains: q.q, mode: "insensitive" } },
              { fullName: { contains: q.q, mode: "insensitive" } },
              { nameEn: { contains: q.q, mode: "insensitive" } },
              { nameAr: { contains: q.q } },
              { mobile: { contains: q.q, mode: "insensitive" } },
              { email: { contains: q.q, mode: "insensitive" } },
            ],
          }
        : {}),
    };
    const [total, items] = await Promise.all([
      app.prisma.technician.count({ where }),
      app.prisma.technician.findMany({
        where,
        include: TECHNICIAN_INCLUDE,
        orderBy: buildOrderBy(q, SORTABLE),
        ...pageWindow(q),
      }),
    ]);
    return { items: items.map(toPublicTechnician), total, page: q.page, limit: q.limit };
  });

  // ---------------- Get one ----------------
  app.get<{ Params: { id: string } }>("/:id", { preHandler: [app.requirePermission("technicians.read")] }, async (req) => {
    const t = await app.prisma.technician.findFirst({
      where: { id: req.params.id, tenantId: req.user!.tenantId },
      include: TECHNICIAN_INCLUDE,
    });
    if (!t) throw new AppError(404, "NOT_FOUND", "Technician not found");
    return toPublicTechnician(t);
  });

  // ---------------- Create (auto numbering) ----------------
  app.post("/", { preHandler: [app.requirePermission("technicians.create")] }, async (req, reply) => {
    const body = parseBody(createTechnicianSchema, req.body);
    const tenantId = req.user!.tenantId;

    let specialization = null;
    if (body.specializationId) {
      specialization = await app.prisma.skill.findFirst({ where: { id: body.specializationId, tenantId } });
      if (!specialization) throw new AppError(400, "INVALID_SPECIALIZATION", "The referenced skill does not exist in this tenant");
    }
    if (body.skillIds) await assertCatalogRows(app, app.prisma.skill, tenantId, body.skillIds);
    if (body.serviceAreaIds) await assertCatalogRows(app, app.prisma.serviceArea, tenantId, body.serviceAreaIds);

    const technician = await app.prisma.$transaction(async (tx) => {
      const code = await allocateDocumentNumber(app, tenantId, "TECHNICIAN");
      return tx.technician.create({
        data: {
          tenantId,
          code,
          fullName: body.fullName,
          nameAr: body.nameAr || null,
          nameEn: body.nameEn || null,
          mobile: body.mobile,
          mobileNormalized: normalizePhone(body.mobile),
          whatsapp: body.whatsapp || null,
          whatsappNormalized: normalizePhone(body.whatsapp),
          email: body.email || null,
          technicianType: body.technicianType,
          specializationId: specialization?.id ?? null,
          joiningDate: body.joiningDate ?? null,
          emergencyContactName: body.emergencyContactName || null,
          emergencyContactPhone: body.emergencyContactPhone || null,
          workSchedule: (body.workSchedule ?? undefined) as Prisma.InputJsonValue | undefined,
          notes: body.notes || null,
          createdBy: req.user!.id,
          updatedBy: req.user!.id,
          secondarySkills: body.skillIds ? { create: body.skillIds.map((id) => ({ skillId: id })) } : undefined,
          serviceAreas: body.serviceAreaIds ? { create: body.serviceAreaIds.map((id) => ({ serviceAreaId: id })) } : undefined,
        },
        include: TECHNICIAN_INCLUDE,
      });
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "technicians",
      action: "TECHNICIAN_CREATED",
      entityType: "Technician",
      entityId: technician.id,
      after: { code: technician.code, fullName: technician.fullName, technicianType: technician.technicianType },
      ...requestMeta(req),
    });

    reply.status(201);
    return toPublicTechnician(technician);
  });

  // ---------------- Update profile ----------------
  app.patch<{ Params: { id: string } }>("/:id", { preHandler: [app.requirePermission("technicians.update")] }, async (req) => {
    const body = parseBody(updateTechnicianSchema, req.body);
    const tenantId = req.user!.tenantId;
    const before = await assertTechnician(app, tenantId, req.params.id);

    if (body.specializationId) {
      const skill = await app.prisma.skill.findFirst({ where: { id: body.specializationId, tenantId } });
      if (!skill) throw new AppError(400, "INVALID_SPECIALIZATION", "The referenced skill does not exist in this tenant");
    }

    const technician = await app.prisma.technician.update({
      where: { id: before.id },
      data: {
        updatedBy: req.user!.id,
        ...(body.fullName !== undefined ? { fullName: body.fullName } : {}),
        ...(body.nameAr !== undefined ? { nameAr: body.nameAr || null } : {}),
        ...(body.nameEn !== undefined ? { nameEn: body.nameEn || null } : {}),
        ...(body.mobile !== undefined ? { mobile: body.mobile, mobileNormalized: normalizePhone(body.mobile) } : {}),
        ...(body.whatsapp !== undefined ? { whatsapp: body.whatsapp || null, whatsappNormalized: normalizePhone(body.whatsapp) } : {}),
        ...(body.email !== undefined ? { email: body.email || null } : {}),
        ...(body.specializationId !== undefined ? { specializationId: body.specializationId || null } : {}),
        ...(body.joiningDate !== undefined ? { joiningDate: body.joiningDate } : {}),
        ...(body.emergencyContactName !== undefined ? { emergencyContactName: body.emergencyContactName || null } : {}),
        ...(body.emergencyContactPhone !== undefined ? { emergencyContactPhone: body.emergencyContactPhone || null } : {}),
        ...(body.notes !== undefined ? { notes: body.notes || null } : {}),
      },
      include: TECHNICIAN_INCLUDE,
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "technicians",
      action: "TECHNICIAN_UPDATED",
      entityType: "Technician",
      entityId: technician.id,
      before: { fullName: before.fullName, mobile: before.mobile, technicianType: before.technicianType },
      after: { fullName: technician.fullName, mobile: technician.mobile, technicianType: technician.technicianType },
      ...requestMeta(req),
    });

    return toPublicTechnician(technician);
  });

  // ---------------- Status change (guarded separately) ----------------
  app.patch<{ Params: { id: string } }>(
    "/:id/status",
    { preHandler: [app.requirePermission("technicians.archive")] },
    async (req) => {
      const body = parseBody(z.object({ status: z.enum(TECHNICIAN_STATUSES) }), req.body);
      const tenantId = req.user!.tenantId;
      const before = await assertTechnician(app, tenantId, req.params.id);
      const technician = await app.prisma.technician.update({
        where: { id: before.id },
        data: { status: body.status, updatedBy: req.user!.id },
        include: TECHNICIAN_INCLUDE,
      });
      await writeAudit(app, {
        tenantId,
        userId: req.user!.id,
        module: "technicians",
        action: "TECHNICIAN_STATUS_CHANGED",
        entityType: "Technician",
        entityId: technician.id,
        before: { status: before.status },
        after: { status: technician.status },
        ...requestMeta(req),
      });
      return toPublicTechnician(technician);
    }
  );

  // ---------------- Weekly schedule (availability.manage) ----------------
  app.put<{ Params: { id: string } }>(
    "/:id/schedule",
    { preHandler: [app.requirePermission("technicians.availability.manage")] },
    async (req) => {
      const body = parseBody(z.object({ schedule: workScheduleSchema.nullable() }), req.body);
      const tenantId = req.user!.tenantId;
      const before = await assertTechnician(app, tenantId, req.params.id);
      const technician = await app.prisma.technician.update({
        where: { id: before.id },
        data: {
          workSchedule: (body.schedule ?? undefined) as Prisma.InputJsonValue | undefined,
          updatedBy: req.user!.id,
        },
        include: TECHNICIAN_INCLUDE,
      });
      await writeAudit(app, {
        tenantId,
        userId: req.user!.id,
        module: "technicians",
        action: "TECHNICIAN_SCHEDULE_UPDATED",
        entityType: "Technician",
        entityId: technician.id,
        before: { workSchedule: before.workSchedule },
        after: { workSchedule: technician.workSchedule },
        ...requestMeta(req),
      });
      return toPublicTechnician(technician);
    }
  );

  // ---------------- Secondary skills (replace set) ----------------
  app.put<{ Params: { id: string } }>(
    "/:id/skills",
    { preHandler: [app.requirePermission("technicians.update")] },
    async (req) => {
      const body = parseBody(z.object({ skillIds: z.array(z.string().min(1)).max(50) }), req.body);
      const tenantId = req.user!.tenantId;
      const before = await app.prisma.technician.findFirst({
        where: { id: req.params.id, tenantId },
        include: { secondarySkills: { select: { skillId: true } } },
      });
      if (!before) throw new AppError(404, "NOT_FOUND", "Technician not found");
      await assertCatalogRows(app, app.prisma.skill, tenantId, body.skillIds);
      const technician = await app.prisma.$transaction(async (tx) => {
        await tx.technicianSkill.deleteMany({ where: { technicianId: before.id } });
        await tx.technicianSkill.createMany({ data: body.skillIds.map((id) => ({ technicianId: before.id, skillId: id })) });
        return tx.technician.findUniqueOrThrow({ where: { id: before.id }, include: TECHNICIAN_INCLUDE });
      });
      await writeAudit(app, {
        tenantId,
        userId: req.user!.id,
        module: "technicians",
        action: "TECHNICIAN_SKILLS_UPDATED",
        entityType: "Technician",
        entityId: technician.id,
        before: { skillIds: (before.secondarySkills ?? []).map((s) => s.skillId) },
        after: { skillIds: body.skillIds },
        ...requestMeta(req),
      });
      return toPublicTechnician(technician);
    }
  );

  // ---------------- Service areas (replace set) ----------------
  app.put<{ Params: { id: string } }>(
    "/:id/service-areas",
    { preHandler: [app.requirePermission("technicians.update")] },
    async (req) => {
      const body = parseBody(z.object({ serviceAreaIds: z.array(z.string().min(1)).max(50) }), req.body);
      const tenantId = req.user!.tenantId;
      const before = await app.prisma.technician.findFirst({
        where: { id: req.params.id, tenantId },
        include: { serviceAreas: { select: { serviceAreaId: true } } },
      });
      if (!before) throw new AppError(404, "NOT_FOUND", "Technician not found");
      await assertCatalogRows(app, app.prisma.serviceArea, tenantId, body.serviceAreaIds);
      const technician = await app.prisma.$transaction(async (tx) => {
        await tx.technicianServiceArea.deleteMany({ where: { technicianId: before.id } });
        await tx.technicianServiceArea.createMany({ data: body.serviceAreaIds.map((id) => ({ technicianId: before.id, serviceAreaId: id })) });
        return tx.technician.findUniqueOrThrow({ where: { id: before.id }, include: TECHNICIAN_INCLUDE });
      });
      await writeAudit(app, {
        tenantId,
        userId: req.user!.id,
        module: "technicians",
        action: "TECHNICIAN_SERVICE_AREAS_UPDATED",
        entityType: "Technician",
        entityId: technician.id,
        before: { serviceAreaIds: (before.serviceAreas ?? []).map((s) => s.serviceAreaId) },
        after: { serviceAreaIds: body.serviceAreaIds },
        ...requestMeta(req),
      });
      return toPublicTechnician(technician);
    }
  );

  // ---------------- Agreements ----------------
  const agreementSchema = z.object({
    title: z.string().trim().min(2).max(160),
    reference: z.string().trim().max(80).optional().default(""),
    startDate: z.coerce.date().optional(),
    endDate: z.coerce.date().optional(),
    status: z.enum(["DRAFT", "ACTIVE", "EXPIRED", "TERMINATED"]).optional().default("DRAFT"),
    fileId: z.string().max(40).optional(),
    terms: z.string().trim().max(4000).optional().default(""),
    notes: z.string().trim().max(2000).optional().default(""),
  });
  const agreementUpdateSchema = agreementSchema.partial();

  app.get<{ Params: { id: string } }>(
    "/:id/agreements",
    { preHandler: [app.requirePermission("technicians.read")] },
    async (req) => {
      await assertTechnician(app, req.user!.tenantId, req.params.id);
      const items = await app.prisma.technicianAgreement.findMany({
        where: { tenantId: req.user!.tenantId, technicianId: req.params.id },
        orderBy: { createdAt: "desc" },
      });
      return { items };
    }
  );

  app.post<{ Params: { id: string } }>(
    "/:id/agreements",
    { preHandler: [app.requirePermission("technicians.update")] },
    async (req, reply) => {
      const body = parseBody(agreementSchema, req.body);
      const tenantId = req.user!.tenantId;
      const technician = await assertTechnician(app, tenantId, req.params.id);
      const agreement = await app.prisma.technicianAgreement.create({
        data: {
          tenantId,
          technicianId: technician.id,
          title: body.title,
          reference: body.reference || null,
          startDate: body.startDate ?? null,
          endDate: body.endDate ?? null,
          status: body.status,
          fileId: body.fileId || null,
          terms: body.terms || null,
          notes: body.notes || null,
          createdBy: req.user!.id,
          updatedBy: req.user!.id,
        },
      });
      await writeAudit(app, {
        tenantId,
        userId: req.user!.id,
        module: "technicians",
        action: "AGREEMENT_CREATED",
        entityType: "TechnicianAgreement",
        entityId: agreement.id,
        after: { technicianId: technician.id, title: agreement.title, status: agreement.status },
        ...requestMeta(req),
      });
      reply.status(201);
      return agreement;
    }
  );

  app.patch<{ Params: { id: string } }>(
    "/agreements/:id",
    { preHandler: [app.requirePermission("technicians.update")] },
    async (req) => {
      const body = parseBody(agreementUpdateSchema, req.body);
      const tenantId = req.user!.tenantId;
      const before = await app.prisma.technicianAgreement.findFirst({ where: { id: req.params.id, tenantId } });
      if (!before) throw new AppError(404, "NOT_FOUND", "Agreement not found");
      const agreement = await app.prisma.technicianAgreement.update({
        where: { id: before.id },
        data: {
          updatedBy: req.user!.id,
          ...(body.title !== undefined ? { title: body.title } : {}),
          ...(body.reference !== undefined ? { reference: body.reference || null } : {}),
          ...(body.startDate !== undefined ? { startDate: body.startDate } : {}),
          ...(body.endDate !== undefined ? { endDate: body.endDate } : {}),
          ...(body.status !== undefined ? { status: body.status } : {}),
          ...(body.fileId !== undefined ? { fileId: body.fileId || null } : {}),
          ...(body.terms !== undefined ? { terms: body.terms || null } : {}),
          ...(body.notes !== undefined ? { notes: body.notes || null } : {}),
        },
      });
      await writeAudit(app, {
        tenantId,
        userId: req.user!.id,
        module: "technicians",
        action: "AGREEMENT_UPDATED",
        entityType: "TechnicianAgreement",
        entityId: agreement.id,
        before: { title: before.title, status: before.status },
        after: { title: agreement.title, status: agreement.status },
        ...requestMeta(req),
      });
      return agreement;
    }
  );

  app.delete<{ Params: { id: string } }>(
    "/agreements/:id",
    { preHandler: [app.requirePermission("technicians.update")] },
    async (req: FastifyRequest<{ Params: { id: string } }>) => {
      const tenantId = req.user!.tenantId;
      const agreement = await app.prisma.technicianAgreement.findFirst({ where: { id: req.params.id, tenantId } });
      if (!agreement) throw new AppError(404, "NOT_FOUND", "Agreement not found");
      if (agreement.status !== "DRAFT") {
        throw new AppError(409, "AGREEMENT_NOT_DRAFT", "Only draft agreements can be removed; set the status to TERMINATED instead");
      }
      await app.prisma.technicianAgreement.delete({ where: { id: agreement.id } });
      await writeAudit(app, {
        tenantId,
        userId: req.user!.id,
        module: "technicians",
        action: "AGREEMENT_DELETED",
        entityType: "TechnicianAgreement",
        entityId: agreement.id,
        before: { title: agreement.title, status: agreement.status },
        ...requestMeta(req),
      });
      return { ok: true };
    }
  );
}
