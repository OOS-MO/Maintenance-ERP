// ============================================================
// PART 05 - Module A: Chart of Accounts
//
//  GET    /api/accounting/accounts      tree list (search, type)
//  POST   /api/accounting/accounts      create leaf account
//  PATCH  /api/accounting/accounts/:id  edit name/description/status
//                                       (code/type/parent immutable
//                                        once used - DB-enforced)
// Rules: only leaf, postable accounts receive lines; control accounts
// excluded from manual journals; referenced accounts are deactivated,
// never deleted.
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { parseBody } from "../../services/list-query.js";
import "./handlers.js"; // register posting handlers once for the app

const accountTypeSchema = z.enum(["ASSET", "LIABILITY", "EQUITY", "REVENUE", "EXPENSE"]);

const createAccountSchema = z
  .object({
    code: z.string().trim().regex(/^[0-9]{3,8}$/, "Account codes are 3-8 digits"),
    nameEn: z.string().trim().min(1).max(120),
    nameAr: z.string().trim().max(120).optional().default(""),
    type: accountTypeSchema,
    parentId: z.string().optional(),
    description: z.string().trim().max(400).optional().default(""),
  })
  .superRefine((v, ctx) => {
    if (!v.parentId) {
      ctx.addIssue({ code: "custom", path: ["parentId"], message: "New accounts must be created under a parent account (use the seeded tree)" });
    }
  });

const updateAccountSchema = z.object({
  nameEn: z.string().trim().min(1).max(120).optional(),
  nameAr: z.string().trim().max(120).optional(),
  description: z.string().trim().max(400).optional(),
  status: z.enum(["ACTIVE", "INACTIVE"]).optional(),
});

function normalSideOf(type: string): "DEBIT" | "CREDIT" {
  return type === "ASSET" || type === "EXPENSE" ? "DEBIT" : "CREDIT";
}

export default async function coaRoutes(app: FastifyInstance) {
  // ---------------- Tree list ----------------
  app.get("/", { preHandler: [app.requirePermission("accounting.coa.view")] }, async (req) => {
    const q = z
      .object({ q: z.string().trim().max(120).optional(), type: accountTypeSchema.optional(), status: z.enum(["ACTIVE", "INACTIVE"]).optional() })
      .parse(req.query);
    const where = {
      tenantId: req.user!.tenantId,
      ...(q.type ? { type: q.type } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.q
        ? {
            OR: [
              { code: { contains: q.q, mode: "insensitive" as const } },
              { nameEn: { contains: q.q, mode: "insensitive" as const } },
              { nameAr: { contains: q.q } },
            ],
          }
        : {}),
    };
    const accounts = await app.prisma.account.findMany({
      where,
      orderBy: [{ type: "asc" }, { code: "asc" }],
    });
    // serialize + light usage stats
    const usage = await app.prisma.journalLine.groupBy({
      by: ["accountId"],
      where: { tenantId: req.user!.tenantId },
      _count: { _all: true },
    });
    const usageMap = new Map(usage.map((u) => [u.accountId, u._count._all]));
    return accounts.map((a) => ({
      ...a,
      lineCount: usageMap.get(a.id) ?? 0,
      hasHistory: (usageMap.get(a.id) ?? 0) > 0,
    }));
  });

  // ---------------- Create leaf account ----------------
  app.post("/", { preHandler: [app.requirePermission("accounting.coa.manage")] }, async (req, reply) => {
    const body = parseBody(createAccountSchema, req.body);
    const tenantId = req.user!.tenantId;

    const parent = await app.prisma.account.findFirst({ where: { id: body.parentId, tenantId } });
    if (!parent) throw new AppError(400, "INVALID_REFERENCE", "Parent account does not exist in this tenant");
    if (parent.type !== body.type) {
      throw new AppError(400, "PARENT_TYPE_MISMATCH", `The child must share the parent's account type (${parent.type})`);
    }

    const account = await app.prisma.$transaction(async (tx) => {
      const existing = await tx.account.findFirst({ where: { tenantId, code: body.code } });
      if (existing) throw new AppError(409, "ACCOUNT_CODE_EXISTS", `Account code ${body.code} already exists`);
      return tx.account.create({
        data: {
          tenantId,
          code: body.code,
          nameEn: body.nameEn,
          nameAr: body.nameAr || null,
          type: body.type,
          parentId: parent.id,
          isPostable: true, // new leaf accounts are postable
          normalSide: normalSideOf(body.type),
          description: body.description || null,
          createdBy: req.user!.id,
          updatedBy: req.user!.id,
        },
      });
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "accounting",
      action: "ACCOUNT_CREATED",
      entityType: "Account",
      entityId: account.id,
      after: { code: account.code, nameEn: account.nameEn, type: account.type, parentId: parent.id },
      ...requestMeta(req),
    });
    reply.status(201);
    return account;
  });

  // ---------------- Edit (name/description/status only) ----------------
  app.patch<{ Params: { id: string } }>("/:id", { preHandler: [app.requirePermission("accounting.coa.manage")] }, async (req) => {
    const body = parseBody(updateAccountSchema, req.body);
    const tenantId = req.user!.tenantId;
    const before = await app.prisma.account.findFirst({ where: { id: req.params.id, tenantId } });
    if (!before) throw new AppError(404, "NOT_FOUND", "Account not found");
    if (Object.keys(body).length === 0) throw new AppError(400, "EMPTY_UPDATE", "Nothing to update");

    if (body.status === "INACTIVE") {
      // deactivating a parent with active children is rejected
      const activeChildren = await app.prisma.account.count({ where: { tenantId, parentId: before.id, status: "ACTIVE" } });
      if (activeChildren > 0) {
        throw new AppError(409, "ACCOUNT_HAS_ACTIVE_CHILDREN", "Deactivate the child accounts first (or move the lines elsewhere)");
      }
    }

    const account = await app.prisma.account.update({
      where: { id: before.id },
      data: {
        ...(body.nameEn !== undefined ? { nameEn: body.nameEn } : {}),
        ...(body.nameAr !== undefined ? { nameAr: body.nameAr || null } : {}),
        ...(body.description !== undefined ? { description: body.description || null } : {}),
        ...(body.status !== undefined ? { status: body.status } : {}),
        updatedBy: req.user!.id,
      },
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "accounting",
      action: body.status === "INACTIVE" ? "ACCOUNT_DEACTIVATED" : "ACCOUNT_UPDATED",
      entityType: "Account",
      entityId: account.id,
      before: { nameEn: before.nameEn, status: before.status },
      after: { nameEn: account.nameEn, status: account.status },
      ...requestMeta(req),
    });
    return account;
  });
}
