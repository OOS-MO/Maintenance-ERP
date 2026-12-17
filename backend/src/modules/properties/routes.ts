// ============================================================
// /api/properties - Property master data (PART 02 §4)
//
// - Linked to customers (FK, tenant-validated)
// - Automatic numbering via the PROPERTY document sequence
// - Search by property number / customer; filter by compound & zone
// - Archiving only - properties are NEVER hard-deleted, so future
//   operational records (work orders) can never be orphaned
// ============================================================
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { allocateDocumentNumber } from "../../services/numbering.js";
import { listQuerySchema, buildOrderBy, pageWindow, parseBody } from "../../services/list-query.js";
import type { Page } from "../../types.js";
import { toPublicCustomer } from "../customers/routes.js";

const SORTABLE = {
  code: "code",
  name: "name",
  compound: "compound",
  createdAt: "createdAt",
} as const;

const propertyListQuery = listQuerySchema.extend({
  q: z.string().trim().max(120).optional(),
  customerId: z.string().max(40).optional(),
  compound: z.string().trim().max(80).optional(),
  zone: z.string().trim().max(80).optional(),
  propertyType: z.enum(["VILLA", "APARTMENT", "COMMERCIAL_UNIT", "OFFICE", "OTHER"]).optional(),
  status: z.enum(["ACTIVE", "ARCHIVED"]).optional(),
});

const propertyBase = z.object({
  name: z.string().trim().min(2).max(160),
  customerId: z.string().min(1, "Link the property to a customer"),
  propertyType: z.enum(["VILLA", "APARTMENT", "COMMERCIAL_UNIT", "OFFICE", "OTHER"]),
  compound: z.string().trim().max(80).optional().default(""),
  zone: z.string().trim().max(80).optional().default(""),
  building: z.string().trim().max(80).optional().default(""),
  unitNumber: z.string().trim().max(40).optional().default(""),
  address: z.string().trim().max(400).optional().default(""),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  accessInstructions: z.string().trim().max(1000).optional().default(""),
  notes: z.string().trim().max(2000).optional().default(""),
});

const createPropertySchema = propertyBase;
const updatePropertySchema = propertyBase.partial();

async function assertCustomer(app: FastifyInstance, tenantId: string, customerId: string) {
  const customer = await app.prisma.customer.findFirst({ where: { id: customerId, tenantId } });
  if (!customer) throw new AppError(400, "INVALID_CUSTOMER", "The referenced customer does not exist in this tenant");
  if (customer.status === "ARCHIVED") {
    throw new AppError(409, "CUSTOMER_ARCHIVED", "The owning customer is archived - restore it before adding properties");
  }
  return customer;
}

export default async function propertyRoutes(app: FastifyInstance) {
  // ---------------- List ----------------
  app.get("/", { preHandler: [app.requirePermission("properties.read")] }, async (req): Promise<Page<unknown>> => {
    const q = propertyListQuery.parse(req.query);
    const where: Prisma.PropertyWhereInput = {
      tenantId: req.user!.tenantId,
      ...(q.customerId ? { customerId: q.customerId } : {}),
      ...(q.compound ? { compound: { equals: q.compound, mode: "insensitive" } } : {}),
      ...(q.zone ? { zone: { equals: q.zone, mode: "insensitive" } } : {}),
      ...(q.propertyType ? { propertyType: q.propertyType } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.q
        ? {
            OR: [
              { code: { contains: q.q, mode: "insensitive" } },
              { name: { contains: q.q, mode: "insensitive" } },
              { building: { contains: q.q, mode: "insensitive" } },
              { unitNumber: { contains: q.q, mode: "insensitive" } },
              { compound: { contains: q.q, mode: "insensitive" } },
              { zone: { contains: q.q, mode: "insensitive" } },
            ],
          }
        : {}),
    };
    const [total, items] = await Promise.all([
      app.prisma.property.count({ where }),
      app.prisma.property.findMany({
        where,
        include: {
          customer: { select: { id: true, code: true, customerType: true, firstName: true, lastName: true, companyName: true, nameEn: true } },
        },
        orderBy: buildOrderBy(q, SORTABLE),
        ...pageWindow(q),
      }),
    ]);
    return {
      items: items.map((p) => ({ ...p, customer: toPublicCustomer(p.customer as never) })),
      total,
      page: q.page,
      limit: q.limit,
    };
  });

  // ---------------- Get one ----------------
  app.get<{ Params: { id: string } }>("/:id", { preHandler: [app.requirePermission("properties.read")] }, async (req) => {
    const p = await app.prisma.property.findFirst({
      where: { id: req.params.id, tenantId: req.user!.tenantId },
      include: { customer: true },
    });
    if (!p) throw new AppError(404, "NOT_FOUND", "Property not found");
    return { ...p, customer: toPublicCustomer(p.customer as never) };
  });

  // ---------------- Create ----------------
  app.post("/", { preHandler: [app.requirePermission("properties.create")] }, async (req, reply) => {
    const body = parseBody(createPropertySchema, req.body);
    const tenantId = req.user!.tenantId;
    await assertCustomer(app, tenantId, body.customerId);

    const property = await app.prisma.$transaction(async (tx) => {
      const code = await allocateDocumentNumber(app, tenantId, "PROPERTY");
      return tx.property.create({
        data: {
          tenantId,
          code,
          name: body.name,
          customerId: body.customerId,
          propertyType: body.propertyType,
          compound: body.compound || null,
          zone: body.zone || null,
          building: body.building || null,
          unitNumber: body.unitNumber || null,
          address: body.address || null,
          latitude: body.latitude ?? null,
          longitude: body.longitude ?? null,
          accessInstructions: body.accessInstructions || null,
          notes: body.notes || null,
          createdBy: req.user!.id,
          updatedBy: req.user!.id,
        },
      });
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "properties",
      action: "PROPERTY_CREATED",
      entityType: "Property",
      entityId: property.id,
      after: { code: property.code, name: property.name, propertyType: property.propertyType, customerId: property.customerId },
      ...requestMeta(req),
    });

    reply.status(201);
    return property;
  });

  // ---------------- Update ----------------
  app.patch<{ Params: { id: string } }>("/:id", { preHandler: [app.requirePermission("properties.update")] }, async (req) => {
    const body = parseBody(updatePropertySchema, req.body);
    const tenantId = req.user!.tenantId;
    const before = await app.prisma.property.findFirst({ where: { id: req.params.id, tenantId } });
    if (!before) throw new AppError(404, "NOT_FOUND", "Property not found");
    if (before.status === "ARCHIVED") {
      throw new AppError(409, "PROPERTY_ARCHIVED", "Archived properties cannot be edited - restore the property first");
    }
    if (body.customerId && body.customerId !== before.customerId) {
      await assertCustomer(app, tenantId, body.customerId);
    }

    const property = await app.prisma.property.update({
      where: { id: before.id },
      data: {
        updatedBy: req.user!.id,
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.customerId !== undefined ? { customerId: body.customerId } : {}),
        ...(body.propertyType !== undefined ? { propertyType: body.propertyType } : {}),
        ...(body.compound !== undefined ? { compound: body.compound || null } : {}),
        ...(body.zone !== undefined ? { zone: body.zone || null } : {}),
        ...(body.building !== undefined ? { building: body.building || null } : {}),
        ...(body.unitNumber !== undefined ? { unitNumber: body.unitNumber || null } : {}),
        ...(body.address !== undefined ? { address: body.address || null } : {}),
        ...(body.latitude !== undefined ? { latitude: body.latitude ?? null } : {}),
        ...(body.longitude !== undefined ? { longitude: body.longitude ?? null } : {}),
        ...(body.accessInstructions !== undefined ? { accessInstructions: body.accessInstructions || null } : {}),
        ...(body.notes !== undefined ? { notes: body.notes || null } : {}),
      },
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "properties",
      action: "PROPERTY_UPDATED",
      entityType: "Property",
      entityId: property.id,
      before: { name: before.name, propertyType: before.propertyType, customerId: before.customerId, compound: before.compound, zone: before.zone },
      after: { name: property.name, propertyType: property.propertyType, customerId: property.customerId, compound: property.compound, zone: property.zone },
      ...requestMeta(req),
    });

    return property;
  });

  // ---------------- Archive / restore ----------------
  async function setArchived(req: FastifyRequest<{ Params: { id: string } }>, archived: boolean) {
    const tenantId = req.user!.tenantId;
    const before = await app.prisma.property.findFirst({ where: { id: req.params.id, tenantId } });
    if (!before) throw new AppError(404, "NOT_FOUND", "Property not found");
    const property = await app.prisma.property.update({
      where: { id: before.id },
      data: { status: archived ? "ARCHIVED" : "ACTIVE", updatedBy: req.user!.id },
    });
    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "properties",
      action: archived ? "PROPERTY_ARCHIVED" : "PROPERTY_RESTORED",
      entityType: "Property",
      entityId: property.id,
      before: { status: before.status },
      after: { status: property.status },
      ...requestMeta(req),
    });
    return property;
  }

  app.post<{ Params: { id: string } }>("/:id/archive", { preHandler: [app.requirePermission("properties.archive")] }, async (req) => setArchived(req, true));
  app.post<{ Params: { id: string } }>("/:id/restore", { preHandler: [app.requirePermission("properties.archive")] }, async (req) => setArchived(req, false));
}
