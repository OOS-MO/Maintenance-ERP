// ============================================================
// /api/numbering - Document numbering configuration
// (allocation itself is an internal service used by business modules)
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";

const sequenceSchema = z.object({
  prefix: z.string().min(1).max(20).regex(/^[A-Za-z0-9-]+$/, "Prefix may contain letters, digits and dashes"),
  padding: z.number().int().min(3).max(10),
  resetPolicy: z.enum(["NEVER", "YEARLY", "MONTHLY"]),
});

export default async function numberingRoutes(app: FastifyInstance) {
  // ---------------- List sequences ----------------
  app.get("/sequences", { preHandler: [app.requirePermission("settings.read")] }, async (req) => {
    const sequences = await app.prisma.documentSequence.findMany({
      where: { tenantId: req.user!.tenantId },
      orderBy: { docType: "asc" },
    });
    return {
      items: sequences.map((s) => ({
        docType: s.docType,
        prefix: s.prefix,
        padding: s.padding,
        resetPolicy: s.resetPolicy,
        nextNumber: s.nextNumber,
        lastResetPeriod: s.lastResetPeriod,
        updatedAt: s.updatedAt,
      })),
    };
  });

  // ---------------- Create / update a sequence ----------------
  app.put<{ Params: { docType: string } }>("/sequences/:docType", { preHandler: [app.requirePermission("settings.manage")] }, async (req) => {
    const body = sequenceSchema.parse(req.body);
    const docType = req.params.docType.toUpperCase();
    if (!/^[A-Z][A-Z0-9_]{1,39}$/.test(docType)) throw new AppError(400, "INVALID_DOC_TYPE", "Invalid document type code");

    const existing = await app.prisma.documentSequence.findUnique({
      where: { tenantId_docType: { tenantId: req.user!.tenantId, docType } },
    });

    const saved = await app.prisma.documentSequence.upsert({
      where: { tenantId_docType: { tenantId: req.user!.tenantId, docType } },
      update: { ...body, updatedBy: req.user!.id },
      create: { tenantId: req.user!.tenantId, docType, ...body },
    });

    await writeAudit(app, {
      tenantId: req.user!.tenantId,
      userId: req.user!.id,
      module: "settings",
      action: existing ? "SEQUENCE_UPDATED" : "SEQUENCE_CREATED",
      entityType: "DocumentSequence",
      entityId: saved.id,
      before: existing ? { prefix: existing.prefix, padding: existing.padding, resetPolicy: existing.resetPolicy } : undefined,
      after: { docType, prefix: body.prefix, padding: body.padding, resetPolicy: body.resetPolicy },
      ...requestMeta(req),
    });

    return { docType: saved.docType, prefix: saved.prefix, padding: saved.padding, resetPolicy: saved.resetPolicy, nextNumber: saved.nextNumber };
  });
}
