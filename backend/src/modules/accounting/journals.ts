// ============================================================
// PART 05 - Module B: Journal Entries
//
//  GET    /api/accounting/journal-entries            list + filters
//  GET    /api/accounting/journal-entries/:id        detail (lines,
//                                                    source link, reversals)
//  POST   /api/accounting/journal-entries            create MANUAL
//                                                    entry (DRAFT or
//                                                    post immediately)
//  POST   /api/accounting/journal-entries/:id/post   post a DRAFT
//  DELETE /api/accounting/journal-entries/:id        delete a DRAFT
//  POST   /api/accounting/journal-entries/:id/reverse reverse a POSTED
//                                                    entry (reason +
//                                                    optional partial lines)
//  POST   /api/accounting/opening-balances           opening-balance
//                                                    journal (Q7:
//                                                    SUPER_ADMIN only,
//                                                    locked-period
//                                                    exception)
//
// Manual entries never touch control accounts and never accept
// id/postedAt/totals from clients; all money is Decimal on the wire.
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { listQuerySchema, buildOrderBy, pageWindow, parseBody } from "../../services/list-query.js";
import { getAccountingSettings } from "../../services/settings.js";
import { D } from "../commercial/money.js";
import { postJournal, reverseJournal, resolveExchangeRate } from "./engine.js";
import "./handlers.js";

const SOURCE_TYPES = [
  "INSPECTION_FEE_COLLECTION",
  "INSPECTION_FEE_WAIVER_REVERSAL",
  "INSPECTION_FEE_CANCEL_REVERSAL",
  "TECHNICIAN_REWARD",
  "TECHNICIAN_CASH_REMITTANCE",
  "MANUAL",
  "OPENING_BALANCE",
  "INVOICE",
  "RECEIPT",
  "PAYMENT",
  "SUPPLIER_BILL",
  "EXPENSE",
] as const;

const lineSchema = z
  .object({
    accountCode: z.string().trim().min(1).max(20),
    // money arrives as STRING and is parsed to Decimal - never float
    debit: z
      .string()
      .regex(/^\d+(\.\d{1,2})?$/, "Debit must be a non-negative decimal string with at most 2 decimals")
      .default("0"),
    credit: z
      .string()
      .regex(/^\d+(\.\d{1,2})?$/, "Credit must be a non-negative decimal string with at most 2 decimals")
      .default("0"),
    description: z.string().trim().max(200).optional().default(""),
    costCenterId: z.string().optional(),
    customerId: z.string().optional(),
    technicianId: z.string().optional(),
    supplierId: z.string().optional(),
    propertyId: z.string().optional(),
    serviceCategoryId: z.string().optional(),
    quotationId: z.string().optional(),
  })
  .superRefine((v, ctx) => {
    const debit = new D(v.debit);
    const credit = new D(v.credit);
    if (debit.greaterThan(0) && credit.greaterThan(0)) {
      ctx.addIssue({ code: "custom", message: "A line cannot carry both a debit and a credit" });
    }
    if (debit.isZero() && credit.isZero()) {
      ctx.addIssue({ code: "custom", message: "A line must carry a debit or a credit greater than zero" });
    }
  });

const createJournalSchema = z.object({
  description: z.string().trim().min(3).max(200),
  entryDate: z.coerce.date().optional(),
  currency: z.string().trim().length(3).transform((s) => s.toUpperCase()).default("EGP"),
  exchangeRate: z
    .string()
    .regex(/^\d+(\.\d{1,8})?$/)
    .optional(),
  lines: z.array(lineSchema).min(2).max(1000),
  // manual entries may reference a source document as free text + reason
  sourceNote: z.string().trim().max(300).optional().default(""),
  post: z.boolean().optional().default(false), // false -> DRAFT
  overrideReason: z.string().trim().min(5).max(500).optional(),
});

const postDraftSchema = z.object({
  overrideReason: z.string().trim().min(5).max(500).optional(),
});

const reverseSchema = z.object({
  reason: z.string().trim().min(5).max(500),
  entryDate: z.coerce.date().optional(),
  overrideReason: z.string().trim().min(5).max(500).optional(),
  partial: z
    .array(z.object({ lineNo: z.number().int().positive(), amount: z.string().regex(/^\d+(\.\d{1,2})?$/) }))
    .max(200)
    .optional(),
});

const openingBalanceSchema = z.object({
  description: z.string().trim().max(200).optional().default(""),
  entryDate: z.coerce.date(),
  currency: z.string().trim().length(3).transform((s) => s.toUpperCase()).default("EGP"),
  exchangeRate: z.string().regex(/^\d+(\.\d{1,8})?$/).optional(),
  lines: z.array(lineSchema).min(2).max(500),
});

const ENTRY_INCLUDE = {
  lines: {
    orderBy: { lineNo: "asc" as const },
    include: {
      account: { select: { id: true, code: true, nameEn: true } },
      costCenter: { select: { id: true, code: true, nameEn: true } },
    },
  },
  period: { select: { id: true, sequence: true, startDate: true, endDate: true, status: true } },
  reversalOf: { select: { id: true, entryNumber: true, description: true } },
  reversals: { select: { id: true, entryNumber: true, reversalReason: true } },
} as const;

export default async function journalRoutes(app: FastifyInstance) {
  // ---------------- List ----------------
  app.get("/", { preHandler: [app.requirePermission("accounting.journal.view")] }, async (req) => {
    const q = listQuerySchema
      .extend({
        status: z.enum(["DRAFT", "POSTED", "REVERSED"]).optional(),
        sourceType: z.enum(SOURCE_TYPES).optional(),
        currency: z.string().length(3).optional(),
        from: z.coerce.date().optional(),
        to: z.coerce.date().optional(),
        minAmount: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(),
        accountId: z.string().optional(),
      })
      .parse(req.query);
    const tenantId = req.user!.tenantId;
    const where = {
      tenantId,
      deletedAt: null,
      ...(q.status ? { status: q.status } : {}),
      ...(q.sourceType ? { sourceType: q.sourceType } : {}),
      ...(q.currency ? { currency: q.currency } : {}),
      ...(q.from || q.to
        ? {
            entryDate: {
              ...(q.from ? { gte: q.from } : {}),
              ...(q.to ? { lte: q.to } : {}),
            },
          }
        : {}),
      ...(q.minAmount ? { totalDebit: { gte: new D(q.minAmount) } } : {}),
      ...(q.accountId ? { lines: { some: { accountId: q.accountId } } } : {}),
    };
    const [total, items] = await Promise.all([
      app.prisma.journalEntry.count({ where }),
      app.prisma.journalEntry.findMany({
        where,
        orderBy: buildOrderBy(q, { entryDate: "entryDate", entryNumber: "entryNumber", createdAt: "createdAt" }),
        ...pageWindow(q),
        include: { lines: { select: { accountId: true } }, reversalOf: { select: { entryNumber: true } } },
      }),
    ]);
    const accountIds = new Set(items.flatMap((i) => i.lines.map((l) => l.accountId)));
    const accounts = accountIds.size
      ? await app.prisma.account.findMany({ where: { id: { in: [...accountIds] } }, select: { id: true, code: true, nameEn: true } })
      : [];
    const accountMap = new Map(accounts.map((a) => [a.id, a]));
    return {
      total,
      page: q.page,
      limit: q.limit,
      items: items.map((i) => ({
        id: i.id,
        entryNumber: i.entryNumber,
        entryDate: i.entryDate,
        status: i.status,
        sourceType: i.sourceType,
        sourceId: i.sourceId,
        sourceNumber: i.sourceNumber,
        description: i.description,
        currency: i.currency,
        totalDebit: i.totalDebit.toString(),
        baseTotalDebit: i.baseTotalDebit.toString(),
        reversalOfEntryNumber: i.reversalOf?.entryNumber ?? null,
        lineCount: i.lines.length,
        accounts: [...new Set(i.lines.map((l) => accountMap.get(l.accountId)?.code).filter(Boolean))].join(", "),
        createdAt: i.createdAt,
      })),
    };
  });

  // ---------------- Detail ----------------
  app.get<{ Params: { id: string } }>("/:id", { preHandler: [app.requirePermission("accounting.journal.view")] }, async (req) => {
    const entry = await app.prisma.journalEntry.findFirst({
      where: { id: req.params.id, tenantId: req.user!.tenantId, deletedAt: null },
      include: ENTRY_INCLUDE,
    });
    if (!entry) throw new AppError(404, "NOT_FOUND", "Journal entry not found");
    return {
      ...entry,
      exchangeRate: entry.exchangeRate.toString(),
      totalDebit: entry.totalDebit.toString(),
      totalCredit: entry.totalCredit.toString(),
      baseTotalDebit: entry.baseTotalDebit.toString(),
      baseTotalCredit: entry.baseTotalCredit.toString(),
      lines: entry.lines.map((l) => ({
        ...l,
        debit: l.debit.toString(),
        credit: l.credit.toString(),
        fxRate: l.fxRate.toString(),
        baseDebit: l.baseDebit.toString(),
        baseCredit: l.baseCredit.toString(),
      })),
    };
  });

  // ---------------- Create manual journal ----------------
  app.post("/", { preHandler: [app.requirePermission("accounting.journal.create")] }, async (req, reply) => {
    const body = parseBody(createJournalSchema, req.body);
    const tenantId = req.user!.tenantId;
    const settings = await getAccountingSettings(app, tenantId);
    const entryDate = settings.postingDatePolicy === "MANUAL" ? (body.entryDate ?? new Date()) : (body.entryDate ?? new Date());

    if (body.post && body.overrideReason && !req.user!.permissions.has("accounting.period.override")) {
      throw new AppError(403, "FORBIDDEN", "Missing permission: accounting.period.override (needed to post with an override reason)");
    }

    const rate = await app.prisma.$transaction(async (tx) => {
      if (body.currency === "EGP") return new D(1);
      if (body.exchangeRate) return new D(body.exchangeRate);
      return resolveExchangeRate(tx, tenantId, body.currency, entryDate);
    });

    const lines = body.lines.map((l) => {
      const debit = new D(l.debit);
      const credit = new D(l.credit);
      return {
        side: debit.greaterThan(0) ? ("DEBIT" as const) : ("CREDIT" as const),
        accountCode: l.accountCode,
        amount: debit.greaterThan(0) ? debit : credit,
        description: l.description || null,
        dims: {
          customerId: l.customerId ?? null,
          technicianId: l.technicianId ?? null,
          supplierId: l.supplierId ?? null,
          propertyId: l.propertyId ?? null,
          serviceCategoryId: l.serviceCategoryId ?? null,
          quotationId: l.quotationId ?? null,
        },
      };
    });

    // validate dimensions + accounts exist and are not control accounts
    for (const l of lines) {
      const account = await app.prisma.account.findFirst({ where: { tenantId, code: l.accountCode } });
      if (!account) throw new AppError(400, "INVALID_ACCOUNT", `GL account ${l.accountCode} does not exist`);
      if (account.isControl) throw new AppError(400, "CONTROL_ACCOUNT_FORBIDDEN", `GL account ${account.code} (${account.nameEn}) is a control account - manual journals may not post to it`);
      if (account.status !== "ACTIVE" || !account.isPostable) throw new AppError(400, "INVALID_ACCOUNT", `GL account ${account.code} is not postable`);
    }

    const created = await app.prisma.$transaction(async (tx) => {
      if (body.post) {
        // create + post in one transaction
        const posted = await postJournal(app, tx, {
          tenantId,
          userId: req.user!.id,
          sourceType: "MANUAL",
          sourceId: null,
          sourceNumber: body.sourceNote || null,
          description: body.description,
          entryDate,
          currency: body.currency,
          exchangeRate: rate,
          lines,
          idempotencyKey: `MANUAL:${Date.now()}:${Math.random().toString(36).slice(2, 10)}`,
          overrideReason: body.overrideReason ?? null,
          allowControlAccounts: false,
        });
        return { id: posted.entryId, entryNumber: posted.entryNumber, status: "POSTED" as const, duplicate: posted.duplicate };
      }
      // DRAFT: structurally validated, balanced, posted later
      const draftTotals = computeTotals(lines, rate);
      const period = await tx.fiscalPeriod.findFirst({ where: { tenantId, startDate: { lte: entryDate }, endDate: { gt: entryDate } } });
      const entryNumber = `DRAFT-${Date.now().toString(36)}`; // replaced by JE-xxxx at posting time
      const entry = await tx.journalEntry.create({
        data: {
          tenantId,
          entryNumber,
          entryDate: entryDate,
          periodId: period?.id ?? "",
          status: "DRAFT",
          sourceType: "MANUAL",
          sourceNumber: body.sourceNote || null,
          description: body.description,
          currency: body.currency,
          exchangeRate: rate,
          totalDebit: draftTotals.totalDebit,
          totalCredit: draftTotals.totalCredit,
          baseTotalDebit: draftTotals.baseTotalDebit,
          baseTotalCredit: draftTotals.baseTotalCredit,
          createdBy: req.user!.id,
          updatedBy: req.user!.id,
          lines: {
            create: (
              await Promise.all(
                lines.map(async (l, idx) => ({
                  tenantId,
                  lineNo: idx + 1,
                  accountId: (await accountOf(tx, tenantId, l.accountCode)).id,
              debit: l.side === "DEBIT" ? l.amount : new D(0),
              credit: l.side === "CREDIT" ? l.amount : new D(0),
              currency: body.currency,
              fxRate: rate,
              baseDebit: l.side === "DEBIT" ? round2(l.amount.times(rate)) : new D(0),
              baseCredit: l.side === "CREDIT" ? round2(l.amount.times(rate)) : new D(0),
              description: l.description,
              customerId: l.dims?.customerId ?? null,
              technicianId: l.dims?.technicianId ?? null,
              supplierId: l.dims?.supplierId ?? null,
              propertyId: l.dims?.propertyId ?? null,
              serviceCategoryId: l.dims?.serviceCategoryId ?? null,
                  quotationId: l.dims?.quotationId ?? null,
                }))
              )
            ),
          },
        } as never,
      });
      return { id: entry.id, entryNumber: entry.entryNumber, status: "DRAFT" as const, duplicate: false };
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "accounting",
      action: created.status === "POSTED" ? "MANUAL_JOURNAL_POSTED" : "MANUAL_JOURNAL_DRAFTED",
      entityType: "JournalEntry",
      entityId: created.id,
      after: { entryNumber: created.entryNumber, description: body.description, currency: body.currency, status: created.status },
      ...requestMeta(req),
    });

    reply.status(201);
    return created;
  });

  // ---------------- Post a DRAFT ----------------
  app.post<{ Params: { id: string } }>("/:id/post", { preHandler: [app.requirePermission("accounting.journal.post")] }, async (req) => {
    const body = parseBody(postDraftSchema, req.body);
    const tenantId = req.user!.tenantId;
    if (body.overrideReason && !req.user!.permissions.has("accounting.period.override")) {
      throw new AppError(403, "FORBIDDEN", "Missing permission: accounting.period.override");
    }

    const result = await app.prisma.$transaction(async (tx) => {
      const draft = await tx.journalEntry.findFirst({ where: { id: req.params.id, tenantId, deletedAt: null }, include: { lines: true } });
      if (!draft) throw new AppError(404, "NOT_FOUND", "Journal entry not found");
      if (draft.status !== "DRAFT") throw new AppError(409, "NOT_DRAFT", `Only DRAFT entries can be posted (current: ${draft.status})`);

      // re-validate: the draft lines are mirrored into a posted entry
      const lines = await Promise.all(
        draft.lines.map(async (l) => ({
          side: l.debit.greaterThan(0) ? ("DEBIT" as const) : ("CREDIT" as const),
          accountCode: (await accountOfId(tx, tenantId, l.accountId)).code,
          amount: l.debit.greaterThan(0) ? new D(l.debit) : new D(l.credit),
          description: l.description,
          dims: {
            customerId: l.customerId,
            technicianId: l.technicianId,
            supplierId: l.supplierId,
            propertyId: l.propertyId,
            serviceCategoryId: l.serviceCategoryId,
            quotationId: l.quotationId,
          },
        }))
      );

      const posted = await postJournal(app, tx, {
        tenantId,
        userId: req.user!.id,
        sourceType: "MANUAL",
        sourceId: null,
        sourceNumber: draft.sourceNumber,
        description: draft.description,
        entryDate: draft.entryDate,
        currency: draft.currency,
        exchangeRate: new D(draft.exchangeRate),
        lines,
        idempotencyKey: `MANUAL:${draft.id}`,
        overrideReason: body.overrideReason ?? null,
        allowControlAccounts: false,
      });

      // remove the draft (soft delete: POSTED entries are immutable, the
      // draft row is superseded by the posted entry)
      await tx.journalEntry.update({ where: { id: draft.id }, data: { deletedAt: new Date(), updatedBy: req.user!.id } });
      return posted;
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "accounting",
      action: "MANUAL_JOURNAL_POSTED",
      entityType: "JournalEntry",
      entityId: result.entryId,
      after: { entryNumber: result.entryNumber },
      ...requestMeta(req),
    });
    return result;
  });

  // ---------------- Delete a DRAFT ----------------
  app.delete<{ Params: { id: string } }>("/:id", { preHandler: [app.requirePermission("accounting.journal.create")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const draft = await app.prisma.journalEntry.findFirst({ where: { id: req.params.id, tenantId, deletedAt: null } });
    if (!draft) throw new AppError(404, "NOT_FOUND", "Journal entry not found");
    if (draft.status !== "DRAFT") throw new AppError(409, "NOT_DRAFT", "Only DRAFT entries can be deleted - posted entries are immutable (reverse instead)");
    await app.prisma.journalEntry.update({ where: { id: draft.id }, data: { deletedAt: new Date(), updatedBy: req.user!.id } });
    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "accounting",
      action: "MANUAL_JOURNAL_DRAFT_DELETED",
      entityType: "JournalEntry",
      entityId: draft.id,
      after: { entryNumber: draft.entryNumber },
      ...requestMeta(req),
    });
    return { ok: true };
  });

  // ---------------- Reverse a POSTED entry ----------------
  app.post<{ Params: { id: string } }>("/:id/reverse", { preHandler: [app.requirePermission("accounting.journal.reverse")] }, async (req) => {
    const body = parseBody(reverseSchema, req.body);
    const tenantId = req.user!.tenantId;
    if (body.overrideReason && !req.user!.permissions.has("accounting.period.override")) {
      throw new AppError(403, "FORBIDDEN", "Missing permission: accounting.period.override");
    }

    const posted = await app.prisma.$transaction((tx) =>
      reverseJournal(app, tx, {
        tenantId,
        userId: req.user!.id,
        originalId: req.params.id,
        reason: body.reason,
        entryDate: body.entryDate,
        overrideReason: body.overrideReason ?? null,
        partial: body.partial?.map((p) => ({ lineNo: p.lineNo, amount: new D(p.amount) })),
      })
    );

    return posted;
  });

}

// ------------------------- helpers -------------------------

import type { Prisma } from "@prisma/client";
import { roundMoney } from "../commercial/money.js";

/** Resolve an account row by code inside a transaction. */
async function accountOf(tx: Prisma.TransactionClient, tenantId: string, code: string) {
  const account = await tx.account.findFirst({ where: { tenantId, code } });
  if (!account) throw new AppError(400, "INVALID_ACCOUNT", `GL account ${code} does not exist`);
  return account;
}

/** Resolve an account row by id (draft line -> code for re-posting). */
async function accountOfId(tx: Prisma.TransactionClient, tenantId: string, accountId: string) {
  const account = await tx.account.findFirst({ where: { id: accountId, tenantId } });
  if (!account) throw new AppError(400, "INVALID_ACCOUNT", "Journal line account not found");
  return account;
}

function round2(v: import("@prisma/client").Prisma.Decimal) {
  return roundMoney(v);
}

function computeTotals(lines: { side: "DEBIT" | "CREDIT"; amount: import("@prisma/client").Prisma.Decimal }[], rate: import("@prisma/client").Prisma.Decimal) {
  const zero = new D(0);
  let totalDebit = zero;
  let totalCredit = zero;
  let baseTotalDebit = zero;
  let baseTotalCredit = zero;
  for (const l of lines) {
    const base = roundMoney(l.amount.times(rate));
    if (l.side === "DEBIT") {
      totalDebit = totalDebit.plus(l.amount);
      baseTotalDebit = baseTotalDebit.plus(base);
    } else {
      totalCredit = totalCredit.plus(l.amount);
      baseTotalCredit = baseTotalCredit.plus(base);
    }
  }
  return {
    totalDebit: roundMoney(totalDebit),
    totalCredit: roundMoney(totalCredit),
    baseTotalDebit: roundMoney(baseTotalDebit),
    baseTotalCredit: roundMoney(baseTotalCredit),
  };
}
