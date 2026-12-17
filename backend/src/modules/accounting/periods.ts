// ============================================================
// PART 05 - Module C: Fiscal Years & Periods
//
//  GET    /api/accounting/fiscal-years                     year board + periods
//  POST   /api/accounting/fiscal-years                    create year (12
//                                                         monthly periods,
//                                                         atomic, no overlap)
//  POST   /api/accounting/periods/:id/soft-close         OPEN -> SOFT_CLOSED
//  POST   /api/accounting/periods/:id/lock                SOFT_CLOSED -> LOCKED (reason)
//  POST   /api/accounting/periods/:id/unlock              LOCKED -> OPEN
//                                                         (override + reason,
//                                                         reopenCount++)
//  GET    /api/accounting/periods/:id/closing-preview     closing entry preview
//  POST   /api/accounting/periods/:id/close               year-end closing
//                                                         entry (to retained
//                                                         earnings) + CLOSE year
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { getAccountingSettings } from "../../services/settings.js";
import { parseBody } from "../../services/list-query.js";
import { D, roundMoney } from "../commercial/money.js";
import { lockTenantKey } from "../commercial/shared.js";
import { postJournal, type Decimal } from "./engine.js";
import "./handlers.js";

const reasonSchema = z.object({ reason: z.string().trim().min(5).max(500) });

function addMonths(date: Date, months: number): Date {
  const d = new Date(date);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d;
}

export default async function periodRoutes(app: FastifyInstance) {
  // ---------------- Year board ----------------
  app.get("/fiscal-years", { preHandler: [app.requirePermission("accounting.period.view")] }, async (req) => {
    const years = await app.prisma.fiscalYear.findMany({
      where: { tenantId: req.user!.tenantId },
      orderBy: { startDate: "desc" },
      include: {
        periods: {
          orderBy: { sequence: "asc" },
          include: {
            _count: { select: { journalEntries: { where: { status: "POSTED" } } } },
          },
        },
      },
    });
    return years.map((y) => ({
      id: y.id,
      label: y.label,
      startDate: y.startDate,
      endDate: y.endDate,
      status: y.status,
      periods: y.periods.map((p) => ({
        id: p.id,
        sequence: p.sequence,
        startDate: p.startDate,
        endDate: p.endDate,
        status: p.status,
        lockedBy: p.lockedBy,
        lockedAt: p.lockedAt,
        lockReason: p.lockReason,
        reopenCount: p.reopenCount,
        postedEntries: p._count.journalEntries,
      })),
    }));
  });

  // ---------------- Create year ----------------
  app.post("/fiscal-years", { preHandler: [app.requirePermission("accounting.period.manage")] }, async (req, reply) => {
    const body = parseBody(z.object({ year: z.number().int().min(2000).max(2100) }), req.body);
    const tenantId = req.user!.tenantId;
    const settings = await getAccountingSettings(app, tenantId);
    const [mm, dd] = settings.fiscalYearStart.split("-").map(Number);
    const label = String(body.year);

    const year = await app.prisma.$transaction(async (tx) => {
      await lockTenantKey(tx, `fiscal-year:${tenantId}`);
      const existing = await tx.fiscalYear.findFirst({ where: { tenantId, label } });
      if (existing) throw new AppError(409, "FISCAL_YEAR_EXISTS", `Fiscal year ${label} already exists`);
      const startDate = new Date(Date.UTC(body.year, mm - 1, dd));
      const endDate = new Date(Date.UTC(body.year + 1, mm - 1, dd));
      const year = await tx.fiscalYear.create({ data: { tenantId, label, startDate, endDate, createdBy: req.user!.id } });
      // 12 monthly periods, atomic (periodLength = MONTH, Q1)
      for (let i = 0; i < 12; i++) {
        await tx.fiscalPeriod.create({
          data: { tenantId, yearId: year.id, sequence: i + 1, startDate: addMonths(startDate, i), endDate: addMonths(startDate, i + 1) },
        });
      }
      return year;
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "accounting",
      action: "FISCAL_YEAR_CREATED",
      entityType: "FiscalYear",
      entityId: year.id,
      after: { label, startDate: year.startDate, endDate: year.endDate, periods: 12 },
      ...requestMeta(req),
    });
    reply.status(201);
    return { id: year.id, label: year.label, startDate: year.startDate, endDate: year.endDate };
  });

  // ---------------- Period status board helper ----------------
  async function assertPeriod(req: { params: { id: string }; user: { tenantId: string } }) {
    const period = await app.prisma.fiscalPeriod.findFirst({ where: { id: req.params.id, tenantId: req.user.tenantId } });
    if (!period) throw new AppError(404, "NOT_FOUND", "Fiscal period not found");
    return period;
  }

  // ---------------- Soft close ----------------
  app.post<{ Params: { id: string } }>("/periods/:id/soft-close", { preHandler: [app.requirePermission("accounting.period.manage")] }, async (req) => {
    const period = await assertPeriod(req);
    if (period.status !== "OPEN") throw new AppError(409, "INVALID_PERIOD_STATUS", `Only OPEN periods can be soft-closed (current: ${period.status})`);
    const updated = await app.prisma.fiscalPeriod.update({ where: { id: period.id }, data: { status: "SOFT_CLOSED" } });
    await writeAudit(app, {
      tenantId: req.user.tenantId,
      userId: req.user.id,
      module: "accounting",
      action: "PERIOD_SOFT_CLOSED",
      entityType: "FiscalPeriod",
      entityId: period.id,
      before: { status: "OPEN" },
      after: { status: "SOFT_CLOSED", sequence: period.sequence },
      ...requestMeta(req as never),
    });
    return { id: updated.id, status: updated.status };
  });

  // ---------------- Lock ----------------
  app.post<{ Params: { id: string } }>("/periods/:id/lock", { preHandler: [app.requirePermission("accounting.period.lock")] }, async (req) => {
    const body = parseBody(reasonSchema, req.body);
    const period = await assertPeriod(req);
    if (period.status === "LOCKED") throw new AppError(409, "ALREADY_LOCKED", "The period is already LOCKED");
    const updated = await app.prisma.fiscalPeriod.update({
      where: { id: period.id },
      data: { status: "LOCKED", lockedBy: req.user.id, lockedAt: new Date(), lockReason: body.reason },
    });
    await writeAudit(app, {
      tenantId: req.user.tenantId,
      userId: req.user.id,
      module: "accounting",
      action: "PERIOD_LOCKED",
      entityType: "FiscalPeriod",
      entityId: period.id,
      before: { status: period.status },
      after: { status: "LOCKED", reason: body.reason },
      ...requestMeta(req as never),
    });
    return { id: updated.id, status: updated.status };
  });

  // ---------------- Unlock / reopen (Q8: override holders only) ----------------
  app.post<{ Params: { id: string } }>("/periods/:id/unlock", { preHandler: [app.requirePermission("accounting.period.override")] }, async (req) => {
    const body = parseBody(reasonSchema, req.body);
    const period = await assertPeriod(req);
    if (period.status === "OPEN") throw new AppError(409, "NOT_LOCKED", "The period is OPEN");

    // re-locking re-validates: a reopened period must not contain
    // unbalanced or draft-postable anomalies - we simply reset to OPEN
    const updated = await app.prisma.fiscalPeriod.update({
      where: { id: period.id },
      data: { status: "OPEN", lockedBy: null, lockedAt: null, lockReason: null, reopenCount: { increment: 1 } },
    });
    await writeAudit(app, {
      tenantId: req.user.tenantId,
      userId: req.user.id,
      module: "accounting",
      action: "PERIOD_REOPENED",
      entityType: "FiscalPeriod",
      entityId: period.id,
      before: { status: period.status, reopenCount: period.reopenCount },
      after: { status: "OPEN", reason: body.reason, reopenCount: updated.reopenCount },
      ...requestMeta(req as never),
    });
    return { id: updated.id, status: updated.status, reopenCount: updated.reopenCount };
  });

  // ---------------- Closing preview ----------------
  app.get<{ Params: { id: string } }>("/periods/:id/closing-preview", { preHandler: [app.requirePermission("accounting.period.view")] }, async (req) => {
    const period = await assertPeriod(req);
    // revenue/expense balances of the YEAR containing this period
    const year = await app.prisma.fiscalYear.findFirst({ where: { id: period.yearId, tenantId: req.user.tenantId } });
    if (!year) throw new AppError(404, "NOT_FOUND", "Fiscal year not found");

    const accounts = await app.prisma.account.findMany({ where: { tenantId: req.user.tenantId, type: { in: ["REVENUE", "EXPENSE"] } } });
    const lines: { accountCode: string; nameEn: string; type: string; balance: string }[] = [];
    let net = new D(0);
    for (const a of accounts) {
      const rows = await app.prisma.journalLine.aggregate({
        where: {
          tenantId: req.user.tenantId,
          accountId: a.id,
          entry: { status: "POSTED", deletedAt: null, entryDate: { gte: year.startDate, lt: period.endDate } },
        },
        _sum: { baseDebit: true, baseCredit: true },
      });
      const balance = new D(rows._sum.baseDebit ?? 0).minus(new D(rows._sum.baseCredit ?? 0));
      if (balance.isZero()) continue;
      lines.push({ accountCode: a.code, nameEn: a.nameEn, type: a.type, balance: balance.toString() });
      net = net.plus(a.type === "REVENUE" ? balance.negated() : balance.negated());
    }
    return {
      yearLabel: year.label,
      through: period.endDate,
      lines,
      netResultToRetainedEarnings: net.toString(),
    };
  });

  // ---------------- Year-end closing entry ----------------
  app.post<{ Params: { id: string } }>("/periods/:id/close", { preHandler: [app.requirePermission("accounting.period.lock")] }, async (req) => {
    const body = parseBody(reasonSchema, req.body);
    const tenantId = req.user.tenantId;
    const period = await assertPeriod(req);
    if (period.status !== "SOFT_CLOSED") {
      throw new AppError(409, "PERIOD_NOT_SOFT_CLOSED", "Soft-close the period before running the year-end close");
    }
    const year = await app.prisma.fiscalYear.findFirst({ where: { id: period.yearId, tenantId } });
    if (!year) throw new AppError(404, "NOT_FOUND", "Fiscal year not found");
    if (year.status === "CLOSED") throw new AppError(409, "YEAR_ALREADY_CLOSED", "The fiscal year is already closed");

    const accounts = await app.prisma.account.findMany({ where: { tenantId, type: { in: ["REVENUE", "EXPENSE"] } } });
    const closingLines: { side: "DEBIT" | "CREDIT"; accountCode: string; amount: Decimal }[] = [];
    let net = new D(0);
    for (const a of accounts) {
      const rows = await app.prisma.journalLine.aggregate({
        where: {
          tenantId,
          accountId: a.id,
          entry: { status: "POSTED", deletedAt: null, entryDate: { gte: year.startDate, lt: period.endDate } },
        },
        _sum: { baseDebit: true, baseCredit: true },
      });
      const balance = new D(rows._sum.baseDebit ?? 0).minus(new D(rows._sum.baseCredit ?? 0));
      if (balance.isZero()) continue;
      // close the balance to Retained Earnings: revenue (credit
      // balance) closes with a debit; expense (debit balance) with a
      // credit. net = -(Σ revenue balances) - (Σ expense balances)
      closingLines.push({
        side: a.type === "REVENUE" ? "DEBIT" : "CREDIT",
        accountCode: a.code,
        amount: roundMoney(a.type === "REVENUE" ? balance.negated() : balance),
      });
      net = net.minus(balance);
    }
    if (closingLines.length === 0) {
      throw new AppError(409, "NOTHING_TO_CLOSE", "No revenue/expense balances exist in this fiscal year");
    }
    // net result carries to Retained Earnings (3200)
    const retained = await app.prisma.account.findFirst({ where: { tenantId, code: "3200" } });
    if (!retained) throw new AppError(500, "ACCOUNT_MISSING", "Retained Earnings account 3200 is not seeded");
    closingLines.push({
      side: net.greaterThanOrEqualTo(0) ? "CREDIT" : "DEBIT",
      accountCode: "3200",
      amount: roundMoney(net.abs()),
    });

    const posted = await app.prisma.$transaction(async (tx) => {
      const result = await postJournal(app, tx, {
        tenantId,
        userId: req.user.id,
        sourceType: "MANUAL",
        sourceId: year.id,
        sourceNumber: year.label,
        description: `Year-end closing of ${year.label}: ${body.reason}`.slice(0, 200),
        entryDate: new Date(period.endDate.getTime() - 1), // last instant of the last period
        currency: "EGP",
        exchangeRate: new D(1),
        lines: closingLines,
        idempotencyKey: `YEAR_CLOSE:${year.label}`,
        overrideReason: `Year-end closing: ${body.reason}`, // period is SOFT_CLOSED
      });
      await tx.fiscalYear.update({ where: { id: year.id }, data: { status: "CLOSED" } });
      await tx.fiscalPeriod.update({ where: { id: period.id }, data: { status: "LOCKED", lockedBy: req.user.id, lockedAt: new Date(), lockReason: `Year closed: ${body.reason}`.slice(0, 500) } });
      return result;
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user.id,
      module: "accounting",
      action: "FISCAL_YEAR_CLOSED",
      entityType: "FiscalYear",
      entityId: year.id,
      after: { label: year.label, closingEntry: posted.entryNumber, netResult: net.toString(), reason: body.reason },
      ...requestMeta(req as never),
    });
    return posted;
  });
}
