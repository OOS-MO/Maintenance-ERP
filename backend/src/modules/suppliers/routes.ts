// ============================================================
// /api/suppliers - Supplier master data (PART 02 §8)
// CRUD + contacts + search/filters + archiving + audit trail.
// Supplier bills and payments are NOT part of PART 02.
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

const SUPPLIER_TYPES = ["SPARE_PARTS", "EQUIPMENT", "SERVICE_PROVIDER", "OTHER"] as const;

const SORTABLE = { code: "code", name: "name", createdAt: "createdAt" } as const;

const supplierListQuery = listQuerySchema.extend({
  q: z.string().trim().max(120).optional(),
  supplierType: z.enum(SUPPLIER_TYPES).optional(),
  status: z.enum(["ACTIVE", "ARCHIVED"]).optional(),
});

const phoneSchema = z
  .string()
  .trim()
  .min(6, "Phone must have at least 6 digits")
  .max(30)
  .refine((s) => normalizePhone(s) !== null, "Enter a valid phone number");

const supplierBase = z.object({
  name: z.string().trim().min(2).max(160),
  nameAr: z.string().trim().max(160).optional().default(""),
  nameEn: z.string().trim().max(160).optional().default(""),
  contactPerson: z.string().trim().max(120).optional().default(""),
  phone: z.union([phoneSchema, z.literal("")]).optional(),
  whatsapp: z.union([phoneSchema, z.literal("")]).optional(),
  email: z.union([z.string().trim().toLowerCase().email().max(160), z.literal("")]).optional(),
  address: z.string().trim().max(400).optional().default(""),
  taxRegistrationNumber: z.string().trim().max(64).optional().default(""),
  supplierType: z.enum(SUPPLIER_TYPES),
  paymentTerms: z.string().trim().max(200).optional().default(""),
  notes: z.string().trim().max(2000).optional().default(""),
});

const SUPPLIER_INCLUDE = {
  contacts: { orderBy: { createdAt: "asc" } },
  _count: { select: { items: true } },
} satisfies Prisma.SupplierInclude;

export default async function supplierRoutes(app: FastifyInstance) {
  // ---------------- List ----------------
  app.get("/", { preHandler: [app.requirePermission("suppliers.read")] }, async (req): Promise<Page<unknown>> => {
    const q = supplierListQuery.parse(req.query);
    const where: Prisma.SupplierWhereInput = {
      tenantId: req.user!.tenantId,
      ...(q.supplierType ? { supplierType: q.supplierType } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.q
        ? {
            OR: [
              { code: { contains: q.q, mode: "insensitive" } },
              { name: { contains: q.q, mode: "insensitive" } },
              { nameAr: { contains: q.q } },
              { nameEn: { contains: q.q, mode: "insensitive" } },
              { contactPerson: { contains: q.q, mode: "insensitive" } },
              { email: { contains: q.q, mode: "insensitive" } },
              { phone: { contains: q.q, mode: "insensitive" } },
              { taxRegistrationNumber: { contains: q.q, mode: "insensitive" } },
            ],
          }
        : {}),
    };
    const [total, items] = await Promise.all([
      app.prisma.supplier.count({ where }),
      app.prisma.supplier.findMany({
        where,
        include: SUPPLIER_INCLUDE,
        orderBy: buildOrderBy(q, SORTABLE),
        ...pageWindow(q),
      }),
    ]);
    return {
      items: items.map((s) => ({ ...s, itemCount: s._count.items, _count: undefined })),
      total,
      page: q.page,
      limit: q.limit,
    };
  });

  // ---------------- Get one ----------------
  app.get<{ Params: { id: string } }>("/:id", { preHandler: [app.requirePermission("suppliers.read")] }, async (req) => {
    const s = await app.prisma.supplier.findFirst({
      where: { id: req.params.id, tenantId: req.user!.tenantId },
      include: SUPPLIER_INCLUDE,
    });
    if (!s) throw new AppError(404, "NOT_FOUND", "Supplier not found");
    return { ...s, itemCount: s._count.items, _count: undefined };
  });

  // ---------------- Create ----------------
  app.post("/", { preHandler: [app.requirePermission("suppliers.create")] }, async (req, reply) => {
    const body = parseBody(supplierBase, req.body);
    const tenantId = req.user!.tenantId;

    const supplier = await app.prisma.$transaction(async (tx) => {
      const code = await allocateDocumentNumber(app, tenantId, "SUPPLIER");
      return tx.supplier.create({
        data: {
          tenantId,
          code,
          name: body.name,
          nameAr: body.nameAr || null,
          nameEn: body.nameEn || null,
          contactPerson: body.contactPerson || null,
          phone: body.phone || null,
          phoneNormalized: normalizePhone(body.phone),
          whatsapp: body.whatsapp || null,
          whatsappNormalized: normalizePhone(body.whatsapp),
          email: body.email || null,
          address: body.address || null,
          taxRegistrationNumber: body.taxRegistrationNumber || null,
          supplierType: body.supplierType,
          paymentTerms: body.paymentTerms || null,
          notes: body.notes || null,
          createdBy: req.user!.id,
          updatedBy: req.user!.id,
        },
        include: SUPPLIER_INCLUDE,
      });
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "suppliers",
      action: "SUPPLIER_CREATED",
      entityType: "Supplier",
      entityId: supplier.id,
      after: { code: supplier.code, name: supplier.name, supplierType: supplier.supplierType },
      ...requestMeta(req),
    });

    reply.status(201);
    return { ...supplier, itemCount: 0, _count: undefined };
  });

  // ---------------- Update ----------------
  app.patch<{ Params: { id: string } }>("/:id", { preHandler: [app.requirePermission("suppliers.update")] }, async (req) => {
    const body = parseBody(supplierBase.partial(), req.body);
    const tenantId = req.user!.tenantId;
    const before = await app.prisma.supplier.findFirst({ where: { id: req.params.id, tenantId } });
    if (!before) throw new AppError(404, "NOT_FOUND", "Supplier not found");
    if (before.status === "ARCHIVED") {
      throw new AppError(409, "SUPPLIER_ARCHIVED", "Archived suppliers cannot be edited - restore the supplier first");
    }

    const supplier = await app.prisma.supplier.update({
      where: { id: before.id },
      data: {
        updatedBy: req.user!.id,
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.nameAr !== undefined ? { nameAr: body.nameAr || null } : {}),
        ...(body.nameEn !== undefined ? { nameEn: body.nameEn || null } : {}),
        ...(body.contactPerson !== undefined ? { contactPerson: body.contactPerson || null } : {}),
        ...(body.phone !== undefined ? { phone: body.phone || null, phoneNormalized: normalizePhone(body.phone) } : {}),
        ...(body.whatsapp !== undefined ? { whatsapp: body.whatsapp || null, whatsappNormalized: normalizePhone(body.whatsapp) } : {}),
        ...(body.email !== undefined ? { email: body.email || null } : {}),
        ...(body.address !== undefined ? { address: body.address || null } : {}),
        ...(body.taxRegistrationNumber !== undefined ? { taxRegistrationNumber: body.taxRegistrationNumber || null } : {}),
        ...(body.supplierType !== undefined ? { supplierType: body.supplierType } : {}),
        ...(body.paymentTerms !== undefined ? { paymentTerms: body.paymentTerms || null } : {}),
        ...(body.notes !== undefined ? { notes: body.notes || null } : {}),
      },
      include: SUPPLIER_INCLUDE,
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "suppliers",
      action: "SUPPLIER_UPDATED",
      entityType: "Supplier",
      entityId: supplier.id,
      before: { name: before.name, supplierType: before.supplierType, phone: before.phone, email: before.email },
      after: { name: supplier.name, supplierType: supplier.supplierType, phone: supplier.phone, email: supplier.email },
      ...requestMeta(req),
    });

    return { ...supplier, itemCount: supplier._count.items, _count: undefined };
  });

  // ---------------- Archive / restore ----------------
  async function setArchived(req: FastifyRequest<{ Params: { id: string } }>, archived: boolean) {
    const tenantId = req.user!.tenantId;
    const before = await app.prisma.supplier.findFirst({ where: { id: req.params.id, tenantId } });
    if (!before) throw new AppError(404, "NOT_FOUND", "Supplier not found");
    const supplier = await app.prisma.supplier.update({
      where: { id: before.id },
      data: { status: archived ? "ARCHIVED" : "ACTIVE", updatedBy: req.user!.id },
    });
    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "suppliers",
      action: archived ? "SUPPLIER_ARCHIVED" : "SUPPLIER_RESTORED",
      entityType: "Supplier",
      entityId: supplier.id,
      before: { status: before.status },
      after: { status: supplier.status },
      ...requestMeta(req),
    });
    return supplier;
  }

  app.post<{ Params: { id: string } }>("/:id/archive", { preHandler: [app.requirePermission("suppliers.archive")] }, async (req) => setArchived(req, true));
  app.post<{ Params: { id: string } }>("/:id/restore", { preHandler: [app.requirePermission("suppliers.archive")] }, async (req) => setArchived(req, false));

  // ---------------- Contacts ----------------
  const contactSchema = z.object({
    name: z.string().trim().min(2).max(120),
    position: z.string().trim().max(80).optional().default(""),
    phone: z.string().trim().max(30).optional().default(""),
    email: z.union([z.string().trim().toLowerCase().email().max(160), z.literal("")]).optional(),
    notes: z.string().trim().max(500).optional().default(""),
  });

  async function assertSupplier(app2: FastifyInstance, tenantId: string, id: string) {
    const s = await app2.prisma.supplier.findFirst({ where: { id, tenantId } });
    if (!s) throw new AppError(404, "NOT_FOUND", "Supplier not found");
    return s;
  }

  app.post<{ Params: { id: string } }>("/:id/contacts", { preHandler: [app.requirePermission("suppliers.update")] }, async (req, reply) => {
    const body = parseBody(contactSchema, req.body);
    const tenantId = req.user!.tenantId;
    const supplier = await assertSupplier(app, tenantId, req.params.id);
    const contact = await app.prisma.supplierContact.create({
      data: {
        tenantId,
        supplierId: supplier.id,
        name: body.name,
        position: body.position || null,
        phone: body.phone || null,
        email: body.email || null,
        notes: body.notes || null,
        createdBy: req.user!.id,
      },
    });
    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "suppliers",
      action: "SUPPLIER_CONTACT_CREATED",
      entityType: "SupplierContact",
      entityId: contact.id,
      after: { supplierId: supplier.id, name: contact.name },
      ...requestMeta(req),
    });
    reply.status(201);
    return contact;
  });

  app.patch<{ Params: { id: string } }>("/contacts/:id", { preHandler: [app.requirePermission("suppliers.update")] }, async (req) => {
    const body = parseBody(contactSchema.partial(), req.body);
    const tenantId = req.user!.tenantId;
    const before = await app.prisma.supplierContact.findFirst({ where: { id: req.params.id, tenantId } });
    if (!before) throw new AppError(404, "NOT_FOUND", "Contact not found");
    const contact = await app.prisma.supplierContact.update({
      where: { id: before.id },
      data: {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.position !== undefined ? { position: body.position || null } : {}),
        ...(body.phone !== undefined ? { phone: body.phone || null } : {}),
        ...(body.email !== undefined ? { email: body.email || null } : {}),
        ...(body.notes !== undefined ? { notes: body.notes || null } : {}),
        updatedAt: new Date(),
      },
    });
    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "suppliers",
      action: "SUPPLIER_CONTACT_UPDATED",
      entityType: "SupplierContact",
      entityId: contact.id,
      before: { name: before.name, phone: before.phone },
      after: { name: contact.name, phone: contact.phone },
      ...requestMeta(req),
    });
    return contact;
  });

  app.delete<{ Params: { id: string } }>("/contacts/:id", { preHandler: [app.requirePermission("suppliers.update")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const before = await app.prisma.supplierContact.findFirst({ where: { id: req.params.id, tenantId } });
    if (!before) throw new AppError(404, "NOT_FOUND", "Contact not found");
    await app.prisma.supplierContact.delete({ where: { id: before.id } });
    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "suppliers",
      action: "SUPPLIER_CONTACT_DELETED",
      entityType: "SupplierContact",
      entityId: before.id,
      before: { name: before.name, supplierId: before.supplierId },
      ...requestMeta(req),
    });
    return { ok: true };
  });
}
