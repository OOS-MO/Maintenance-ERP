// ============================================================
// /api/users - User management (CRUD, roles, guards, audit)
// ============================================================
import type { FastifyInstance } from "fastify";
import bcrypt from "bcryptjs";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { AppError } from "../../plugins/errors.js";
import { invalidatePermissionsFor } from "../../plugins/auth.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { getAuthSettings } from "../../services/settings.js";
import { passwordPolicySchema, generateTempPassword } from "../../services/passwords.js";
import type { Page } from "../../types.js";

// Shared column selection for public user payloads (never exposes passwordHash)
const USER_SELECT = {
  id: true,
  email: true,
  fullName: true,
  phone: true,
  isActive: true,
  mustChangePassword: true,
  lastLoginAt: true,
  createdAt: true,
  updatedAt: true,
  roles: { select: { role: { select: { code: true, name: true } } } },
} satisfies Prisma.UserSelect;

type PublicUser = Omit<Prisma.UserGetPayload<{ select: typeof USER_SELECT }>, "roles"> & { roles: { code: string; name: string }[] };

const listQuery = z.object({
  q: z.string().trim().max(120).optional(),
  active: z.enum(["true", "false"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

const createUserSchema = z.object({
  fullName: z.string().min(2).max(120),
  email: z.string().email().max(160).transform((s) => s.toLowerCase().trim()),
  phone: z.string().max(40).optional().default(""),
  roleCodes: z.array(z.string().min(1)).min(1, "Assign at least one role"),
  password: z.string().max(128).optional(),
  isActive: z.boolean().optional().default(true),
});

const updateUserSchema = z.object({
  fullName: z.string().min(2).max(120).optional(),
  phone: z.string().max(40).optional(),
  roleCodes: z.array(z.string().min(1)).min(1).optional(),
  isActive: z.boolean().optional(),
});

const resetPasswordSchema = z.object({
  newPassword: z.string().max(128).optional(),
});

async function loadRoles(app: FastifyInstance, tenantId: string, codes: string[]) {
  const roles = await app.prisma.role.findMany({
    where: { tenantId, code: { in: codes }, deletedAt: null },
  });
  if (roles.length !== new Set(codes).size) {
    throw new AppError(400, "ROLE_NOT_FOUND", "One or more roles do not exist");
  }
  return roles;
}

/** Guard: prevent locking yourself out of the system. */
async function assertNotLastSuperAdmin(app: FastifyInstance, tenantId: string, targetUserId: string, change: { deactivate?: boolean; removeSuperAdmin?: boolean }) {
  if (!change.deactivate && !change.removeSuperAdmin) return;
  const target = await app.prisma.user.findUnique({ where: { id: targetUserId } });
  if (!target) return;
  const roles = target ? await app.prisma.userRole.findMany({ where: { userId: target.id }, include: { role: true } }) : [];
  const hasSuper = roles.some((r) => r.role.code === "SUPER_ADMIN");
  if (!hasSuper) return;
  const otherSupers = await app.prisma.user.count({
    where: {
      tenantId,
      id: { not: targetUserId },
      deletedAt: null,
      isActive: true,
      roles: { some: { role: { code: "SUPER_ADMIN" } } },
    },
  });
  if (otherSupers === 0) {
    throw new AppError(403, "LAST_SUPER_ADMIN", "The last active Super Administrator cannot be deactivated, demoted or deleted");
  }
}

export default async function usersRoutes(app: FastifyInstance) {
  // ---------------- List ----------------
  app.get("/", { preHandler: [app.requirePermission("users.read")] }, async (req): Promise<Page<PublicUser>> => {
    const q = listQuery.parse(req.query);
    const where: Prisma.UserWhereInput = {
      tenantId: req.user!.tenantId,
      deletedAt: null,
      ...(q.active ? { isActive: q.active === "true" } : {}),
      ...(q.q
        ? { OR: [{ fullName: { contains: q.q, mode: "insensitive" } }, { email: { contains: q.q, mode: "insensitive" } }] }
        : {}),
    };
    const [total, users] = await Promise.all([
      app.prisma.user.count({ where }),
      app.prisma.user.findMany({
        select: USER_SELECT,
        where,
        orderBy: { createdAt: "desc" },
        skip: (q.page - 1) * q.limit,
        take: q.limit,
      }),
    ]);
    return {
      items: users.map((u) => ({ ...u, roles: u.roles.map((r) => r.role) })),
      total,
      page: q.page,
      limit: q.limit,
    };
  });

  // ---------------- Get one ----------------
  app.get<{ Params: { id: string } }>("/:id", { preHandler: [app.requirePermission("users.read")] }, async (req, reply) => {
    const user = await app.prisma.user.findFirst({
      select: USER_SELECT,
      where: { id: req.params.id, tenantId: req.user!.tenantId, deletedAt: null },
    });
    if (!user) throw new AppError(404, "NOT_FOUND", "User not found");
    return { ...user, roles: user.roles.map((r) => r.role) };
  });

  // ---------------- Create ----------------
  app.post("/", { preHandler: [app.requirePermission("users.create")] }, async (req, reply) => {
    const body = createUserSchema.parse(req.body);
    const tenantId = req.user!.tenantId;
    const settings = await getAuthSettings(app, tenantId);
    const roles = await loadRoles(app, tenantId, body.roleCodes);

    const tempPassword = body.password ?? generateTempPassword();
    passwordPolicySchema(settings.passwordMinLength, settings.passwordRequireUpperLowerDigit).parse(tempPassword);

    const exists = await app.prisma.user.findFirst({ where: { tenantId, email: body.email, deletedAt: null } });
    if (exists) throw new AppError(409, "DUPLICATE", "A user with this email already exists");

    const user = await app.prisma.user.create({
      data: {
        tenantId,
        email: body.email,
        fullName: body.fullName,
        phone: body.phone || null,
        isActive: body.isActive,
        passwordHash: await bcrypt.hash(tempPassword, 10),
        mustChangePassword: !body.password,
        createdBy: req.user!.id,
        updatedBy: req.user!.id,
        roles: { create: roles.map((r) => ({ roleId: r.id })) },
      },
      select: USER_SELECT,
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "users",
      action: "USER_CREATED",
      entityType: "User",
      entityId: user.id,
      after: { email: user.email, fullName: user.fullName, isActive: user.isActive, roles: body.roleCodes },
      ...requestMeta(req),
    });

    reply.status(201);
    return {
      ...user,
      tempPassword: body.password ? undefined : tempPassword,
    };
  });

  // ---------------- Update ----------------
  app.patch<{ Params: { id: string } }>("/:id", { preHandler: [app.requirePermission("users.update")] }, async (req) => {
    const body = updateUserSchema.parse(req.body);
    const tenantId = req.user!.tenantId;
    const target = await app.prisma.user.findFirst({
      where: { id: req.params.id, tenantId, deletedAt: null },
      include: { roles: { include: { role: true } } },
    });
    if (!target) throw new AppError(404, "NOT_FOUND", "User not found");

    if (target.id === req.user!.id && body.isActive === false) {
      throw new AppError(403, "CANNOT_DEACTIVATE_SELF", "You cannot deactivate your own account");
    }

    const currentRoles = target.roles.map((r) => r.role.code);
    const nextRoles = body.roleCodes ?? currentRoles;
    await assertNotLastSuperAdmin(app, tenantId, target.id, {
      deactivate: body.isActive === false,
      removeSuperAdmin: currentRoles.includes("SUPER_ADMIN") && !nextRoles.includes("SUPER_ADMIN"),
    });

    const before = { fullName: target.fullName, phone: target.phone, isActive: target.isActive, roles: currentRoles };

    const user = await app.prisma.$transaction(async (tx) => {
      if (body.roleCodes) {
        await tx.userRole.deleteMany({ where: { userId: target.id } });
        const roles = await tx.role.findMany({ where: { tenantId, code: { in: body.roleCodes }, deletedAt: null } });
        if (roles.length !== new Set(body.roleCodes).size) throw new AppError(400, "ROLE_NOT_FOUND", "One or more roles do not exist");
        await tx.userRole.createMany({ data: roles.map((r) => ({ userId: target.id, roleId: r.id })) });
      }
      return tx.user.update({
        where: { id: target.id },
        data: {
          ...(body.fullName !== undefined ? { fullName: body.fullName } : {}),
          ...(body.phone !== undefined ? { phone: body.phone || null } : {}),
          ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
          updatedBy: req.user!.id,
          updatedAt: new Date(),
        },
        select: USER_SELECT,
      });
    });

    invalidatePermissionsFor(target.id);
    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "users",
      action: "USER_UPDATED",
      entityType: "User",
      entityId: target.id,
      before,
      after: { fullName: user.fullName, phone: user.phone, isActive: user.isActive, roles: nextRoles },
      ...requestMeta(req),
    });

    return user;
  });

  // ---------------- Delete (soft) ----------------
  app.delete<{ Params: { id: string } }>("/:id", { preHandler: [app.requirePermission("users.delete")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    if (req.params.id === req.user!.id) {
      throw new AppError(403, "CANNOT_DELETE_SELF", "You cannot delete your own account");
    }
    const target = await app.prisma.user.findFirst({
      where: { id: req.params.id, tenantId, deletedAt: null },
      include: { roles: { include: { role: true } } },
    });
    if (!target) throw new AppError(404, "NOT_FOUND", "User not found");

    const currentRoles = target.roles.map((r) => r.role.code);
    await assertNotLastSuperAdmin(app, tenantId, target.id, {
      deactivate: false,
      removeSuperAdmin: currentRoles.includes("SUPER_ADMIN"),
    });

    await app.prisma.$transaction([
      app.prisma.session.updateMany({ where: { userId: target.id, revokedAt: null }, data: { revokedAt: new Date() } }),
      app.prisma.user.update({
        where: { id: target.id },
        data: { deletedAt: new Date(), isActive: false, updatedBy: req.user!.id, updatedAt: new Date() },
      }),
    ]);

    invalidatePermissionsFor(target.id);
    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "users",
      action: "USER_DELETED",
      entityType: "User",
      entityId: target.id,
      before: { email: target.email, fullName: target.fullName, roles: currentRoles },
      ...requestMeta(req),
    });

    return { ok: true };
  });

  // ---------------- Admin password reset ----------------
  app.post<{ Params: { id: string } }>("/:id/reset-password", { preHandler: [app.requirePermission("users.update")] }, async (req) => {
    const body = resetPasswordSchema.parse(req.body ?? {});
    const tenantId = req.user!.tenantId;
    const target = await app.prisma.user.findFirst({ where: { id: req.params.id, tenantId, deletedAt: null } });
    if (!target) throw new AppError(404, "NOT_FOUND", "User not found");

    const settings = await getAuthSettings(app, tenantId);
    const tempPassword = body.newPassword ?? generateTempPassword();
    passwordPolicySchema(settings.passwordMinLength, settings.passwordRequireUpperLowerDigit).parse(tempPassword);

    await app.prisma.$transaction([
      app.prisma.session.updateMany({ where: { userId: target.id, revokedAt: null }, data: { revokedAt: new Date() } }),
      app.prisma.user.update({
        where: { id: target.id },
        data: { passwordHash: await bcrypt.hash(tempPassword, 10), mustChangePassword: true, updatedBy: req.user!.id, updatedAt: new Date() },
      }),
    ]);

    invalidatePermissionsFor(target.id);
    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "auth",
      action: "PASSWORD_RESET",
      entityType: "User",
      entityId: target.id,
      after: { email: target.email },
      ...requestMeta(req),
    });

    return { ok: true, tempPassword: body.newPassword ? undefined : tempPassword };
  });
}
