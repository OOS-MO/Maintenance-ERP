// ============================================================
// /api/roles - Roles & permissions management (RBAC)
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../../plugins/errors.js";
import { invalidatePermissionsFor } from "../../plugins/auth.js";
import { writeAudit, requestMeta } from "../../services/audit.js";

const createRoleSchema = z.object({
  code: z.string().min(2).max(40).regex(/^[A-Z][A-Z0-9_]*$/, "Code must be UPPERCASE letters/digits/underscore"),
  name: z.string().min(2).max(80),
  description: z.string().max(200).optional().default(""),
  permissionCodes: z.array(z.string().min(1)).default([]),
});

const updateRoleSchema = z.object({
  name: z.string().min(2).max(80).optional(),
  description: z.string().max(200).optional(),
  permissionCodes: z.array(z.string().min(1)).optional(),
});

export default async function rolesRoutes(app: FastifyInstance) {
  // ---------------- Permission catalog ----------------
  app.get("/permissions", { preHandler: [app.requirePermission("roles.read")] }, async () => {
    return app.prisma.permission.findMany({ orderBy: [{ module: "asc" }, { code: "asc" }] });
  });

  // ---------------- List ----------------
  app.get("/", { preHandler: [app.requirePermission("roles.read")] }, async (req) => {
    const roles = await app.prisma.role.findMany({
      where: { tenantId: req.user!.tenantId, deletedAt: null },
      orderBy: { createdAt: "asc" },
      include: { permissions: { include: { permission: true } }, _count: { select: { users: true } } },
    });
    return {
      items: roles.map((r) => ({
        id: r.id,
        code: r.code,
        name: r.name,
        description: r.description,
        isSystem: r.isSystem,
        userCount: r._count.users,
        permissions: r.permissions.map((p) => p.permission.code).sort(),
      })),
    };
  });

  // ---------------- Create ----------------
  app.post("/", { preHandler: [app.requirePermission("roles.create")] }, async (req, reply) => {
    const body = createRoleSchema.parse(req.body);
    const tenantId = req.user!.tenantId;
    const exists = await app.prisma.role.findFirst({ where: { tenantId, code: body.code, deletedAt: null } });
    if (exists) throw new AppError(409, "DUPLICATE", "A role with this code already exists");

    const role = await app.prisma.$transaction(async (tx) => {
      const created = await tx.role.create({
        data: {
          tenantId,
          code: body.code,
          name: body.name,
          description: body.description || null,
          createdBy: req.user!.id,
          updatedBy: req.user!.id,
        },
      });
      // permission sync inside the transaction
      const perms = await tx.permission.findMany({ where: { code: { in: body.permissionCodes } } });
      if (perms.length !== new Set(body.permissionCodes).size) {
        throw new AppError(400, "PERMISSION_NOT_FOUND", "One or more permissions do not exist");
      }
      await tx.rolePermission.createMany({ data: perms.map((p) => ({ roleId: created.id, permissionId: p.id })) });
      return created;
    });

    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "roles",
      action: "ROLE_CREATED",
      entityType: "Role",
      entityId: role.id,
      after: { code: role.code, name: role.name, permissions: body.permissionCodes },
      ...requestMeta(req),
    });

    reply.status(201);
    return { id: role.id, code: role.code, name: role.name };
  });

  // ---------------- Update ----------------
  app.patch<{ Params: { id: string } }>("/:id", { preHandler: [app.requirePermission("roles.update")] }, async (req) => {
    const body = updateRoleSchema.parse(req.body);
    const tenantId = req.user!.tenantId;
    const role = await app.prisma.role.findFirst({ where: { id: req.params.id, tenantId, deletedAt: null } });
    if (!role) throw new AppError(404, "NOT_FOUND", "Role not found");
    if (role.code === "SUPER_ADMIN") {
      throw new AppError(403, "SYSTEM_ROLE_PROTECTED", "The SUPER_ADMIN role cannot be modified");
    }

    const before = {
      name: role.name,
      description: role.description,
      permissions: (await app.prisma.rolePermission.findMany({ where: { roleId: role.id }, include: { permission: true } })).map(
        (rp) => rp.permission.code
      ),
    };

    await app.prisma.$transaction(async (tx) => {
      await tx.role.update({
        where: { id: role.id },
        data: {
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.description !== undefined ? { description: body.description || null } : {}),
          updatedBy: req.user!.id,
          updatedAt: new Date(),
        },
      });
      if (body.permissionCodes) {
        const perms = await tx.permission.findMany({ where: { code: { in: body.permissionCodes } } });
        if (perms.length !== new Set(body.permissionCodes).size) {
          throw new AppError(400, "PERMISSION_NOT_FOUND", "One or more permissions do not exist");
        }
        await tx.rolePermission.deleteMany({ where: { roleId: role.id } });
        await tx.rolePermission.createMany({ data: perms.map((p) => ({ roleId: role.id, permissionId: p.id })) });
      }
    });

    invalidatePermissionsFor(); // roles may be shared by many users - flush the cache
    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "roles",
      action: "ROLE_UPDATED",
      entityType: "Role",
      entityId: role.id,
      before,
      after: { name: body.name ?? before.name, permissions: body.permissionCodes ?? before.permissions },
      ...requestMeta(req),
    });

    return { ok: true };
  });

  // ---------------- Delete ----------------
  app.delete<{ Params: { id: string } }>("/:id", { preHandler: [app.requirePermission("roles.delete")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const role = await app.prisma.role.findFirst({ where: { id: req.params.id, tenantId, deletedAt: null }, include: { _count: { select: { users: true } } } });
    if (!role) throw new AppError(404, "NOT_FOUND", "Role not found");
    if (role.isSystem) throw new AppError(403, "SYSTEM_ROLE_PROTECTED", "System roles cannot be deleted");
    if (role._count.users > 0) throw new AppError(409, "ROLE_IN_USE", "Role is still assigned to users");

    await app.prisma.role.update({ where: { id: role.id }, data: { deletedAt: new Date(), updatedBy: req.user!.id } });
    invalidatePermissionsFor();
    await writeAudit(app, {
      tenantId,
      userId: req.user!.id,
      module: "roles",
      action: "ROLE_DELETED",
      entityType: "Role",
      entityId: role.id,
      before: { code: role.code, name: role.name },
      ...requestMeta(req),
    });
    return { ok: true };
  });
}
