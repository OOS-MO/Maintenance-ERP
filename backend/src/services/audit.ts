// Audit trail service (Master Instructions §9: Audit Trails).
// Every security-relevant mutation writes an immutable AuditLog row.
import type { FastifyInstance } from "fastify";
import type { Prisma, PrismaClient } from "@prisma/client";

// Audit trail service (Master Instructions §9: Audit Trails).
// Every security-relevant mutation writes an immutable AuditLog row.
export interface AuditEntry {
  tenantId: string;
  userId?: string | null;
  module: string;
  action: string;
  entityType: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  ip?: string | null;
  userAgent?: string | null;
}

export async function writeAudit(app: FastifyInstance, entry: AuditEntry) {
  await app.prisma.auditLog.create({
    data: auditData(entry),
  });
}

/** PART 05: audit row written INSIDE the caller's transaction, so the
 * audit trail can never lag the business change (transactional posting
 * rule: journal + lines + link + audit + postedAt in ONE transaction). */
export async function writeAuditOn(db: PrismaClient | Prisma.TransactionClient, entry: AuditEntry) {
  await db.auditLog.create({
    data: auditData(entry),
  });
}

function auditData(entry: AuditEntry) {
  return {
    tenantId: entry.tenantId,
    userId: entry.userId ?? null,
    module: entry.module,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId ?? null,
    before: (entry.before ?? undefined) as Prisma.InputJsonValue | undefined,
    after: (entry.after ?? undefined) as Prisma.InputJsonValue | undefined,
    ip: entry.ip ?? null,
    userAgent: entry.userAgent ?? null,
  };
}

export function requestMeta(req: { ip: string; headers: Record<string, unknown> }) {
  return {
    ip: req.ip,
    userAgent: (req.headers["user-agent"] as string) ?? null,
  };
}
