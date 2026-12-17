// ============================================================
// /api/dashboard - Real operational KPIs (no mock data)
// ============================================================
import type { FastifyInstance } from "fastify";

export default async function dashboardRoutes(app: FastifyInstance) {
  app.get("/summary", { preHandler: [app.requirePermission("dashboard.view")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const now = new Date();
    const dayAgo = new Date(now.getTime() - 86_400_000);
    const weekAgo = new Date(now.getTime() - 7 * 86_400_000);

    const [usersTotal, usersActive, roles, activeSessions, failedLogins24h, logins7d, recent] = await Promise.all([
      app.prisma.user.count({ where: { tenantId, deletedAt: null } }),
      app.prisma.user.count({ where: { tenantId, deletedAt: null, isActive: true } }),
      app.prisma.role.count({ where: { tenantId, deletedAt: null } }),
      app.prisma.session.count({ where: { userId: req.user!.id, revokedAt: null, expiresAt: { gt: now } } }),
      app.prisma.auditLog.count({ where: { tenantId, action: "LOGIN_FAILED", createdAt: { gte: dayAgo } } }),
      app.prisma.auditLog.count({ where: { tenantId, action: "LOGIN_SUCCESS", createdAt: { gte: weekAgo } } }),
      app.prisma.auditLog.findMany({
        where: { tenantId },
        orderBy: { createdAt: "desc" },
        take: 10,
        include: { user: { select: { fullName: true, email: true } } },
      }),
    ]);

    return {
      usersTotal,
      usersActive,
      roles,
      activeSessions,
      failedLogins24h,
      logins7d,
      recent,
    };
  });
}
