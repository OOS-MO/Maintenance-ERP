// ============================================================
// /api/audit - Immutable audit trail viewer
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Page } from "../../types.js";

const listQuery = z.object({
  q: z.string().trim().max(120).optional(),
  module: z.string().max(40).optional(),
  action: z.string().max(60).optional(),
  userId: z.string().max(40).optional(),
  entityType: z.string().max(60).optional(),
  entityId: z.string().max(40).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export default async function auditRoutes(app: FastifyInstance) {
  app.get("/", { preHandler: [app.requirePermission("audit.read")] }, async (req): Promise<Page<unknown>> => {
    const q = listQuery.parse(req.query);
    const where = {
      tenantId: req.user!.tenantId,
      ...(q.module ? { module: q.module } : {}),
      ...(q.action ? { action: q.action } : {}),
      ...(q.userId ? { userId: q.userId } : {}),
      ...(q.entityType ? { entityType: q.entityType } : {}),
      ...(q.entityId ? { entityId: q.entityId } : {}),
      ...(q.from || q.to
        ? {
            createdAt: {
              ...(q.from ? { gte: new Date(q.from) } : {}),
              ...(q.to ? { lte: new Date(q.to) } : {}),
            },
          }
        : {}),
    };

    const [total, rows] = await Promise.all([
      app.prisma.auditLog.count({ where }),
      app.prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (q.page - 1) * q.limit,
        take: q.limit,
        include: { user: { select: { id: true, email: true, fullName: true } } },
      }),
    ]);

    return { items: rows, total, page: q.page, limit: q.limit };
  });
}
