// ============================================================
// /api/rewards - Technician incentives & deductions (PART 02 §7)
//
// Business rules (documented in BUSINESS_RULES.md):
// - Amounts are ALWAYS non-negative; the record type determines the
//   financial direction: bonus/incentive types increase technician
//   payables, APPROVED_DEDUCTION decreases them, OTHER_ADJUSTMENT
//   requires an explicit direction.
// - Approval states: DRAFT -> PENDING_APPROVAL -> APPROVED/REJECTED;
//   DRAFT/PENDING_APPROVAL can be CANCELLED.
// - APPROVED records are immutable: corrections are new records
//   (authorized correction workflow), never silent edits.
// - No automatic payroll, financial deductions or journal posting in
//   PART 02. The fields prepare the Accounting PART integration.
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { getCurrencySettings } from "../../services/settings.js";
import { listQuerySchema, buildOrderBy, pageWindow, parseBody } from "../../services/list-query.js";
import type { Page } from "../../types.js";
import { assertTechnician } from "./shared.js";
import { recordEvent, processEvent } from "../accounting/engine.js";
import { getAccountingSettings } from "../../services/settings.js";

const REWARD_TYPES = [
  "PERFORMANCE_BONUS",
  "EMERGENCY_JOB_BONUS",
  "CUSTOMER_RATING_BONUS",
  "QUALITY_BONUS",
  "SPECIAL_INCENTIVE",
  "APPROVED_DEDUCTION",
  "OTHER_ADJUSTMENT",
] as const;

/** Direction implied by the record type (rule: the record type
 * determines whether the amount is an incentive or a deduction). */
function impliedDirection(recordType: (typeof REWARD_TYPES)[number], direction?: "INCREASE" | "DECREASE"): "INCREASE" | "DECREASE" {
  if (recordType === "APPROVED_DEDUCTION") return "DECREASE";
  if (recordType === "OTHER_ADJUSTMENT") {
    if (!direction) throw new AppError(400, "DIRECTION_REQUIRED", "Other adjustments require an explicit direction (INCREASE or DECREASE)");
    return direction;
  }
  return "INCREASE";
}

const REWARD_INCLUDE = {
  technician: { select: { id: true, code: true, fullName: true, technicianType: true } },
} satisfies Prisma.TechnicianRewardInclude;

const rewardListQuery = listQuerySchema.extend({
  technicianId: z.string().max(40).optional(),
  recordType: z.enum(REWARD_TYPES).optional(),
  approvalStatus: z.enum(["DRAFT", "PENDING_APPROVAL", "APPROVED", "REJECTED", "CANCELLED"]).optional(),
  currency: z.string().length(3).optional(),
});

const createRewardSchema = z.object({
  technicianId: z.string().min(1, "Select a technician"),
  recordType: z.enum(REWARD_TYPES),
  amount: z.coerce.number().min(0, "Amounts must be non-negative").max(1_000_000_000),
  currency: z.string().trim().length(3).transform((s) => s.toUpperCase()).optional(),
  direction: z.enum(["INCREASE", "DECREASE"]).optional(),
  reason: z.string().trim().max(1000).optional().default(""),
  relatedWorkOrderRef: z.string().trim().max(60).optional().default(""),
  notes: z.string().trim().max(2000).optional().default(""),
  submit: z.boolean().optional().default(false),
});

const updateRewardSchema = z.object({
  recordType: z.enum(REWARD_TYPES).optional(),
  amount: z.coerce.number().min(0, "Amounts must be non-negative").max(1_000_000_000).optional(),
  currency: z.string().trim().length(3).transform((s) => s.toUpperCase()).optional(),
  direction: z.enum(["INCREASE", "DECREASE"]).optional(),
  reason: z.string().trim().max(1000).optional(),
  relatedWorkOrderRef: z.string().trim().max(60).optional(),
  notes: z.string().trim().max(2000).optional(),
});

function serialize(r: Prisma.TechnicianRewardGetPayload<{ include: typeof REWARD_INCLUDE }>) {
  return { ...r, amount: r.amount.toNumber(), effectiveDirection: impliedDirection(r.recordType, r.direction ?? undefined) };
}

export default async function rewardRoutes(app: FastifyInstance) {
  // ---------------- List (all technicians; incentives page) --------
  app.get("/", { preHandler: [app.requirePermission("technicians.rewards.read")] }, async (req): Promise<Page<unknown>> => {
    const q = rewardListQuery.parse(req.query);
    const where: Prisma.TechnicianRewardWhereInput = {
      tenantId: req.user!.tenantId,
      ...(q.technicianId ? { technicianId: q.technicianId } : {}),
      ...(q.recordType ? { recordType: q.recordType } : {}),
      ...(q.approvalStatus ? { approvalStatus: q.approvalStatus } : {}),
      ...(q.currency ? { currency: q.currency } : {}),
    };
    const [total, items] = await Promise.all([
      app.prisma.technicianReward.count({ where }),
      app.prisma.technicianReward.findMany({
        where,
        include: REWARD_INCLUDE,
        orderBy: buildOrderBy(q, { createdAt: "createdAt", amount: "amount", recordType: "recordType" }),
        ...pageWindow(q),
      }),
    ]);
    return { items: items.map(serialize), total, page: q.page, limit: q.limit };
  });

  // ---------------- Get one ----------------
  app.get<{ Params: { id: string } }>("/:id", { preHandler: [app.requirePermission("technicians.rewards.read")] }, async (req) => {
    const r = await app.prisma.technicianReward.findFirst({
      where: { id: req.params.id, tenantId: req.user!.tenantId },
      include: REWARD_INCLUDE,
    });
    if (!r) throw new AppError(404, "NOT_FOUND", "Record not found");
    // PART 05: accounting section (POSTED / FAILED / PENDING_POLICY)
    const events = await app.prisma.accountingEvent.findMany({
      where: { tenantId: req.user!.tenantId, sourceType: "TechnicianReward", sourceId: r.id },
      orderBy: { createdAt: "asc" },
      include: { journalEntry: { select: { id: true, entryNumber: true, status: true, entryDate: true } } },
    });
    return {
      ...serialize(r),
      accounting: events.map((e) => ({ id: e.id, eventType: e.eventType, status: e.status, journalEntry: e.journalEntry ? { id: e.journalEntry.id, entryNumber: e.journalEntry.entryNumber, status: e.journalEntry.status } : null, lastError: e.lastError })),
    };
  });

  // ---------------- Create ----------------
  app.post("/", { preHandler: [app.requirePermission("technicians.rewards.create")] }, async (req, reply) => {
    const body = parseBody(createRewardSchema, req.body);
    const tenantId = req.user!.tenantId;
    const technician = await assertTechnician(app, tenantId, body.technicianId);

    const currencySettings = await getCurrencySettings(app, tenantId);
    const currency = body.currency ?? currencySettings.baseCurrency;
    if (!currencySettings.enabledCurrencies.includes(currency)) {
      throw new AppError(400, "INVALID_CURRENCY", `Currency ${currency} is not enabled (enabled: ${currencySettings.enabledCurrencies.join(", ")})`);
    }
    impliedDirection(body.recordType, body.direction); // validates direction requirement

    const reward = await app.prisma.technicianReward.create({
      data: {
        tenantId,
        technicianId: technician.id,
        recordType: body.recordType,
        amount: body.amount,
        currency,
        direction: body.recordType === "OTHER_ADJUSTMENT" ? (body.direction ?? null) : null,
        reason: body.reason || null,
        relatedWorkOrderRef: body.relatedWorkOrderRef || null,
        approvalStatus: body.submit ? "PENDING_APPROVAL" : "DRAFT",
        notes: body.notes || null,
        createdBy: req.user!.id,
        updatedBy: req.user!.id,
      },
      include: REWARD_INCLUDE,
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "technicians",
      action: "REWARD_CREATED",
      entityType: "TechnicianReward",
      entityId: reward.id,
      after: {
        technicianId: technician.id,
        recordType: reward.recordType,
        amount: body.amount,
        currency,
        approvalStatus: reward.approvalStatus,
        relatedWorkOrderRef: reward.relatedWorkOrderRef,
      },
      ...requestMeta(req),
    });

    reply.status(201);
    return serialize(reward);
  });

  // ---------------- Update (DRAFT only) ----------------
  app.patch<{ Params: { id: string } }>("/:id", { preHandler: [app.requirePermission("technicians.rewards.create")] }, async (req) => {
    const body = parseBody(updateRewardSchema, req.body);
    const tenantId = req.user!.tenantId;
    const before = await app.prisma.technicianReward.findFirst({ where: { id: req.params.id, tenantId } });
    if (!before) throw new AppError(404, "NOT_FOUND", "Record not found");
    if (before.approvalStatus !== "DRAFT") {
      throw new AppError(
        409,
        "REWARD_IMMUTABLE",
        `Only draft records can be edited (${before.approvalStatus} records are immutable). Create a correction record instead.`
      );
    }
    if (body.currency) {
      const currencySettings = await getCurrencySettings(app, tenantId);
      if (!currencySettings.enabledCurrencies.includes(body.currency)) {
        throw new AppError(400, "INVALID_CURRENCY", `Currency ${body.currency} is not enabled`);
      }
    }
    const nextType = body.recordType ?? before.recordType;
    impliedDirection(nextType, body.direction ?? (before.direction ?? undefined));

    const reward = await app.prisma.technicianReward.update({
      where: { id: before.id },
      data: {
        updatedBy: req.user!.id,
        ...(body.recordType !== undefined ? { recordType: body.recordType } : {}),
        ...(body.amount !== undefined ? { amount: body.amount } : {}),
        ...(body.currency !== undefined ? { currency: body.currency } : {}),
        ...(nextType === "OTHER_ADJUSTMENT"
          ? { direction: body.direction ?? before.direction ?? null }
          : { direction: null }),
        ...(body.reason !== undefined ? { reason: body.reason || null } : {}),
        ...(body.relatedWorkOrderRef !== undefined ? { relatedWorkOrderRef: body.relatedWorkOrderRef || null } : {}),
        ...(body.notes !== undefined ? { notes: body.notes || null } : {}),
      },
      include: REWARD_INCLUDE,
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "technicians",
      action: "REWARD_UPDATED",
      entityType: "TechnicianReward",
      entityId: reward.id,
      before: { recordType: before.recordType, amount: before.amount.toNumber(), currency: before.currency },
      after: { recordType: reward.recordType, amount: reward.amount.toNumber(), currency: reward.currency },
      ...requestMeta(req),
    });

    return serialize(reward);
  });

  // ---------------- Workflow transitions ----------------
  async function transition(req: { params: { id: string }; user: { id: string; tenantId: string }; ip: string; headers: Record<string, unknown> }, target: "PENDING_APPROVAL" | "APPROVED" | "REJECTED" | "CANCELLED") {
    const tenantId = req.user.tenantId;
    const before = await app.prisma.technicianReward.findFirst({ where: { id: req.params.id, tenantId } });
    if (!before) throw new AppError(404, "NOT_FOUND", "Record not found");

    const allowed: Record<typeof target, string[]> = {
      PENDING_APPROVAL: ["DRAFT"],
      APPROVED: ["PENDING_APPROVAL"],
      REJECTED: ["PENDING_APPROVAL"],
      CANCELLED: ["DRAFT", "PENDING_APPROVAL"],
    };
    if (!allowed[target].includes(before.approvalStatus)) {
      throw new AppError(409, "INVALID_TRANSITION", `Cannot move a ${before.approvalStatus} record to ${target}`);
    }

    let eventId: string | null = null;
    const reward = await app.prisma.$transaction(async (tx) => {
      const reward = await tx.technicianReward.update({
        where: { id: before.id },
        data: {
          approvalStatus: target,
          approvedBy: target === "APPROVED" || target === "REJECTED" ? req.user.id : before.approvedBy,
          approvalDate: target === "APPROVED" || target === "REJECTED" ? new Date() : before.approvalDate,
          updatedBy: req.user.id,
        },
        include: REWARD_INCLUDE,
      });
      if (target === "APPROVED") {
        // PART 05 (Q6, autoPost.technicianRewards = true): approved
        // incentives/deductions post automatically. Direction follows the
        // record type (same rule as the financial direction above).
        const direction = impliedDirection(before.recordType, before.direction ?? undefined);
        eventId = await recordEvent(tx, {
          tenantId,
          eventType: direction === "INCREASE" ? "TECHNICIAN_REWARD_INCENTIVE" : "TECHNICIAN_REWARD_DEDUCTION",
          sourceType: "TechnicianReward",
          sourceId: before.id,
          sourceNumber: before.relatedWorkOrderRef,
          payload: { userId: req.user.id },
        });
      }
      return reward;
    });
    // processed immediately after commit when auto-post is enabled (Q6)
    if (eventId) {
      const settings = await getAccountingSettings(app, tenantId);
      if (settings.autoPost.technicianRewards) {
        await processEvent(app, tenantId, eventId);
      }
    }

    await writeAudit(app, {
      tenantId,
      userId: req.user.id,
      module: "technicians",
      action: `REWARD_${target}`,
      entityType: "TechnicianReward",
      entityId: reward.id,
      before: { approvalStatus: before.approvalStatus },
      after: { approvalStatus: reward.approvalStatus, approvedBy: reward.approvedBy },
      ...requestMeta(req as never),
    });

    return serialize(reward);
  }

  app.post<{ Params: { id: string } }>("/:id/submit", { preHandler: [app.requirePermission("technicians.rewards.create")] }, async (req) => transition(req, "PENDING_APPROVAL"));
  app.post<{ Params: { id: string } }>("/:id/approve", { preHandler: [app.requirePermission("technicians.rewards.approve")] }, async (req) => transition(req, "APPROVED"));
  app.post<{ Params: { id: string } }>("/:id/reject", { preHandler: [app.requirePermission("technicians.rewards.approve")] }, async (req) => transition(req, "REJECTED"));
  app.post<{ Params: { id: string } }>("/:id/cancel", { preHandler: [app.requirePermission("technicians.rewards.create")] }, async (req) => transition(req, "CANCELLED"));
}
