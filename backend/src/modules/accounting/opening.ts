// ============================================================
// PART 05 - Opening balances (Q7, confirmed): the owner provides
// cash/bank/AR/AP balances at fiscal-year start; the Opening Balance
// journal is SUPER_ADMIN-only (accounting.opening_balance.post) and is
// the single exception allowed to post into a LOCKED period.
// Control accounts ARE allowed here (that is precisely how AR/AP are
// opened).
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { parseBody } from "../../services/list-query.js";
import { D } from "../commercial/money.js";
import { postJournal, resolveExchangeRate } from "./engine.js";
import "./handlers.js";

const lineSchema = z
  .object({
    accountCode: z.string().trim().min(1).max(20),
    debit: z.string().regex(/^\d+(\.\d{1,2})?$/).default("0"),
    credit: z.string().regex(/^\d+(\.\d{1,2})?$/).default("0"),
    description: z.string().trim().max(200).optional().default(""),
  })
  .superRefine((v, ctx) => {
    const debit = new D(v.debit);
    const credit = new D(v.credit);
    if (debit.greaterThan(0) && credit.greaterThan(0)) ctx.addIssue({ code: "custom", message: "A line cannot carry both a debit and a credit" });
    if (debit.isZero() && credit.isZero()) ctx.addIssue({ code: "custom", message: "A line must carry a debit or a credit greater than zero" });
  });

const openingBalanceSchema = z.object({
  description: z.string().trim().max(200).optional().default(""),
  entryDate: z.coerce.date(),
  currency: z.string().trim().length(3).transform((s) => s.toUpperCase()).default("EGP"),
  exchangeRate: z.string().regex(/^\d+(\.\d{1,8})?$/).optional(),
  lines: z.array(lineSchema).min(2).max(500),
});

export default async function openingBalanceRoutes(app: FastifyInstance) {
  app.post("/", { preHandler: [app.requirePermission("accounting.opening_balance.post")] }, async (req, reply) => {
    const body = parseBody(openingBalanceSchema, req.body);
    const tenantId = req.user!.tenantId;

    const lines = body.lines.map((l) => {
      const debit = new D(l.debit);
      const credit = new D(l.credit);
      return {
        side: debit.greaterThan(0) ? ("DEBIT" as const) : ("CREDIT" as const),
        accountCode: l.accountCode,
        amount: debit.greaterThan(0) ? debit : credit,
        description: l.description || "Opening balance",
        dims: {},
      };
    });

    const rate = await app.prisma.$transaction(async (tx) => {
      if (body.currency === "EGP") return new D(1);
      if (body.exchangeRate) return new D(body.exchangeRate);
      return resolveExchangeRate(tx, tenantId, body.currency, body.entryDate);
    });

    const posted = await app.prisma.$transaction((tx) =>
      postJournal(app, tx, {
        tenantId,
        userId: req.user!.id,
        sourceType: "OPENING_BALANCE",
        sourceId: null,
        sourceNumber: null,
        description: body.description || "Opening balances",
        entryDate: body.entryDate,
        currency: body.currency,
        exchangeRate: rate,
        lines,
        idempotencyKey: `OPENING_BALANCE:${body.entryDate.toISOString().slice(0, 10)}`,
        openingBalance: true, // locked-period exception (Q7); control accounts allowed
      })
    );

    reply.status(201);
    return posted;
  });
}
