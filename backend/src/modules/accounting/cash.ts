// ============================================================
// PART 05 - Module E: Cash, Bank & Technician Clearing
//
//  GET    /api/accounting/cash-accounts            cash/bank accounts + GL balances
//  POST   /api/accounting/cash-accounts            create cash/bank account
//  GET    /api/accounting/clearing                 clearing balance +
//                                                reconciliation invariant
//                                                (fees - remittances)
//  GET    /api/accounting/remittances              remittance list
//  POST   /api/accounting/remittances              record remittance (DRAFT)
//                                                fee references must
//                                                match the technician's
//                                                outstanding fees
//  POST   /api/accounting/remittances/:id/receive  mark RECEIVED -> posts
//                                                Dr Cash/Bank / Cr Clearing
//  POST   /api/accounting/remittances/:id/cancel  cancel a DRAFT
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { listQuerySchema, buildOrderBy, pageWindow, parseBody } from "../../services/list-query.js";
import { getAccountingSettings } from "../../services/settings.js";
import { D } from "../commercial/money.js";
import { lockTenantKey } from "../commercial/shared.js";
import { allocateDocumentNumber } from "../../services/numbering.js";
import { recordEvent, processEvent, type Decimal } from "./engine.js";
import "./handlers.js";

const cashAccountSchema = z.object({
  kind: z.enum(["CASH", "BANK"]),
  code: z.string().trim().min(1).max(20),
  nameEn: z.string().trim().min(1).max(120),
  nameAr: z.string().trim().max(120).optional().default(""),
  accountId: z.string().min(1),
  currency: z.string().trim().length(3).transform((s) => s.toUpperCase()).default("EGP"),
});

const remittanceSchema = z.object({
  technicianId: z.string().min(1),
  amount: z.string().regex(/^\d+(\.\d{1,2})?$/, "Amount must be a positive decimal string"),
  currency: z.string().trim().length(3).transform((s) => s.toUpperCase()).default("EGP"),
  method: z.enum(["CASH", "BANK_TRANSFER"]),
  reference: z.string().trim().max(200).optional().default(""),
  notes: z.string().trim().max(2000).optional().default(""),
  feeIds: z.array(z.string()).min(1).max(500),
});

const receiveSchema = z.object({
  receivedAt: z.coerce.date().optional(),
  reference: z.string().trim().max(200).optional(),
});

export default async function cashRoutes(app: FastifyInstance) {
  // ---------------- Cash / bank accounts ----------------
  app.get("/cash-accounts", { preHandler: [app.requirePermission("accounting.cash.view")] }, async (req) => {
    const accounts = await app.prisma.cashBankAccount.findMany({
      where: { tenantId: req.user!.tenantId },
      orderBy: [{ kind: "asc" }, { code: "asc" }],
      include: { account: { select: { id: true, code: true, nameEn: true } } },
    });
    const out = [];
    for (const a of accounts) {
      const rows = await app.prisma.journalLine.aggregate({
        where: { tenantId: req.user!.tenantId, accountId: a.accountId, entry: { status: { in: ["POSTED", "REVERSED"] }, deletedAt: null } },
        _sum: { baseDebit: true, baseCredit: true },
      });
      out.push({
        ...a,
        openingBalance: a.openingBalance.toString(),
        glBalance: new D(rows._sum.baseDebit ?? 0).minus(new D(rows._sum.baseCredit ?? 0)).toString(),
      });
    }
    return out;
  });

  app.post("/cash-accounts", { preHandler: [app.requirePermission("accounting.cash.manage")] }, async (req, reply) => {
    const body = parseBody(cashAccountSchema, req.body);
    const tenantId = req.user!.tenantId;
    const account = await app.prisma.account.findFirst({ where: { id: body.accountId, tenantId, status: "ACTIVE", isPostable: true } });
    if (!account) throw new AppError(400, "INVALID_ACCOUNT", "The linked GL account does not exist or is not postable");
    if (body.kind === "CASH" && !account.isCash) throw new AppError(400, "NOT_CASH_ACCOUNT", "Link CASH entries to an isCash GL account (e.g. 1101)");
    if (body.kind === "BANK" && !account.isBank) throw new AppError(400, "NOT_BANK_ACCOUNT", "Link BANK entries to an isBank GL account (e.g. 1110)");

    const created = await app.prisma.$transaction(async (tx) => {
      const existing = await tx.cashBankAccount.findFirst({ where: { tenantId, code: body.code } });
      if (existing) throw new AppError(409, "CODE_EXISTS", `Cash/bank account code ${body.code} already exists`);
      return tx.cashBankAccount.create({
        data: {
          tenantId,
          kind: body.kind,
          code: body.code,
          nameEn: body.nameEn,
          nameAr: body.nameAr || null,
          accountId: account.id,
          currency: body.currency,
          createdBy: req.user!.id,
          updatedBy: req.user!.id,
        },
      });
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "accounting",
      action: "CASH_ACCOUNT_CREATED",
      entityType: "CashBankAccount",
      entityId: created.id,
      after: { code: created.code, kind: created.kind, glAccount: account.code },
      ...requestMeta(req),
    });
    reply.status(201);
    return created;
  });

  // ---------------- Technician clearing reconciliation ----------------
  // INVARIANT (PART 05 §13, acceptance 5): clearing balance equals
  // technician-collected fees minus received remittances, exactly.
  app.get("/clearing", { preHandler: [app.requirePermission("accounting.cash.view")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const clearingAccount = await app.prisma.account.findFirst({ where: { tenantId, code: "1150" } });
    if (!clearingAccount) throw new AppError(500, "ACCOUNT_MISSING", "Technician Cash Clearing account 1150 is not seeded");

    const rows = await app.prisma.journalLine.aggregate({
      where: { tenantId, accountId: clearingAccount.id, entry: { status: { in: ["POSTED", "REVERSED"] }, deletedAt: null } },
      _sum: { baseDebit: true, baseCredit: true },
    });
    const glBalance = new D(rows._sum.baseDebit ?? 0).minus(new D(rows._sum.baseCredit ?? 0));

    const collectedAgg = await app.prisma.inspectionFee.aggregate({
      where: { tenantId, status: "COLLECTED", collectedBy: "TECHNICIAN" },
      _sum: { amount: true },
    });
    const remittedAgg = await app.prisma.technicianCashRemittance.aggregate({
      where: { tenantId, status: "RECEIVED" },
      _sum: { amount: true },
    });
    // EGP base: fees/remittances are recorded in EGP in PART 05 (the fee
    // currency is the pricing settings currency; FX fees carry a rate)
    const collected = new D(collectedAgg._sum.amount ?? 0);
    const remitted = new D(remittedAgg._sum.amount ?? 0);

    // per-technician outstanding
    const fees = await app.prisma.inspectionFee.findMany({
      where: { tenantId, status: "COLLECTED", collectedBy: "TECHNICIAN" },
      select: { id: true, technicianId: true, amount: true, feeNumber: true },
    });
    const remittedFees = await app.prisma.technicianCashRemittanceFee.findMany({
      where: { tenantId, remittance: { status: { in: ["DRAFT", "RECEIVED"] } } },
      select: { feeId: true },
    });
    const remittedFeeIds = new Set(remittedFees.map((f) => f.feeId));
    const perTechnician = new Map<string, { collected: Decimal; outstanding: Decimal }>();
    for (const fee of fees) {
      if (!fee.technicianId) continue;
      const entry = perTechnician.get(fee.technicianId) ?? { collected: new D(0), outstanding: new D(0) };
      entry.collected = entry.collected.plus(new D(fee.amount));
      if (!remittedFeeIds.has(fee.id)) entry.outstanding = entry.outstanding.plus(new D(fee.amount));
      perTechnician.set(fee.technicianId, entry);
    }
    const technicians = await app.prisma.technician.findMany({
      where: { tenantId, id: { in: [...perTechnician.keys()] } },
      select: { id: true, code: true, fullName: true },
    });
    const techMap = new Map(technicians.map((t) => [t.id, t]));

    const expected = collected.minus(remitted);
    return {
      account: { id: clearingAccount.id, code: "1150", nameEn: clearingAccount.nameEn },
      glBalance: glBalance.toString(),
      collectedTechnicianFees: collected.toString(),
      receivedRemittances: remitted.toString(),
      expectedBalance: expected.toString(),
      reconciled: glBalance.equals(expected),
      perTechnician: [...perTechnician.entries()].map(([id, v]) => ({
        technicianId: id,
        technician: techMap.get(id) ? `${techMap.get(id)!.code} ${techMap.get(id)!.fullName}` : id,
        collected: v.collected.toString(),
        outstanding: v.outstanding.toString(),
      })),
    };
  });

  // ---------------- Remittances ----------------
  app.get("/remittances", { preHandler: [app.requirePermission("accounting.cash.view")] }, async (req) => {
    const q = listQuerySchema
      .extend({ technicianId: z.string().optional(), status: z.enum(["DRAFT", "RECEIVED", "CANCELLED"]).optional() })
      .parse(req.query);
    const where = {
      tenantId: req.user!.tenantId,
      ...(q.technicianId ? { technicianId: q.technicianId } : {}),
      ...(q.status ? { status: q.status } : {}),
    };
    const [total, items] = await Promise.all([
      app.prisma.technicianCashRemittance.count({ where }),
      app.prisma.technicianCashRemittance.findMany({
        where,
        orderBy: buildOrderBy(q, { createdAt: "createdAt", remittanceNumber: "remittanceNumber" }),
        ...pageWindow(q),
        include: {
          technician: { select: { id: true, code: true, fullName: true } },
          fees: { include: { fee: { select: { id: true, feeNumber: true, amount: true } } } },
        },
      }),
    ]);
    return {
      total,
      page: q.page,
      limit: q.limit,
      items: items.map((r) => ({ ...r, amount: r.amount.toString() })),
    };
  });

  app.post("/remittances", { preHandler: [app.requirePermission("accounting.cash.remittance.record")] }, async (req, reply) => {
    const body = parseBody(remittanceSchema, req.body);
    const tenantId = req.user!.tenantId;
    const amount = new D(body.amount);
    if (!amount.greaterThan(0)) throw new AppError(400, "INVALID_AMOUNT", "Remittance amount must be positive");

    const technician = await app.prisma.technician.findFirst({ where: { id: body.technicianId, tenantId, status: "ACTIVE" } });
    if (!technician) throw new AppError(400, "INVALID_REFERENCE", "Technician does not exist or is not ACTIVE");

    // validate fees: this technician's, TECHNICIAN-collected, COLLECTED,
    // and not already tied to another remittance
    const fees = await app.prisma.inspectionFee.findMany({ where: { id: { in: body.feeIds }, tenantId } });
    const usedFeeIds = new Set(
      (await app.prisma.technicianCashRemittanceFee.findMany({ where: { tenantId, remittance: { status: { in: ["DRAFT", "RECEIVED"] } } }, select: { feeId: true } })).map((f) => f.feeId)
    );
    let selectedTotal = new D(0);
    for (const feeId of body.feeIds) {
      const fee = fees.find((f) => f.id === feeId);
      if (!fee) throw new AppError(400, "INVALID_REFERENCE", `Fee ${feeId} does not exist in this tenant`);
      if (fee.status !== "COLLECTED" || fee.collectedBy !== "TECHNICIAN" || fee.technicianId !== technician.id) {
        throw new AppError(400, "FEE_NOT_OUTSTANDING", `Fee ${fee.feeNumber} is not an outstanding technician-collected fee of ${technician.fullName}`);
      }
      if (usedFeeIds.has(fee.id)) {
        throw new AppError(409, "FEE_ALREADY_REMITTED", `Fee ${fee.feeNumber} is already tied to another remittance`);
      }
      selectedTotal = selectedTotal.plus(new D(fee.amount));
    }
    if (amount.greaterThan(selectedTotal)) {
      throw new AppError(400, "OVER_REMITTANCE", `Remittance ${amount} exceeds the selected fees' outstanding total ${selectedTotal}`);
    }

    const remittance = await app.prisma.$transaction(async (tx) => {
      await lockTenantKey(tx, `remittance:${tenantId}:${technician.id}`);
      const remittanceNumber = await allocateDocumentNumber(app, tenantId, "REMITTANCE", new Date(), tx);
      const created = await tx.technicianCashRemittance.create({
        data: {
          tenantId,
          remittanceNumber,
          technicianId: technician.id,
          amount,
          currency: body.currency,
          method: body.method,
          reference: body.reference || null,
          notes: body.notes || null,
          status: "DRAFT",
          createdBy: req.user!.id,
          updatedBy: req.user!.id,
          fees: { create: body.feeIds.map((feeId) => ({ tenantId, feeId })) },
        },
        include: { fees: { include: { fee: { select: { feeNumber: true } } } } },
      });
      return created;
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "accounting",
      action: "REMITTANCE_RECORDED",
      entityType: "TechnicianCashRemittance",
      entityId: remittance.id,
      after: { remittanceNumber: remittance.remittanceNumber, technician: technician.code, amount: amount.toString(), method: body.method, fees: body.feeIds.length },
      ...requestMeta(req),
    });
    reply.status(201);
    return { ...remittance, amount: remittance.amount.toString() };
  });

  app.post<{ Params: { id: string } }>("/remittances/:id/receive", { preHandler: [app.requirePermission("accounting.cash.remittance.record")] }, async (req) => {
    const body = parseBody(receiveSchema, req.body);
    const tenantId = req.user!.tenantId;
    const settings = await getAccountingSettings(app, tenantId);

    const remittance = await app.prisma.$transaction(async (tx) => {
      await lockTenantKey(tx, `remittance:${tenantId}`);
      const r = await tx.technicianCashRemittance.findFirst({ where: { id: req.params.id, tenantId }, include: { fees: true } });
      if (!r) throw new AppError(404, "NOT_FOUND", "Remittance not found");
      if (r.status !== "DRAFT") throw new AppError(409, "NOT_DRAFT", `Only DRAFT remittances can be received (current: ${r.status})`);

      // re-validate outstanding under the lock: fees must still be
      // technician-collected and the amount must not exceed them
      let outstanding = new D(0);
      for (const link of r.fees) {
        const fee = await tx.inspectionFee.findFirst({ where: { id: link.feeId, tenantId } });
        if (!fee || fee.status !== "COLLECTED" || fee.collectedBy !== "TECHNICIAN" || fee.technicianId !== r.technicianId) {
          throw new AppError(409, "FEE_NOT_OUTSTANDING", `A selected fee is no longer an outstanding technician-collected fee (fee ${link.feeId})`);
        }
        outstanding = outstanding.plus(new D(fee.amount));
      }
      if (new D(r.amount).greaterThan(outstanding)) {
        throw new AppError(409, "OVER_REMITTANCE", `Remittance ${r.amount} exceeds the outstanding technician-held fees (${outstanding})`);
      }

      return tx.technicianCashRemittance.update({
        where: { id: r.id },
        data: { status: "RECEIVED", receivedAt: body.receivedAt ?? new Date(), receivedBy: req.user!.id, reference: body.reference ?? r.reference, updatedBy: req.user!.id },
      });
    });

    // post Dr Cash/Bank / Cr Clearing via the event queue (same tx as the
    // status change would be ideal; the event + handler pattern keeps a
    // single posting path - the status change above is committed first)
    const eventId = await recordEvent(app.prisma, {
      tenantId,
      eventType: "TECHNICIAN_CASH_REMITTANCE",
      sourceType: "TechnicianCashRemittance",
      sourceId: remittance.id,
      sourceNumber: remittance.remittanceNumber,
      payload: { userId: req.user!.id },
      initialStatus: "PENDING",
    });
    // a RECEIVED remittance posts when auto-post is enabled; otherwise it
    // stays in the visible PENDING queue (retryable)
    if (settings.autoPost.remittances) {
      await processEvent(app, tenantId, eventId);
    }

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "accounting",
      action: "REMITTANCE_RECEIVED",
      entityType: "TechnicianCashRemittance",
      entityId: remittance.id,
      after: { remittanceNumber: remittance.remittanceNumber, receivedAt: remittance.receivedAt },
      ...requestMeta(req),
    });
    return { ...remittance, amount: remittance.amount.toString() };
  });

  app.post<{ Params: { id: string } }>("/remittances/:id/cancel", { preHandler: [app.requirePermission("accounting.cash.remittance.record")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const r = await app.prisma.technicianCashRemittance.findFirst({ where: { id: req.params.id, tenantId } });
    if (!r) throw new AppError(404, "NOT_FOUND", "Remittance not found");
    if (r.status !== "DRAFT") throw new AppError(409, "NOT_DRAFT", "Only DRAFT remittances can be cancelled");
    const updated = await app.prisma.technicianCashRemittance.update({ where: { id: r.id }, data: { status: "CANCELLED", updatedBy: req.user!.id } });
    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "accounting",
      action: "REMITTANCE_CANCELLED",
      entityType: "TechnicianCashRemittance",
      entityId: r.id,
      after: { remittanceNumber: r.remittanceNumber },
      ...requestMeta(req),
    });
    return { ...updated, amount: updated.amount.toString() };
  });
}
