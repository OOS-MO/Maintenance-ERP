// ============================================================
// /api/customers - Customer master data (PART 02 §3)
//
// - Automatic numbering via the CUSTOMER document sequence
// - Search / filtering / pagination / sorting
// - Phone normalization + duplicate WARNINGS (phones are NOT unique)
// - Archiving (no hard delete)
// - Activity history via the audit trail (entityType=Customer)
// - Attachments via /api/attachments/CUSTOMER/:id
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

const SORTABLE = {
  code: "code",
  nameEn: "nameEn",
  createdAt: "createdAt",
  updatedAt: "updatedAt",
} as const;

export const customerListQuery = listQuerySchema.extend({
  q: z.string().trim().max(120).optional(),
  customerType: z.enum(["INDIVIDUAL", "COMPANY"]).optional(),
  status: z.enum(["ACTIVE", "ARCHIVED"]).optional(),
  source: z.string().trim().max(60).optional(),
});

const phoneSchema = z
  .string()
  .trim()
  .min(6, "Phone must have at least 6 digits")
  .max(30)
  .refine((s) => normalizePhone(s) !== null, "Enter a valid phone number");

const customerBase = z.object({
  customerType: z.enum(["INDIVIDUAL", "COMPANY"]),
  firstName: z.string().trim().max(80).optional().default(""),
  lastName: z.string().trim().max(80).optional().default(""),
  companyName: z.string().trim().max(160).optional().default(""),
  nameAr: z.string().trim().max(160).optional().default(""),
  nameEn: z.string().trim().max(160).optional().default(""),
  primaryPhone: phoneSchema,
  secondaryPhone: z.union([phoneSchema, z.literal("")]).optional(),
  whatsapp: z.union([phoneSchema, z.literal("")]).optional(),
  email: z.union([z.string().trim().toLowerCase().email().max(160), z.literal("")]).optional(),
  address: z.string().trim().max(400).optional().default(""),
  source: z.string().trim().max(60).optional().default(""),
  notes: z.string().trim().max(2000).optional().default(""),
  externalWhatsappId: z.string().trim().max(60).optional(),
  externalFacebookId: z.string().trim().max(60).optional(),
});

export const createCustomerSchema = customerBase.superRefine((v, ctx) => {
  if (v.customerType === "INDIVIDUAL" && (!v.firstName || !v.lastName)) {
    ctx.addIssue({ code: "custom", path: ["firstName"], message: "Individual customers require a first and last name" });
  }
  if (v.customerType === "COMPANY" && !v.companyName && !v.nameEn) {
    ctx.addIssue({ code: "custom", path: ["companyName"], message: "Company customers require a company or English name" });
  }
});

export const updateCustomerSchema = customerBase.partial().superRefine((v, ctx) => {
  if (v.customerType === "INDIVIDUAL" && (v.firstName === "" || v.lastName === "")) {
    ctx.addIssue({ code: "custom", path: ["firstName"], message: "Individual customers require a first and last name" });
  }
  if (v.customerType === "COMPANY" && v.companyName === "" && v.nameEn === "") {
    ctx.addIssue({ code: "custom", path: ["companyName"], message: "Company customers require a company or English name" });
  }
});

/** Human display name, computed - never stored (avoids duplicated data). */
export function customerDisplayName(c: {
  customerType: "INDIVIDUAL" | "COMPANY";
  firstName?: string | null;
  lastName?: string | null;
  companyName?: string | null;
  nameEn?: string | null;
}): string {
  if (c.customerType === "INDIVIDUAL") {
    const n = [c.firstName, c.lastName].filter(Boolean).join(" ").trim();
    return n || c.nameEn || c.companyName || "";
  }
  return c.companyName || c.nameEn || [c.firstName, c.lastName].filter(Boolean).join(" ");
}

export function toPublicCustomer<T extends Parameters<typeof customerDisplayName>[0]>(c: T) {
  return { ...c, displayName: customerDisplayName(c) };
}

export default async function customerRoutes(app: FastifyInstance) {
  // ---------------- List: search / filter / paginate / sort ----------------
  app.get("/", { preHandler: [app.requirePermission("customers.read")] }, async (req): Promise<Page<unknown>> => {
    const q = customerListQuery.parse(req.query);
    const where: Prisma.CustomerWhereInput = {
      tenantId: req.user!.tenantId,
      ...(q.customerType ? { customerType: q.customerType } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.source ? { source: { equals: q.source, mode: "insensitive" } } : {}),
      ...(q.q
        ? {
            OR: [
              { code: { contains: q.q, mode: "insensitive" } },
              { firstName: { contains: q.q, mode: "insensitive" } },
              { lastName: { contains: q.q, mode: "insensitive" } },
              { companyName: { contains: q.q, mode: "insensitive" } },
              { nameEn: { contains: q.q, mode: "insensitive" } },
              { nameAr: { contains: q.q } },
              { email: { contains: q.q, mode: "insensitive" } },
              { primaryPhone: { contains: q.q, mode: "insensitive" } },
              { primaryPhoneNormalized: { equals: normalizePhone(q.q) ?? "__none__" } },
            ],
          }
        : {}),
    };
    const [total, items] = await Promise.all([
      app.prisma.customer.count({ where }),
      app.prisma.customer.findMany({
        where,
        include: { properties: { select: { id: true } } },
        orderBy: buildOrderBy(q, SORTABLE),
        ...pageWindow(q),
      }),
    ]);
    return {
      items: items.map((c) => ({ ...toPublicCustomer(c), propertyCount: c.properties.length })),
      total,
      page: q.page,
      limit: q.limit,
    };
  });

  // ---------------- Duplicate warning ----------------
  // Phones are not unique: this endpoint only WARNS. The caller decides.
  app.get("/duplicates", { preHandler: [app.requirePermission("customers.read")] }, async (req) => {
    const q = z
      .object({ phone: z.string().trim().max(30).optional(), email: z.string().trim().max(160).optional() })
      .parse(req.query);
    if (!q.phone && !q.email) throw new AppError(400, "MISSING_CRITERIA", "Provide a phone or email to check");
    const tenantId = req.user!.tenantId;
    const norm = normalizePhone(q.phone);
    const or: Prisma.CustomerWhereInput[] = [];
    if (norm) {
      or.push({ primaryPhoneNormalized: norm }, { secondaryPhoneNormalized: norm }, { whatsappNormalized: norm });
    }
    if (q.email) or.push({ email: q.email.toLowerCase() });
    const matches = await app.prisma.customer.findMany({
      where: { tenantId, status: "ACTIVE", OR: or },
      take: 10,
      orderBy: { createdAt: "desc" },
    });
    return {
      duplicates: matches.map((m) => ({
        id: m.id,
        code: m.code,
        displayName: customerDisplayName(m),
        customerType: m.customerType,
        primaryPhone: m.primaryPhone,
        email: m.email,
        status: m.status,
      })),
    };
  });

  // ---------------- Get one (with properties) ----------------
  app.get<{ Params: { id: string } }>("/:id", { preHandler: [app.requirePermission("customers.read")] }, async (req) => {
    const c = await app.prisma.customer.findFirst({
      where: { id: req.params.id, tenantId: req.user!.tenantId },
      include: { properties: { orderBy: { createdAt: "desc" } } },
    });
    if (!c) throw new AppError(404, "NOT_FOUND", "Customer not found");
    return { ...toPublicCustomer(c), properties: c.properties };
  });

  // ---------------- Create (auto numbering) ----------------
  app.post("/", { preHandler: [app.requirePermission("customers.create")] }, async (req, reply) => {
    const body = parseBody(createCustomerSchema, req.body);
    const tenantId = req.user!.tenantId;

    const customer = await app.prisma.$transaction(async (tx) => {
      const code = await allocateDocumentNumber(app, tenantId, "CUSTOMER");
      return tx.customer.create({
        data: {
          tenantId,
          code,
          customerType: body.customerType,
          firstName: body.firstName || null,
          lastName: body.lastName || null,
          companyName: body.companyName || null,
          nameAr: body.nameAr || null,
          nameEn: body.nameEn || null,
          email: body.email || null,
          address: body.address || null,
          source: body.source || null,
          notes: body.notes || null,
          externalWhatsappId: body.externalWhatsappId || null,
          externalFacebookId: body.externalFacebookId || null,
          createdBy: req.user!.id,
          updatedBy: req.user!.id,
          primaryPhone: body.primaryPhone,
          primaryPhoneNormalized: normalizePhone(body.primaryPhone),
          secondaryPhone: body.secondaryPhone || null,
          secondaryPhoneNormalized: normalizePhone(body.secondaryPhone),
          whatsapp: body.whatsapp || null,
          whatsappNormalized: normalizePhone(body.whatsapp),
        },
      });
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "customers",
      action: "CUSTOMER_CREATED",
      entityType: "Customer",
      entityId: customer.id,
      after: { code: customer.code, customerType: customer.customerType, displayName: customerDisplayName(customer) },
      ...requestMeta(req),
    });

    reply.status(201);
    return toPublicCustomer(customer);
  });

  // ---------------- Update ----------------
  app.patch<{ Params: { id: string } }>("/:id", { preHandler: [app.requirePermission("customers.update")] }, async (req) => {
    const body = parseBody(updateCustomerSchema, req.body);
    const tenantId = req.user!.tenantId;
    const before = await app.prisma.customer.findFirst({ where: { id: req.params.id, tenantId } });
    if (!before) throw new AppError(404, "NOT_FOUND", "Customer not found");
    if (before.status === "ARCHIVED") {
      throw new AppError(409, "CUSTOMER_ARCHIVED", "Archived customers cannot be edited - restore the customer first");
    }

    const data: Prisma.CustomerUpdateInput = {
      updatedBy: req.user!.id,
      ...(body.customerType !== undefined ? { customerType: body.customerType } : {}),
      ...(body.firstName !== undefined ? { firstName: body.firstName || null } : {}),
      ...(body.lastName !== undefined ? { lastName: body.lastName || null } : {}),
      ...(body.companyName !== undefined ? { companyName: body.companyName || null } : {}),
      ...(body.nameAr !== undefined ? { nameAr: body.nameAr || null } : {}),
      ...(body.nameEn !== undefined ? { nameEn: body.nameEn || null } : {}),
      ...(body.email !== undefined ? { email: body.email || null } : {}),
      ...(body.address !== undefined ? { address: body.address || null } : {}),
      ...(body.source !== undefined ? { source: body.source || null } : {}),
      ...(body.notes !== undefined ? { notes: body.notes || null } : {}),
      ...(body.externalWhatsappId !== undefined ? { externalWhatsappId: body.externalWhatsappId || null } : {}),
      ...(body.externalFacebookId !== undefined ? { externalFacebookId: body.externalFacebookId || null } : {}),
      ...(body.primaryPhone !== undefined
        ? {
            primaryPhone: body.primaryPhone,
            primaryPhoneNormalized: normalizePhone(body.primaryPhone),
          }
        : {}),
      ...(body.secondaryPhone !== undefined
        ? { secondaryPhone: body.secondaryPhone || null, secondaryPhoneNormalized: normalizePhone(body.secondaryPhone) }
        : {}),
      ...(body.whatsapp !== undefined
        ? { whatsapp: body.whatsapp || null, whatsappNormalized: normalizePhone(body.whatsapp) }
        : {}),
    };

    const customer = await app.prisma.customer.update({ where: { id: before.id }, data });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "customers",
      action: "CUSTOMER_UPDATED",
      entityType: "Customer",
      entityId: customer.id,
      before: {
        displayName: customerDisplayName(before),
        primaryPhone: before.primaryPhone,
        email: before.email,
        customerType: before.customerType,
      },
      after: {
        displayName: customerDisplayName(customer),
        primaryPhone: customer.primaryPhone,
        email: customer.email,
        customerType: customer.customerType,
      },
      ...requestMeta(req),
    });

    return toPublicCustomer(customer);
  });

  // ---------------- Archive / restore ----------------
  async function setArchived(req: FastifyRequest<{ Params: { id: string } }>, archived: boolean) {
    const tenantId = req.user!.tenantId;
    const before = await app.prisma.customer.findFirst({ where: { id: req.params.id, tenantId } });
    if (!before) throw new AppError(404, "NOT_FOUND", "Customer not found");
    const customer = await app.prisma.customer.update({
      where: { id: before.id },
      data: { status: archived ? "ARCHIVED" : "ACTIVE", updatedBy: req.user!.id },
    });
    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "customers",
      action: archived ? "CUSTOMER_ARCHIVED" : "CUSTOMER_RESTORED",
      entityType: "Customer",
      entityId: customer.id,
      before: { status: before.status },
      after: { status: customer.status },
      ...requestMeta(req),
    });
    return toPublicCustomer(customer);
  }

  app.post<{ Params: { id: string } }>("/:id/archive", { preHandler: [app.requirePermission("customers.archive")] }, async (req) => setArchived(req, true));
  app.post<{ Params: { id: string } }>("/:id/restore", { preHandler: [app.requirePermission("customers.archive")] }, async (req) => setArchived(req, false));
}
