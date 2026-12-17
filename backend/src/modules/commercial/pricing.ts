// ============================================================
// /api/pricing - PART 04 Module A (Service Price List) + Module B
// (Pricing Rules) + shared commercial read endpoints.
//
// Module A:
//  - GET    /prices            list price rows (filters + history)
//  - POST   /prices            publish a price period [pricing.manage]
//  - POST   /prices/:id/close  close the current period [pricing.manage]
//  - GET    /prices/resolve    snapshot for the quotation form [pricing.view]
//  - GET    /price-list        the published list (print view data)
//  - GET    /price-list/print  customer-safe printable payload [quotations.export]
//
// Module B:
//  - GET    /rules             list [pricing.view]
//  - POST   /rules             create [pricing.rules.manage]
//  - PATCH  /rules/:id         edit (effective window only) [pricing.rules.manage]
//  - POST   /rules/:id/status  enable/disable [pricing.rules.manage]
//  - POST   /rules/evaluate    preview endpoint used by the quotation
//                              form to show the customer price before
//                              saving [pricing.view]
//
// Prices are BLANKS to be filled by the owner (Gouna plan §4): no
// invented prices are ever seeded; the empty state is explicit.
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { listQuerySchema, buildOrderBy, pageWindow, parseBody } from "../../services/list-query.js";
import { getCurrencySettings, getPricingSettings, getLocalizationSettings } from "../../services/settings.js";
import type { Page } from "../../types.js";
import { dec, jsonSafe, roundMoney } from "./money.js";
import { localCalendar } from "./rules-engine.js";
import { priceLockKey, lockTenantKey, resolveServicePrice } from "./shared.js";

const PRICE_TYPES = ["FIXED", "RANGE", "ON_INSPECTION", "NOT_PRICED"] as const;
const RULE_TYPES = ["PRIORITY_SURCHARGE", "TIME_WINDOW_SURCHARGE", "CATEGORY_MULTIPLIER", "CUSTOMER_SURCHARGE"] as const;

const priceCreateSchema = z
  .object({
    serviceId: z.string().min(1),
    priceType: z.enum(PRICE_TYPES),
    basePrice: z.string().regex(/^\d+(\.\d{1,2})?$/, "Amount must be a non-negative decimal string").optional(),
    minPrice: z.string().regex(/^\d+(\.\d{1,2})?$/, "Amount must be a non-negative decimal string").optional(),
    maxPrice: z.string().regex(/^\d+(\.\d{1,2})?$/, "Amount must be a non-negative decimal string").optional(),
    currency: z.string().length(3).default("EGP"),
    warrantyDays: z.number().int().min(0).max(3650).optional(),
    includesVat: z.boolean().default(false),
    notes: z.string().trim().max(2000).optional().default(""),
    effectiveFrom: z.coerce.date().optional(),
    /** EDIT semantics (§5): the ACTIVE period being replaced. That row
     * is closed (effectiveTo = new effectiveFrom) and this row is
     * inserted in ONE transaction - past-dated rows are never updated
     * in place. Omit it when publishing a brand-new price; an active
     * period covering effectiveFrom then blocks the insert (overlap). */
    supersedesPriceId: z.string().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.priceType === "FIXED" && !v.basePrice) {
      ctx.addIssue({ code: "custom", path: ["basePrice"], message: "FIXED prices require basePrice" });
    }
    if (v.priceType === "RANGE" && (!v.minPrice || !v.maxPrice)) {
      ctx.addIssue({ code: "custom", path: ["minPrice"], message: "RANGE prices require minPrice and maxPrice" });
    }
    if (v.minPrice && v.maxPrice && dec(v.minPrice).greaterThan(dec(v.maxPrice))) {
      ctx.addIssue({ code: "custom", path: ["maxPrice"], message: "minPrice must be less than or equal to maxPrice" });
    }
  });

const ruleConditionSchema = z
  .object({
    priorities: z.array(z.enum(["LOW", "NORMAL", "HIGH", "URGENT", "EMERGENCY"])).max(5).optional(),
    dayOfWeek: z.array(z.number().int().min(1).max(7)).max(7).optional(),
    timeFrom: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
    timeTo: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
    holidayOnly: z.boolean().optional(),
    categoryIds: z.array(z.string()).max(50).optional(),
    compoundIds: z.array(z.string()).max(50).optional(),
    customerIds: z.array(z.string()).max(50).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, "A rule condition must contain at least one clause");

const ruleCreateSchema = z
  .object({
    code: z.string().trim().min(2).max(40).regex(/^[A-Z0-9_]+$/, "Use UPPER_SNAKE_CASE"),
    nameEn: z.string().trim().min(1).max(120),
    nameAr: z.string().trim().max(120).optional().default(""),
    type: z.enum(RULE_TYPES),
    condition: ruleConditionSchema,
    adjustmentType: z.enum(["PERCENT", "FIXED"]).default("PERCENT"),
    value: z.string().regex(/^\d+(\.\d{1,2})?$/, "Value must be a non-negative decimal string"),
    appliesTo: z.enum(["SERVICE_TOTAL", "PARTS", "LINE"]).default("SERVICE_TOTAL"),
    stacking: z.enum(["SUM", "MAX"]).default("SUM"),
    capPercent: z.number().min(0).max(1000).optional(),
    effectiveFrom: z.coerce.date().optional(),
    effectiveTo: z.coerce.date().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.adjustmentType === "PERCENT" && dec(v.value).greaterThan(dec("1000"))) {
      ctx.addIssue({ code: "custom", path: ["value"], message: "Percent values are limited to 1000" });
    }
    if (v.effectiveFrom && v.effectiveTo && v.effectiveTo <= v.effectiveFrom) {
      ctx.addIssue({ code: "custom", path: ["effectiveTo"], message: "effectiveTo must be after effectiveFrom" });
    }
  });

const ruleUpdateSchema = z.object({
  nameEn: z.string().trim().min(1).max(120).optional(),
  nameAr: z.string().trim().max(120).optional(),
  condition: ruleConditionSchema.optional(),
  adjustmentType: z.enum(["PERCENT", "FIXED"]).optional(),
  value: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(),
  appliesTo: z.enum(["SERVICE_TOTAL", "PARTS", "LINE"]).optional(),
  stacking: z.enum(["SUM", "MAX"]).optional(),
  capPercent: z.number().min(0).max(1000).optional(),
  effectiveTo: z.union([z.coerce.date(), z.literal("")]).optional(),
});

export default async function pricingRoutes(app: FastifyInstance) {
  // ================= Module A: price list =================

  app.get("/prices", { preHandler: [app.requirePermission("pricing.view")] }, async (req): Promise<Page<unknown>> => {
    const q = listQuerySchema.extend({
      serviceId: z.string().optional(),
      categoryId: z.string().optional(),
      status: z.enum(["ACTIVE", "INACTIVE"]).optional(),
      q: z.string().trim().max(120).optional(),
    }).parse(req.query);
    const tenantId = req.user!.tenantId;
    const where = {
      tenantId,
      ...(q.serviceId ? { serviceId: q.serviceId } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.categoryId ? { service: { categoryId: q.categoryId } } : {}),
      ...(q.q ? { service: { OR: [{ code: { contains: q.q, mode: "insensitive" as const } }, { nameEn: { contains: q.q, mode: "insensitive" as const } }, { nameAr: { contains: q.q } }] } } : {}),
    };
    const [total, items] = await Promise.all([
      app.prisma.servicePrice.count({ where }),
      app.prisma.servicePrice.findMany({
        where,
        include: { service: { select: { id: true, code: true, nameEn: true, nameAr: true, categoryId: true, category: { select: { id: true, nameEn: true, nameAr: true } } } } },
        orderBy: { effectiveFrom: "desc" },
        ...pageWindow(q),
      }),
    ]);
    return { items, total, page: q.page, limit: q.limit };
  });

  app.post("/prices", { preHandler: [app.requirePermission("pricing.manage")] }, async (req, reply) => {
    const body = parseBody(priceCreateSchema, req.body);
    const tenantId = req.user!.tenantId;

    const service = await app.prisma.service.findFirst({ where: { id: body.serviceId, tenantId } });
    if (!service) throw new AppError(400, "INVALID_REFERENCE", "Service does not exist in this tenant");

    const currencies = await getCurrencySettings(app, tenantId);
    if (!currencies.enabledCurrencies.includes(body.currency)) {
      throw new AppError(400, "CURRENCY_NOT_ENABLED", `Currency ${body.currency} is not in currency.enabledCurrencies`);
    }

    const effectiveFrom = body.effectiveFrom ?? new Date();

    const created = await app.prisma.$transaction(async (tx) => {
      // D2: overlap prevention - advisory lock + re-check inside the
      // transaction; only ACTIVE periods conflict. An EDIT names the
      // period it supersedes: that row (and only that row) is closed
      // at the new effectiveFrom in the same transaction. Two racing
      // edits naming the same period serialize here - the second one
      // finds the period already closed and loses (exactly one wins).
      await lockTenantKey(tx, priceLockKey(tenantId, body.serviceId));
      const covering = await tx.servicePrice.findFirst({
        where: {
          tenantId,
          serviceId: body.serviceId,
          status: "ACTIVE",
          effectiveFrom: { lte: effectiveFrom },
          OR: [{ effectiveTo: null }, { effectiveTo: { gt: effectiveFrom } }],
        },
        orderBy: { effectiveFrom: "desc" },
      });
      if (covering) {
        if (!body.supersedesPriceId || body.supersedesPriceId !== covering.id) {
          throw new AppError(409, "PRICE_PERIOD_OVERLAP", `An active price period (${covering.id}) already covers ${effectiveFrom.toISOString()} - supersede it explicitly or close it first`);
        }
        await tx.servicePrice.update({
          where: { id: covering.id },
          data: { effectiveTo: effectiveFrom, status: "INACTIVE", updatedBy: req.user!.id },
        });
      } else if (body.supersedesPriceId) {
        const named = await tx.servicePrice.findFirst({ where: { id: body.supersedesPriceId, tenantId } });
        if (!named) throw new AppError(400, "INVALID_REFERENCE", "The superseded price record does not exist");
        throw new AppError(409, "PERIOD_ALREADY_CLOSED", "The named price period is no longer active - reload the price list");
      }
      return tx.servicePrice.create({
        data: {
          tenantId,
          serviceId: body.serviceId,
          priceType: body.priceType,
          basePrice: body.basePrice ?? null,
          minPrice: body.minPrice ?? null,
          maxPrice: body.maxPrice ?? null,
          currency: body.currency,
          warrantyDays: body.warrantyDays ?? null,
          includesVat: body.includesVat,
          notes: body.notes || null,
          status: "ACTIVE",
          effectiveFrom,
          createdBy: req.user!.id,
          updatedBy: req.user!.id,
        },
      });
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "pricing",
      action: "PRICE_CREATED",
      entityType: "ServicePrice",
      entityId: created.id,
      after: { serviceId: body.serviceId, priceType: created.priceType, basePrice: created.basePrice?.toString() ?? null, minPrice: created.minPrice?.toString() ?? null, maxPrice: created.maxPrice?.toString() ?? null, effectiveFrom: created.effectiveFrom, supersededPriceId: body.supersedesPriceId ?? null },
      ...requestMeta(req),
    });

    // §5: "audit both actions" - the closure of the superseded period
    // gets its own immutable audit row.
    if (body.supersedesPriceId) {
      await writeAudit(app, {
        tenantId,
        userId: req.user!.id,
        module: "pricing",
        action: "PRICE_PERIOD_CLOSED",
        entityType: "ServicePrice",
        entityId: body.supersedesPriceId,
        before: { status: "ACTIVE", effectiveTo: null },
        after: { status: "INACTIVE", effectiveTo: effectiveFrom.toISOString(), closedBy: "superseded by " + created.id },
        ...requestMeta(req),
      });
    }

    reply.status(201);
    return created;
  });

  app.post<{ Params: { id: string } }>("/prices/:id/close", { preHandler: [app.requirePermission("pricing.manage")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const before = await app.prisma.servicePrice.findFirst({ where: { id: req.params.id, tenantId } });
    if (!before) throw new AppError(404, "NOT_FOUND", "Price record not found");
    if (before.effectiveTo) throw new AppError(409, "PERIOD_ALREADY_CLOSED", "This price period is already closed");

    const closed = await app.prisma.$transaction(async (tx) => {
      await lockTenantKey(tx, priceLockKey(tenantId, before.serviceId));
      return tx.servicePrice.update({
        where: { id: before.id },
        data: { effectiveTo: new Date(), status: "INACTIVE", updatedBy: req.user!.id },
      });
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "pricing",
      action: "PRICE_PERIOD_CLOSED",
      entityType: "ServicePrice",
      entityId: closed.id,
      before: { effectiveTo: null, status: before.status },
      after: { effectiveTo: closed.effectiveTo, status: closed.status },
      ...requestMeta(req),
    });
    return closed;
  });

  // ---- price resolution snapshot (quotation form) ----
  app.get("/prices/resolve", { preHandler: [app.requirePermission("pricing.view")] }, async (req) => {
    const q = z
      .object({
        serviceId: z.string().min(1),
        priority: z.enum(["LOW", "NORMAL", "HIGH", "URGENT", "EMERGENCY"]).default("NORMAL"),
        scheduledFor: z.union([z.coerce.date(), z.literal("")]).optional(),
        technicianFinalPrice: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(),
      })
      .parse(req.query);
    const resolved = await resolveServicePrice(app.prisma, req.user!.tenantId, q.serviceId, {
      priority: q.priority,
      scheduledFor: q.scheduledFor ? new Date(q.scheduledFor) : null,
      technicianFinalPrice: q.technicianFinalPrice ?? null,
    });
    return { snapshot: jsonSafe(resolved.snapshot as unknown as Record<string, unknown>) };
  });

  // ---- published price list (list view for the UI) ----
  app.get("/price-list", { preHandler: [app.requirePermission("pricing.view")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const now = new Date();
    const rows = await app.prisma.service.findMany({
      where: { tenantId, status: "ACTIVE" },
      include: {
        category: { select: { id: true, code: true, nameEn: true, nameAr: true } },
        prices: {
          where: { status: "ACTIVE", effectiveFrom: { lte: now }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] },
          orderBy: { effectiveFrom: "desc" },
          take: 1,
        },
      },
      orderBy: [{ category: { sortOrder: "asc" } }, { nameEn: "asc" }],
    });
    const items = rows.map((s) => {
      const price = s.prices[0] ?? null;
      return {
        service: { id: s.id, code: s.code, nameEn: s.nameEn, nameAr: s.nameAr },
        category: s.category,
        price: price
          ? {
              id: price.id,
              priceType: price.priceType,
              basePrice: price.basePrice?.toString() ?? null,
              minPrice: price.minPrice?.toString() ?? null,
              maxPrice: price.maxPrice?.toString() ?? null,
              currency: price.currency,
              warrantyDays: price.warrantyDays,
              includesVat: price.includesVat,
            }
          : null, // explicit "not configured" state (PART 04 §4)
      };
    });
    return { items };
  });

  // ---- printable price list (AR/EN, company branding) ----
  app.get("/price-list/print", { preHandler: [app.requirePermission("quotations.export")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const companyRaw = await app.prisma.setting.findMany({ where: { tenantId, module: "company" } });
    const company: Record<string, unknown> = {};
    for (const row of companyRaw) company[row.key] = row.value;
    const now = new Date();
    const rows = await app.prisma.service.findMany({
      where: { tenantId, status: "ACTIVE" },
      include: {
        category: { select: { nameEn: true, nameAr: true, sortOrder: true } },
        prices: {
          where: { status: "ACTIVE", effectiveFrom: { lte: now }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] },
          orderBy: { effectiveFrom: "desc" },
          take: 1,
        },
      },
      orderBy: [{ category: { sortOrder: "asc" } }, { nameEn: "asc" }],
    });
    const grouped = new Map<string, { nameEn: string; nameAr: string | null; services: unknown[] }>();
    for (const s of rows) {
      const key = `${s.category.sortOrder}:${s.category.nameEn}`;
      const bucket = grouped.get(key) ?? { nameEn: s.category.nameEn, nameAr: s.category.nameAr, services: [] as unknown[] };
      const p = s.prices[0] ?? null;
      bucket.services.push({
        nameEn: s.nameEn,
        nameAr: s.nameAr,
        priceType: p?.priceType ?? "NOT_PRICED",
        basePrice: p?.basePrice?.toString() ?? null,
        minPrice: p?.minPrice?.toString() ?? null,
        maxPrice: p?.maxPrice?.toString() ?? null,
        currency: p?.currency ?? "EGP",
        warrantyDays: p?.warrantyDays ?? null,
      });
      grouped.set(key, bucket);
    }
    return {
      company: { nameEn: company.companyName ?? "", nameAr: company.companyNameAr ?? "", phone: company.phone ?? "" },
      generatedAt: new Date().toISOString(),
      categories: [...grouped.values()],
    };
  });

  // ================= Module B: pricing rules =================

  app.get("/rules", { preHandler: [app.requirePermission("pricing.view")] }, async (req): Promise<Page<unknown>> => {
    const q = listQuerySchema.extend({
      type: z.enum(RULE_TYPES).optional(),
      status: z.enum(["ACTIVE", "INACTIVE"]).optional(),
    }).parse(req.query);
    const where = {
      tenantId: req.user!.tenantId,
      ...(q.type ? { type: q.type } : {}),
      ...(q.status ? { status: q.status } : {}),
    };
    const [total, items] = await Promise.all([
      app.prisma.pricingRule.count({ where }),
      app.prisma.pricingRule.findMany({
        where,
        orderBy: buildOrderBy(q, { code: "code", createdAt: "createdAt" }),
        ...pageWindow(q),
      }),
    ]);
    return { items, total, page: q.page, limit: q.limit };
  });

  app.post("/rules", { preHandler: [app.requirePermission("pricing.rules.manage")] }, async (req, reply) => {
    const body = parseBody(ruleCreateSchema, req.body);
    const tenantId = req.user!.tenantId;
    const existingCode = await app.prisma.pricingRule.findFirst({ where: { tenantId, code: body.code } });
    if (existingCode) throw new AppError(409, "DUPLICATE", "A rule with this code already exists");

    const created = await app.prisma.pricingRule.create({
      data: {
        tenantId,
        code: body.code,
        nameEn: body.nameEn,
        nameAr: body.nameAr || null,
        type: body.type,
        condition: body.condition,
        adjustmentType: body.adjustmentType,
        value: body.value,
        appliesTo: body.appliesTo,
        stacking: body.stacking,
        capPercent: body.capPercent ?? null,
        status: "ACTIVE",
        effectiveFrom: body.effectiveFrom ?? new Date(),
        effectiveTo: body.effectiveTo ?? null,
        createdBy: req.user!.id,
        updatedBy: req.user!.id,
      },
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "pricing",
      action: "RULE_CREATED",
      entityType: "PricingRule",
      entityId: created.id,
      after: { code: created.code, type: created.type, value: created.value.toString(), condition: created.condition },
      ...requestMeta(req),
    });

    reply.status(201);
    return created;
  });

  app.patch<{ Params: { id: string } }>("/rules/:id", { preHandler: [app.requirePermission("pricing.rules.manage")] }, async (req) => {
    const body = parseBody(ruleUpdateSchema, req.body);
    const tenantId = req.user!.tenantId;
    const before = await app.prisma.pricingRule.findFirst({ where: { id: req.params.id, tenantId } });
    if (!before) throw new AppError(404, "NOT_FOUND", "Pricing rule not found");

    const updated = await app.prisma.pricingRule.update({
      where: { id: before.id },
      data: {
        updatedBy: req.user!.id,
        ...(body.nameEn !== undefined ? { nameEn: body.nameEn } : {}),
        ...(body.nameAr !== undefined ? { nameAr: body.nameAr || null } : {}),
        ...(body.condition !== undefined ? { condition: body.condition } : {}),
        ...(body.adjustmentType !== undefined ? { adjustmentType: body.adjustmentType } : {}),
        ...(body.value !== undefined ? { value: body.value } : {}),
        ...(body.appliesTo !== undefined ? { appliesTo: body.appliesTo } : {}),
        ...(body.stacking !== undefined ? { stacking: body.stacking } : {}),
        ...(body.capPercent !== undefined ? { capPercent: body.capPercent ?? null } : {}),
        ...(body.effectiveTo !== undefined ? { effectiveTo: body.effectiveTo ? new Date(body.effectiveTo) : null } : {}),
      },
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "pricing",
      action: "RULE_UPDATED",
      entityType: "PricingRule",
      entityId: updated.id,
      before: { nameEn: before.nameEn, value: before.value.toString(), condition: before.condition },
      after: { nameEn: updated.nameEn, value: updated.value.toString(), condition: updated.condition },
      ...requestMeta(req),
    });
    return updated;
  });

  app.post<{ Params: { id: string } }>("/rules/:id/status", { preHandler: [app.requirePermission("pricing.rules.manage")] }, async (req) => {
    const body = parseBody(z.object({ status: z.enum(["ACTIVE", "INACTIVE"]) }), req.body);
    const tenantId = req.user!.tenantId;
    const before = await app.prisma.pricingRule.findFirst({ where: { id: req.params.id, tenantId } });
    if (!before) throw new AppError(404, "NOT_FOUND", "Pricing rule not found");
    if (before.status === body.status) throw new AppError(409, "NO_CHANGE", `The rule is already ${body.status}`);

    const updated = await app.prisma.pricingRule.update({ where: { id: before.id }, data: { status: body.status, updatedBy: req.user!.id } });
    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "pricing",
      action: body.status === "ACTIVE" ? "RULE_ENABLED" : "RULE_DISABLED",
      entityType: "PricingRule",
      entityId: updated.id,
      before: { status: before.status },
      after: { status: updated.status },
      ...requestMeta(req),
    });
    return updated;
  });

  // ---- evaluation preview (quotation form shows the price before saving) ----
  app.post("/rules/evaluate", { preHandler: [app.requirePermission("pricing.view")] }, async (req) => {
    const body = parseBody(
      z.object({
        serviceId: z.string().min(1),
        priority: z.enum(["LOW", "NORMAL", "HIGH", "URGENT", "EMERGENCY"]).default("NORMAL"),
        scheduledFor: z.union([z.coerce.date(), z.literal("")]).optional(),
        technicianFinalPrice: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(),
        quantity: z.string().regex(/^\d+(\.\d{1,3})?$/).default("1"),
      }),
      req.body
    );
    const tenantId = req.user!.tenantId;
    const resolved = await resolveServicePrice(app.prisma, tenantId, body.serviceId, {
      priority: body.priority,
      scheduledFor: body.scheduledFor ? new Date(body.scheduledFor) : null,
      technicianFinalPrice: body.technicianFinalPrice ?? null,
    });
    const qty = dec(body.quantity);
    const total = roundMoney(resolved.unitPrice.times(qty));
    return {
      snapshot: jsonSafe(resolved.snapshot as unknown as Record<string, unknown>),
      quantity: qty.toString(),
      lineTotal: total.toString(),
    };
  });

  // ---- the settings-derived surcharge defaults (transparent to the UI) ----
  app.get("/surcharges/defaults", { preHandler: [app.requirePermission("pricing.view")] }, async (req) => {
    const pricing = await getPricingSettings(app, req.user!.tenantId);
    const tz = await getLocalizationSettings(app, req.user!.tenantId);
    const cal = localCalendar(new Date(), tz.timezone);
    return { defaults: pricing.surcharges, today: cal.date };
  });
}
