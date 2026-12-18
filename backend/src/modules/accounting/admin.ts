// ============================================================
// PART 05 - Modules G/H support: event queue, posting rules,
// exchange rates, cost centers + the accounting dashboard.
//
//  GET  /api/accounting/events?status=          unposted / pending-policy /
//                                              failed queue
//  POST /api/accounting/events/:id/retry        retry a FAILED event
//  GET  /api/accounting/posting-rules          rule list + statuses
//  PATCH /api/accounting/posting-rules/:id     change status (audited;
//                                              templates are config
//                                              through the DB, not the API)
//  GET/POST /api/accounting/exchange-rates     manual FX table (Q10)
//  GET  /api/accounting/cost-centers            cost centers + links
//  GET  /api/accounting/dashboard               PART 05 §8-H dashboard
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { listQuerySchema, buildOrderBy, pageWindow, parseBody } from "../../services/list-query.js";
import { getModuleSettings, setModuleSettings } from "../../services/settings.js";
import { D, roundMoney } from "../commercial/money.js";
import { processEvent } from "./engine.js";
import "./handlers.js";

export default async function accountingAdminRoutes(app: FastifyInstance) {
  // ---------------- Event queue ----------------
  app.get("/events", { preHandler: [app.requirePermission("accounting.dashboard.view")] }, async (req) => {
    const q = listQuerySchema
      .extend({ status: z.enum(["PENDING", "POSTED", "SKIPPED_BY_RULE", "PENDING_POLICY", "FAILED"]).optional(), eventType: z.string().max(60).optional() })
      .parse(req.query);
    const where = {
      tenantId: req.user!.tenantId,
      ...(q.status ? { status: q.status } : {}),
      ...(q.eventType ? { eventType: q.eventType } : {}),
    };
    const [total, items, counts] = await Promise.all([
      app.prisma.accountingEvent.count({ where }),
      app.prisma.accountingEvent.findMany({
        where,
        orderBy: buildOrderBy(q, { createdAt: "createdAt" }),
        ...pageWindow(q),
        include: { journalEntry: { select: { id: true, entryNumber: true, status: true } } },
      }),
      app.prisma.accountingEvent.groupBy({ by: ["status"], where: { tenantId: req.user!.tenantId }, _count: { _all: true } }),
    ]);
    return {
      total,
      page: q.page,
      limit: q.limit,
      counts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])),
      items: items.map((e) => ({ ...e, attempts: e.attempts })),
    };
  });

  app.post<{ Params: { id: string } }>("/events/:id/retry", { preHandler: [app.requirePermission("accounting.journal.post")] }, async (req) => {
    const event = await app.prisma.accountingEvent.findFirst({ where: { id: req.params.id, tenantId: req.user!.tenantId } });
    if (!event) throw new AppError(404, "NOT_FOUND", "Accounting event not found");
    if (event.status === "POSTED" || event.status === "SKIPPED_BY_RULE") {
      throw new AppError(409, "NOT_RETRYABLE", `The event is already ${event.status}`);
    }
    await processEvent(app, req.user!.tenantId, event.id);
    const after = await app.prisma.accountingEvent.findUnique({ where: { id: event.id } });
    await writeAudit(app, {
      tenantId: req.user!.tenantId,
      userId: req.user!.id,
      module: "accounting",
      action: "EVENT_RETRIED",
      entityType: "AccountingEvent",
      entityId: event.id,
      before: { status: event.status },
      after: { status: after?.status ?? null, lastError: after?.lastError ?? null },
      ...requestMeta(req),
    });
    return { id: event.id, status: after?.status, lastError: after?.lastError, journalEntryId: after?.journalEntryId };
  });

  // ---------------- Posting rules ----------------
  app.get("/posting-rules", { preHandler: [app.requirePermission("accounting.settings.manage")] }, async (req) => {
    const rules = await app.prisma.postingRule.findMany({
      where: { tenantId: req.user!.tenantId },
      orderBy: { code: "asc" },
    });
    return rules;
  });

  app.patch<{ Params: { id: string } }>("/posting-rules/:id", { preHandler: [app.requirePermission("accounting.settings.manage")] }, async (req) => {
    const body = parseBody(
      z.object({
        status: z.enum(["ACTIVE", "DISABLED", "PENDING_POLICY"]),
        reason: z.string().trim().min(5).max(500),
      }),
      req.body
    );
    const tenantId = req.user!.tenantId;
    const rule = await app.prisma.postingRule.findFirst({ where: { id: req.params.id, tenantId } });
    if (!rule) throw new AppError(404, "NOT_FOUND", "Posting rule not found");
    if (rule.status === body.status) throw new AppError(409, "NO_CHANGE", `The rule is already ${body.status}`);

    const updated = await app.prisma.postingRule.update({ where: { id: rule.id }, data: { status: body.status, updatedBy: req.user!.id } });
    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "accounting",
      action: "POSTING_RULE_STATUS_CHANGED",
      entityType: "PostingRule",
      entityId: rule.id,
      before: { status: rule.status },
      after: { status: body.status, reason: body.reason },
      ...requestMeta(req),
    });
    return updated;
  });

  // ---------------- Accounting settings (module-scoped permissions) ----
  // Reads/writes the SAME accounting settings module as /api/settings/accounting,
  // but gated on accounting.settings.manage so accountants do not need the
  // global settings.read permission.
  app.get("/settings", { preHandler: [app.requirePermission("accounting.settings.manage")] }, async (req) => {
    return getModuleSettings(app, req.user!.tenantId, "accounting");
  });

  app.put("/settings", { preHandler: [app.requirePermission("accounting.settings.manage")] }, async (req) => {
    const body = parseBody(
      z.object({
        fiscalYearStart: z.string().regex(/^\d{2}-\d{2}$/),
        periodLength: z.enum(["MONTH"]),
        postingDatePolicy: z.enum(["SOURCE_DATE", "PERIOD_END", "MANUAL"]),
        rounding: z.enum(["HALF_UP", "HALF_EVEN", "DOWN"]),
        autoPost: z.object({ inspectionFees: z.boolean(), technicianRewards: z.boolean(), remittances: z.boolean() }),
        lockPolicy: z.enum(["OVERRIDE_ALLOWED", "STRICT"]),
        defaultCostCenterType: z.enum(["SERVICE_CATEGORY", "COMPOUND", "OTHER"]),
      }),
      req.body
    );
    await setModuleSettings(app, req.user!.tenantId, "accounting", body as Record<string, unknown>, req.user!.id);
    await writeAudit(app, {
      tenantId: req.user!.tenantId,
      userId: req.user!.id,
      module: "accounting",
      action: "ACCOUNTING_SETTINGS_UPDATED",
      entityType: "Setting",
      entityId: "accounting",
      after: body,
      ...requestMeta(req),
    });
    return { ok: true };
  });

  // ---------------- Exchange rates (manual, Q10) ----------------
  app.get("/exchange-rates", { preHandler: [app.requirePermission("accounting.settings.manage")] }, async (req) => {
    const q = listQuerySchema.extend({ currency: z.string().length(3).optional() }).parse(req.query);
    const where = { tenantId: req.user!.tenantId, ...(q.currency ? { currency: q.currency } : {}) };
    const [total, items] = await Promise.all([
      app.prisma.exchangeRate.count({ where }),
      app.prisma.exchangeRate.findMany({ where, orderBy: { date: "desc" }, ...pageWindow(q) }),
    ]);
    return { total, page: q.page, limit: q.limit, items: items.map((r) => ({ ...r, rate: r.rate.toString() })) };
  });

  app.post("/exchange-rates", { preHandler: [app.requirePermission("accounting.settings.manage")] }, async (req, reply) => {
    const body = parseBody(
      z.object({
        currency: z.string().trim().length(3).transform((s) => s.toUpperCase()),
        date: z.coerce.date(),
        rate: z.string().regex(/^\d+(\.\d{1,8})$/, "Rate must be a positive decimal string"),
      }),
      req.body
    );
    const tenantId = req.user!.tenantId;
    if (body.currency === "EGP") throw new AppError(400, "BASE_CURRENCY", "EGP is the base currency - rate is always 1");
    const rate = new D(body.rate);
    if (!rate.greaterThan(0)) throw new AppError(400, "INVALID_RATE", "Rate must be positive");

    const created = await app.prisma.exchangeRate.upsert({
      where: { tenantId_currency_date: { tenantId, currency: body.currency, date: body.date } },
      update: { rate },
      create: { tenantId, currency: body.currency, date: body.date, rate, createdBy: req.user!.id },
    });
    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "accounting",
      action: "EXCHANGE_RATE_SAVED",
      entityType: "ExchangeRate",
      entityId: created.id,
      after: { currency: body.currency, date: body.date.toISOString(), rate: rate.toString() },
      ...requestMeta(req),
    });
    reply.status(201);
    return { ...created, rate: created.rate.toString() };
  });

  // ---------------- Cost centers ----------------
  app.get("/cost-centers", { preHandler: [app.requirePermission("accounting.coa.view")] }, async (req) => {
    const centers = await app.prisma.costCenter.findMany({
      where: { tenantId: req.user!.tenantId },
      orderBy: { code: "asc" },
      include: { links: { include: { costCenter: false } } },
    });
    return centers;
  });

  // ---------------- Accounting dashboard (PART 05 §8-H) ----------------
  app.get("/dashboard", { preHandler: [app.requirePermission("accounting.dashboard.view")] }, async (req) => {
    const tenantId = req.user!.tenantId;

    // trial-balance balanced indicator
    const accounts = await app.prisma.account.findMany({ where: { tenantId } });
    let totalDebit = new D(0);
    let totalCredit = new D(0);
    for (const a of accounts) {
      const rows = await app.prisma.journalLine.aggregate({
        where: { tenantId, accountId: a.id, entry: { status: { in: ["POSTED", "REVERSED"] }, deletedAt: null } },
        _sum: { baseDebit: true, baseCredit: true },
      });
      totalDebit = totalDebit.plus(new D(rows._sum.baseDebit ?? 0));
      totalCredit = totalCredit.plus(new D(rows._sum.baseCredit ?? 0));
    }
    const trialBalanceBalanced = roundMoney(totalDebit).equals(roundMoney(totalCredit));

    // event queues
    const counts = await app.prisma.accountingEvent.groupBy({ by: ["status"], where: { tenantId }, _count: { _all: true } });
    const queueCounts = Object.fromEntries(counts.map((c) => [c.status, c._count._all]));

    // current period status
    const now = new Date();
    const currentPeriod = await app.prisma.fiscalPeriod.findFirst({ where: { tenantId, startDate: { lte: now }, endDate: { gt: now } } });

    // cash + bank balances
    const cashAccounts = await app.prisma.account.findMany({ where: { tenantId, OR: [{ isCash: true }, { isBank: true }], status: "ACTIVE" } });
    const cashBalances: { code: string; nameEn: string; balance: string }[] = [];
    for (const a of cashAccounts) {
      const rows = await app.prisma.journalLine.aggregate({
        where: { tenantId, accountId: a.id, entry: { status: { in: ["POSTED", "REVERSED"] }, deletedAt: null } },
        _sum: { baseDebit: true, baseCredit: true },
      });
      cashBalances.push({ code: a.code, nameEn: a.nameEn, balance: new D(rows._sum.baseDebit ?? 0).minus(new D(rows._sum.baseCredit ?? 0)).toString() });
    }

    // clearing balance + aging totals
    const clearing = await app.prisma.account.findFirst({ where: { tenantId, code: "1150" } });
    let clearingBalance: string | null = null;
    if (clearing) {
      const rows = await app.prisma.journalLine.aggregate({
        where: { tenantId, accountId: clearing.id, entry: { status: { in: ["POSTED", "REVERSED"] }, deletedAt: null } },
        _sum: { baseDebit: true, baseCredit: true },
      });
      clearingBalance = new D(rows._sum.baseDebit ?? 0).minus(new D(rows._sum.baseCredit ?? 0)).toString();
    }
    const techAging = await app.prisma.technicianOpenItem.aggregate({ where: { tenantId, status: "OPEN" }, _sum: { openAmount: true } });
    const customerAging = await app.prisma.customerOpenItem.aggregate({ where: { tenantId, status: "OPEN" }, _sum: { openAmount: true } });
    const supplierAging = await app.prisma.supplierOpenItem.aggregate({ where: { tenantId, status: "OPEN" }, _sum: { openAmount: true } });

    return {
      trialBalance: { balanced: trialBalanceBalanced, totalDebit: roundMoney(totalDebit).toString(), totalCredit: roundMoney(totalCredit).toString() },
      queues: queueCounts,
      currentPeriod: currentPeriod
        ? { id: currentPeriod.id, sequence: currentPeriod.sequence, status: currentPeriod.status, startDate: currentPeriod.startDate, endDate: currentPeriod.endDate }
        : null,
      cashBalances,
      clearingBalance,
      agingTotals: {
        customers: new D(customerAging._sum.openAmount ?? 0).toString(),
        suppliers: new D(supplierAging._sum.openAmount ?? 0).toString(),
        technicians: new D(techAging._sum.openAmount ?? 0).toString(),
      },
    };
  });
}
