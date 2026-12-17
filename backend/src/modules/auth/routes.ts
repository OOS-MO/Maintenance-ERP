// ============================================================
// /api/auth - Authentication routes
// login (rate-limited, lockout), refresh (rotation), logout,
// me, change-password.
// ============================================================
import type { FastifyInstance } from "fastify";
import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { AppError } from "../../plugins/errors.js";
import { invalidatePermissionsFor } from "../../plugins/auth.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { getAuthSettings } from "../../services/settings.js";
import { passwordPolicySchema } from "../../services/passwords.js";
import { env } from "../../config/env.js";

const loginSchema = z.object({
  email: z.string().email().max(160).transform((s) => s.toLowerCase().trim()),
  password: z.string().min(1).max(128),
  // Optional tenant disambiguation (PART 02 tenant-ready login):
  // when the same email exists in more than one tenant, callers must
  // specify which tenant they are logging into.
  tenantSlug: z.string().trim().max(60).optional(),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(1).max(128),
});

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

const REFRESH_COOKIE = "oos_refresh";

export default async function authRoutes(app: FastifyInstance) {
  // ---------------- Login ----------------
  app.post(
    "/login",
    {
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    },
    async (req, reply) => {
      const body = loginSchema.parse(req.body);
      const meta = requestMeta(req);

      // Tenant resolution (PART 02): explicit slug wins; otherwise the
      // user is located across tenants. Single-tenant deployments keep
      // the exact PART 01 behavior; ambiguous emails (multi-tenant) must
      // send tenantSlug.
      let tenant: { id: string } | null;
      let user: Prisma.UserGetPayload<Record<string, never>> | null;
      if (body.tenantSlug) {
        tenant = await app.prisma.tenant.findUnique({ where: { slug: body.tenantSlug } });
        if (!tenant) throw new AppError(400, "UNKNOWN_TENANT", "Unknown tenant");
        user = await app.prisma.user.findFirst({
          where: { tenantId: tenant.id, email: body.email, deletedAt: null },
        });
      } else {
        const candidates = await app.prisma.user.findMany({
          where: { email: body.email, deletedAt: null },
          orderBy: { createdAt: "asc" },
        });
        if (candidates.length > 1) {
          throw new AppError(400, "AMBIGUOUS_EMAIL", "This email exists in more than one tenant - provide tenantSlug");
        }
        user = candidates[0] ?? null;
        tenant = user ? await app.prisma.tenant.findUnique({ where: { id: user.tenantId } }) : await app.prisma.tenant.findFirst({ where: { isDefault: true } });
      }
      if (!tenant) throw new AppError(500, "NO_TENANT", "No default tenant configured - run the seed");
      const fail = async (reason: string, extra: Record<string, unknown> = {}) => {
        await writeAudit(app, {
          tenantId: tenant.id,
          module: "auth",
          action: "LOGIN_FAILED",
          entityType: "User",
          entityId: user?.id ?? null,
          after: { email: body.email, reason, ...extra },
          ...meta,
        });
      };

      if (!user) {
        await fail("unknown_user");
        throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password");
      }

      if (user.lockedUntil && user.lockedUntil > new Date()) {
        await fail("account_locked");
        throw new AppError(423, "ACCOUNT_LOCKED", "Account temporarily locked due to failed login attempts");
      }

      const ok = await bcrypt.compare(body.password, user.passwordHash);
      if (!ok) {
        const settings = await getAuthSettings(app, tenant.id);
        const failed = user.failedLoginCount + 1;
        const locked = failed >= settings.maxFailedLogins;
        await app.prisma.user.update({
          where: { id: user.id },
          data: {
            failedLoginCount: locked ? 0 : failed,
            lockedUntil: locked ? new Date(Date.now() + settings.lockoutMinutes * 60_000) : null,
          },
        });
        await fail("bad_password", { failedLoginCount: failed, locked });
        throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password");
      }

      if (!user.isActive) {
        await fail("inactive_user");
        throw new AppError(403, "ACCOUNT_DISABLED", "Account is disabled - contact an administrator");
      }

      // Housekeeping: purge expired sessions
      await app.prisma.session.deleteMany({ where: { expiresAt: { lt: new Date() } } });

      const settings = await getAuthSettings(app, tenant.id);

      // Create a session (hashed refresh token at rest)
      const refreshToken = randomBytes(48).toString("hex");
      const session = await app.prisma.session.create({
        data: {
          userId: user.id,
          refreshHash: sha256(refreshToken),
          ip: meta.ip,
          userAgent: meta.userAgent,
          expiresAt: new Date(Date.now() + settings.refreshTokenTtlDays * 86_400_000),
        },
      });

      const accessToken = app.jwt.sign(
        { sub: user.id, tid: user.tenantId, sid: session.id },
        { expiresIn: `${settings.accessTokenTtlMinutes}m` }
      );

      await app.prisma.user.update({
        where: { id: user.id },
        data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date() },
      });

      reply.setCookie(REFRESH_COOKIE, refreshToken, {
        path: "/api/auth",
        httpOnly: true,
        sameSite: "lax",
        secure: env.isProduction,
        maxAge: settings.refreshTokenTtlDays * 86_400,
      });

      await writeAudit(app, {
        tenantId: user.tenantId,
        userId: user.id,
        module: "auth",
        action: "LOGIN_SUCCESS",
        entityType: "User",
        entityId: user.id,
        ...meta,
      });

      const roles = await app.prisma.userRole.findMany({
        where: { userId: user.id },
        include: { role: true },
      });

      return {
        accessToken,
        user: {
          id: user.id,
          email: user.email,
          fullName: user.fullName,
          mustChangePassword: user.mustChangePassword,
          roles: roles.map((r) => ({ code: r.role.code, name: r.role.name })),
        },
      };
    }
  );

  // ---------------- Refresh (rotate) ----------------
  app.post("/refresh", async (req, reply) => {
    const token = req.cookies[REFRESH_COOKIE];
    if (!token) throw new AppError(401, "UNAUTHORIZED", "No refresh session");

    const session = await app.prisma.session.findUnique({
      where: { refreshHash: sha256(token) },
      include: { user: true },
    });
    if (!session || session.revokedAt || session.expiresAt <= new Date()) {
      throw new AppError(401, "UNAUTHORIZED", "Session expired - please log in again");
    }
    if (session.user.deletedAt || !session.user.isActive) {
      throw new AppError(401, "UNAUTHORIZED", "Account is not active");
    }

    const settings = await getAuthSettings(app, session.user.tenantId);

    // Rotate the refresh token
    const newRefresh = randomBytes(48).toString("hex");
    const expiresAt = new Date(Date.now() + settings.refreshTokenTtlDays * 86_400_000);
    await app.prisma.session.update({
      where: { id: session.id },
      data: { refreshHash: sha256(newRefresh), expiresAt, lastUsedAt: new Date() },
    });

    const accessToken = app.jwt.sign(
      { sub: session.user.id, tid: session.user.tenantId, sid: session.id },
      { expiresIn: `${settings.accessTokenTtlMinutes}m` }
    );

    reply.setCookie(REFRESH_COOKIE, newRefresh, {
      path: "/api/auth",
      httpOnly: true,
      sameSite: "lax",
      secure: env.isProduction,
      maxAge: settings.refreshTokenTtlDays * 86_400,
    });

    return { accessToken };
  });

  // ---------------- Logout ----------------
  app.post("/logout", async (req, reply) => {
    const token = req.cookies[REFRESH_COOKIE];
    if (token) {
      const session = await app.prisma.session.findUnique({ where: { refreshHash: sha256(token) } });
      if (session && !session.revokedAt) {
        await app.prisma.session.update({ where: { id: session.id }, data: { revokedAt: new Date() } });
      }
    }
    reply.clearCookie(REFRESH_COOKIE, { path: "/api/auth" });
    return { ok: true };
  });

  // ---------------- Me ----------------
  app.get("/me", { preHandler: [app.authenticate] }, async (req) => {
    const u = req.user!;
    return {
      id: u.id,
      email: u.email,
      fullName: u.fullName,
      mustChangePassword: u.mustChangePassword,
      roles: u.roleCodes,
      permissions: [...u.permissions],
    };
  });

  // ---------------- Change password ----------------
  app.post("/change-password", { preHandler: [app.authenticate] }, async (req, reply) => {
    const body = changePasswordSchema.parse(req.body);
    const auth = req.user!;
    const user = await app.prisma.user.findFirst({ where: { id: auth.id, deletedAt: null } });
    if (!user) throw new AppError(401, "UNAUTHORIZED", "Account not found");

    const ok = await bcrypt.compare(body.currentPassword, user.passwordHash);
    if (!ok) throw new AppError(400, "WRONG_PASSWORD", "Current password is incorrect");

    const settings = await getAuthSettings(app, user.tenantId);
    const policy = passwordPolicySchema(settings.passwordMinLength, settings.passwordRequireUpperLowerDigit);
    policy.parse(body.newPassword); // throws ZodError -> 400 VALIDATION_ERROR

    await app.prisma.user.update({
      where: { id: user.id },
      data: { passwordHash: await bcrypt.hash(body.newPassword, 10), mustChangePassword: false, updatedAt: new Date() },
    });

    // Revoke every OTHER session (all sessions except the current one)
    await app.prisma.session.updateMany({
      where: { userId: user.id, id: { not: auth.sessionId }, revokedAt: null },
      data: { revokedAt: new Date() },
    });

    invalidatePermissionsFor(user.id);
    await writeAudit(app, {
      tenantId: user.tenantId,
      userId: user.id,
      module: "auth",
      action: "PASSWORD_CHANGED",
      entityType: "User",
      entityId: user.id,
      ...requestMeta(req),
    });

    return { ok: true };
  });
}
