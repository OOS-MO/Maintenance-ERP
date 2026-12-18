// ============================================================
// PART 05 - Module F: Financial Reports
//
//  GET /api/accounting/reports/trial-balance?asOf|from&to
//  GET /api/accounting/reports/income-statement?from&to&costCenterId
//  GET /api/accounting/reports/balance-sheet?asOf
//  GET /api/accounting/reports/cash-flow?from&to
//
//  All reports are computed from POSTED lines only (DRAFT excluded),
//  in BASE currency, with ?format=csv export.
//
//  Cash flow = DIRECT method derived from cash/bank GL movements
//  (documented limitation: operating/investing/financing
//  classification arrives with PART 06 documents).
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../../plugins/errors.js";
import { D } from "../commercial/money.js";
import type { Decimal } from "./engine.js";

const asOfQuery = z.object({ asOf: z.coerce.date(), format: z.enum(["json", "csv"]).optional() });
const periodQuery = z.object({ from: z.coerce.date(), to: z.coerce.date(), costCenterId: z.string().optional(), format: z.enum(["json", "csv"]).optional() });

function toCsv(rows: (string | number | null | undefined)[][]): string {
  return rows
    .map((row) => row.map((cell) => {
      const v = cell === null || cell === undefined ? "" : String(cell);
      return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
    })
    .join(","))
    .join("\n");
}

function csvReply(reply: { header: (k: string, v: string) => unknown }, filename: string, csv: string) {
  reply.header("Content-Type", "text/csv; charset=utf-8");
  reply.header("Content-Disposition", `attachment; filename="${filename}"`);
  return csv;
}

export default async function reportRoutes(app: FastifyInstance) {
  const prisma = app.prisma;

  // aggregated (debit, credit) per account over a half-open range
  async function movementByAccount(tenantId: string, from: Date | null, to: Date | null, onlyTypes?: ("ASSET" | "LIABILITY" | "EQUITY" | "REVENUE" | "EXPENSE")[]) {
    const accounts = await prisma.account.findMany({ where: { tenantId, ...(onlyTypes ? { type: { in: onlyTypes } } : {}) }, orderBy: { code: "asc" } });
    const out: { account: { id: string; code: string; nameEn: string; type: string; isControl: boolean }; debit: Decimal; credit: Decimal }[] = [];
    for (const a of accounts) {
      const rows = await prisma.journalLine.aggregate({
        where: {
          tenantId,
          accountId: a.id,
          entry: { status: { in: ["POSTED", "REVERSED"] }, deletedAt: null, ...(to ? { entryDate: { lt: to } } : {}), ...(from ? { entryDate: { gte: from } } : {}) },
        },
        _sum: { baseDebit: true, baseCredit: true },
      });
      const debit = new D(rows._sum.baseDebit ?? 0);
      const credit = new D(rows._sum.baseCredit ?? 0);
      out.push({ account: { id: a.id, code: a.code, nameEn: a.nameEn, type: a.type, isControl: a.isControl }, debit, credit });
    }
    return out;
  }

  // ---------------- Trial balance ----------------
  app.get("/trial-balance", { preHandler: [app.requirePermission("accounting.reports.view")] }, async (req, reply) => {
    const q = asOfQuery.parse(req.query);
    const tenantId = req.user!.tenantId;
    const rows = await movementByAccount(tenantId, null, endOfDay(q.asOf));
    const items = rows
      .filter((r) => !r.debit.isZero() || !r.credit.isZero())
      .map((r) => {
        const net = r.debit.minus(r.credit);
        return {
          code: r.account.code,
          nameEn: r.account.nameEn,
          type: r.account.type,
          debit: r.debit.toString(),
          credit: r.credit.toString(),
          net: net.toString(),
          balanceSide: net.greaterThan(0) ? "DEBIT" : net.lessThan(0) ? "CREDIT" : "ZERO",
        };
      });
    const totalDebit = rows.reduce((acc, r) => acc.plus(r.debit), new D(0));
    const totalCredit = rows.reduce((acc, r) => acc.plus(r.credit), new D(0));
    const body = { asOf: q.asOf.toISOString(), items, totalDebit: totalDebit.toString(), totalCredit: totalCredit.toString(), balanced: totalDebit.equals(totalCredit) };
    if (q.format === "csv") {
      const csv = toCsv([
        ["Code", "Account", "Type", "Debit", "Credit", "Net", "Side"],
        ...items.map((i) => [i.code, i.nameEn, i.type, i.debit, i.credit, i.net, i.balanceSide]),
        ["", "", "TOTAL", body.totalDebit, body.totalCredit, "", ""],
      ]);
      return csvReply(reply, `trial-balance-${q.asOf.toISOString().slice(0, 10)}.csv`, csv);
    }
    return body;
  });

  // ---------------- Income statement ----------------
  app.get("/income-statement", { preHandler: [app.requirePermission("accounting.reports.view")] }, async (req, reply) => {
    const q = periodQuery.parse(req.query);
    if (q.to <= q.from) throw new AppError(400, "INVALID_RANGE", "The report range must have from < to");
    const tenantId = req.user!.tenantId;

    const revenueRows = await prisma.journalLine.findMany({
      where: { tenantId, entry: { status: { in: ["POSTED", "REVERSED"] }, deletedAt: null, entryDate: { gte: q.from, lt: q.to } }, account: { type: "REVENUE" }, ...(q.costCenterId ? { costCenterId: q.costCenterId } : {}) },
      include: { account: { select: { code: true, nameEn: true } }, costCenter: { select: { code: true, nameEn: true } } },
    });
    const expenseRows = await prisma.journalLine.findMany({
      where: { tenantId, entry: { status: { in: ["POSTED", "REVERSED"] }, deletedAt: null, entryDate: { gte: q.from, lt: q.to } }, account: { type: "EXPENSE" }, ...(q.costCenterId ? { costCenterId: q.costCenterId } : {}) },
      include: { account: { select: { code: true, nameEn: true } }, costCenter: { select: { code: true, nameEn: true } } },
    });

    function groupLines(lines: typeof revenueRows) {
      const map = new Map<string, { code: string; nameEn: string; amount: Decimal }>();
      for (const l of lines) {
        const key = l.account.code;
        const amount = new D(l.baseCredit).minus(new D(l.baseDebit)); // revenue natural credit
        const entry = map.get(key) ?? { code: l.account.code, nameEn: l.account.nameEn, amount: new D(0) };
        entry.amount = entry.amount.plus(amount);
        map.set(key, entry);
      }
      return [...map.values()].filter((v) => !v.amount.isZero()).map((v) => ({ code: v.code, nameEn: v.nameEn, amount: v.amount.toString() }));
    }
    function groupExpenses(lines: typeof expenseRows) {
      const map = new Map<string, { code: string; nameEn: string; amount: Decimal }>();
      for (const l of lines) {
        const key = l.account.code;
        const amount = new D(l.baseDebit).minus(new D(l.baseCredit)); // expense natural debit
        const entry = map.get(key) ?? { code: l.account.code, nameEn: l.account.nameEn, amount: new D(0) };
        entry.amount = entry.amount.plus(amount);
        map.set(key, entry);
      }
      return [...map.values()].filter((v) => !v.amount.isZero()).map((v) => ({ code: v.code, nameEn: v.nameEn, amount: v.amount.toString() }));
    }

    const revenue = groupLines(revenueRows);
    const expenses = groupExpenses(expenseRows);
    const totalRevenue = revenue.reduce((acc, r) => acc.plus(new D(r.amount)), new D(0));
    const totalExpenses = expenses.reduce((acc, r) => acc.plus(new D(r.amount)), new D(0));
    const body = {
      from: q.from.toISOString(),
      to: q.to.toISOString(),
      costCenterId: q.costCenterId ?? null,
      revenue,
      expenses,
      totalRevenue: totalRevenue.toString(),
      totalExpenses: totalExpenses.toString(),
      netIncome: totalRevenue.minus(totalExpenses).toString(),
    };
    if (q.format === "csv") {
      const csv = toCsv([
        ["Income Statement", q.from.toISOString().slice(0, 10), "to", q.to.toISOString().slice(0, 10)],
        [],
        ["REVENUE"],
        ["Code", "Account", "Amount"],
        ...revenue.map((r) => [r.code, r.nameEn, r.amount]),
        ["", "Total revenue", body.totalRevenue],
        [],
        ["EXPENSES"],
        ["Code", "Account", "Amount"],
        ...expenses.map((r) => [r.code, r.nameEn, r.amount]),
        ["", "Total expenses", body.totalExpenses],
        [],
        ["", "NET INCOME", body.netIncome],
      ]);
      return csvReply(reply, `income-statement-${q.from.toISOString().slice(0, 10)}.csv`, csv);
    }
    return body;
  });

  // ---------------- Balance sheet ----------------
  app.get("/balance-sheet", { preHandler: [app.requirePermission("accounting.reports.view")] }, async (req, reply) => {
    const q = asOfQuery.parse(req.query);
    const tenantId = req.user!.tenantId;
    const rows = await movementByAccount(tenantId, null, endOfDay(q.asOf));

    const assets = rows.filter((r) => r.account.type === "ASSET").map((r) => ({ code: r.account.code, nameEn: r.account.nameEn, amount: r.debit.minus(r.credit).toString() })).filter((r) => r.amount !== "0");
    const liabilities = rows.filter((r) => r.account.type === "LIABILITY").map((r) => ({ code: r.account.code, nameEn: r.account.nameEn, amount: r.credit.minus(r.debit).toString() })).filter((r) => r.amount !== "0");
    const equityRows = rows.filter((r) => r.account.type === "EQUITY");
    const equity = equityRows.map((r) => ({ code: r.account.code, nameEn: r.account.nameEn, amount: r.credit.minus(r.debit).toString() })).filter((r) => r.amount !== "0");

    // current result (net income of everything up to asOf) is shown as
    // "Retained earnings (incl. current result)" so that the sheet balances
    // before any closing entries exist (documented in FINANCIAL_REPORTS.md)
    const revenueRows = rows.filter((r) => r.account.type === "REVENUE");
    const expenseRows = rows.filter((r) => r.account.type === "EXPENSE");
    const totalRevenue = revenueRows.reduce((acc, r) => acc.plus(r.credit).minus(r.debit), new D(0));
    const totalExpenses = expenseRows.reduce((acc, r) => acc.plus(r.debit).minus(r.credit), new D(0));
    const currentResult = totalRevenue.minus(totalExpenses);

    const totalAssets = assets.reduce((acc, r) => acc.plus(new D(r.amount)), new D(0));
    const totalLiabilities = liabilities.reduce((acc, r) => acc.plus(new D(r.amount)), new D(0));
    const totalEquityAccounts = equity.reduce((acc, r) => acc.plus(new D(r.amount)), new D(0));
    const totalEquity = totalEquityAccounts.plus(currentResult);

    const body = {
      asOf: q.asOf.toISOString(),
      assets,
      liabilities,
      equity,
      currentResult: currentResult.toString(),
      currentResultLabel: "Net income of the period to date (closed to Retained Earnings at year end)",
      totalAssets: totalAssets.toString(),
      totalLiabilities: totalLiabilities.toString(),
      totalEquity: totalEquity.toString(),
      balanced: totalAssets.equals(totalLiabilities.plus(totalEquity)),
    };
    if (q.format === "csv") {
      const csv = toCsv([
        ["Balance Sheet", q.asOf.toISOString().slice(0, 10)],
        [],
        ["ASSETS"],
        ["Code", "Account", "Amount"],
        ...assets.map((r) => [r.code, r.nameEn, r.amount]),
        ["", "Total assets", body.totalAssets],
        [],
        ["LIABILITIES"],
        ["Code", "Account", "Amount"],
        ...liabilities.map((r) => [r.code, r.nameEn, r.amount]),
        ["", "Total liabilities", body.totalLiabilities],
        [],
        ["EQUITY"],
        ["Code", "Account", "Amount"],
        ...equity.map((r) => [r.code, r.nameEn, r.amount]),
        ["", "Current result", body.currentResult],
        ["", "Total equity", body.totalEquity],
        [],
        ["", "Liabilities + equity", totalLiabilities.plus(totalEquity).toString()],
        ["", "Balanced", body.balanced ? "YES" : "NO"],
      ]);
      return csvReply(reply, `balance-sheet-${q.asOf.toISOString().slice(0, 10)}.csv`, csv);
    }
    return body;
  });

  // ---------------- Cash flow (direct, cash/bank movements) ----------------
  app.get("/cash-flow", { preHandler: [app.requirePermission("accounting.reports.view")] }, async (req, reply) => {
    const q = periodQuery.parse(req.query);
    if (q.to <= q.from) throw new AppError(400, "INVALID_RANGE", "The report range must have from < to");
    const tenantId = req.user!.tenantId;
    const cashAccounts = await prisma.account.findMany({ where: { tenantId, OR: [{ isCash: true }, { isBank: true }], status: "ACTIVE" } });

    // opening cash (before `from`) and closing cash (before `to`)
    async function cashAt(toExclusive: Date | null) {
      let total = new D(0);
      for (const a of cashAccounts) {
        const rows = await prisma.journalLine.aggregate({
          where: { tenantId, accountId: a.id, entry: { status: { in: ["POSTED", "REVERSED"] }, deletedAt: null, ...(toExclusive ? { entryDate: { lt: toExclusive } } : {}) } },
          _sum: { baseDebit: true, baseCredit: true },
        });
        total = total.plus(new D(rows._sum.baseDebit ?? 0)).minus(new D(rows._sum.baseCredit ?? 0));
      }
      return total;
    }
    const openingCash = await cashAt(q.from);
    const closingCash = await cashAt(q.to);

    // movements grouped by the offset account of each cash line
    const lines = await prisma.journalLine.findMany({
      where: {
        tenantId,
        accountId: { in: cashAccounts.map((a) => a.id) },
        entry: { status: { in: ["POSTED", "REVERSED"] }, deletedAt: null, entryDate: { gte: q.from, lt: q.to } },
      },
      include: { account: { select: { code: true, nameEn: true } }, entry: { select: { entryNumber: true, entryDate: true, sourceType: true, sourceNumber: true, description: true } } },
    });
    const grouped = new Map<string, { flowType: string; inflow: Decimal; outflow: Decimal }>();
    for (const line of lines) {
      // find the sibling lines on the same entry to label the flow by the offset account
      const siblings = await prisma.journalLine.findMany({
        where: { tenantId, entryId: line.entryId, accountId: { notIn: cashAccounts.map((a) => a.id) } },
        include: { account: { select: { code: true, type: true } } },
      });
      const label = siblings[0]?.account ? `${siblings[0].account.code} ${siblings.length > 1 ? "(multi)" : ""}`.trim() : "n/a";
      const flowType = siblings[0]?.account.type ?? "OTHER";
      const key = `${flowType}:${label}`;
      const g = grouped.get(key) ?? { flowType, inflow: new D(0), outflow: new D(0) };
      if (line.baseDebit.greaterThan(0)) g.inflow = g.inflow.plus(new D(line.baseDebit));
      if (line.baseCredit.greaterThan(0)) g.outflow = g.outflow.plus(new D(line.baseCredit));
      grouped.set(key, g);
    }
    const totalInflow = [...grouped.values()].reduce((acc, g) => acc.plus(g.inflow), new D(0));
    const totalOutflow = [...grouped.values()].reduce((acc, g) => acc.plus(g.outflow), new D(0));

    const body = {
      from: q.from.toISOString(),
      to: q.to.toISOString(),
      method: "DIRECT (cash/bank GL movements; operating/investing/financing classification arrives with PART 06 documents - documented limitation)",
      openingCash: openingCash.toString(),
      inflows: [...grouped.entries()].map(([k, v]) => ({ flow: k, inflow: v.inflow.toString(), outflow: v.outflow.toString() })),
      totalInflow: totalInflow.toString(),
      totalOutflow: totalOutflow.toString(),
      netMovement: totalInflow.minus(totalOutflow).toString(),
      closingCash: closingCash.toString(),
      reconciled: openingCash.plus(totalInflow).minus(totalOutflow).equals(closingCash),
    };
    if (q.format === "csv") {
      const csv = toCsv([
        ["Cash Flow Statement (direct)", q.from.toISOString().slice(0, 10), "to", q.to.toISOString().slice(0, 10)],
        [],
        ["Flow", "Inflow", "Outflow"],
        ...body.inflows.map((i) => [i.flow, i.inflow, i.outflow]),
        ["TOTAL", body.totalInflow, body.totalOutflow],
        [],
        ["Opening cash", body.openingCash],
        ["Net movement", body.netMovement],
        ["Closing cash", body.closingCash],
        ["Reconciled", body.reconciled ? "YES" : "NO"],
      ]);
      return csvReply(reply, `cash-flow-${q.from.toISOString().slice(0, 10)}.csv`, csv);
    }
    return body;
  });
}

function endOfDay(d: Date): Date {
  // half-open convention: asOf date includes the whole day
  const next = new Date(d);
  next.setUTCDate(next.getUTCDate() + 1);
  return next;
}
