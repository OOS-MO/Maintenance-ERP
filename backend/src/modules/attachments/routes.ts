// ============================================================
// /api/attachments/:entityType/:entityId - Attachments for master
// data (customer attachments, property attachments, technician
// documents). Reuses the secure PART 01 upload pipeline (MIME
// whitelist, size limit, generated storage keys) and enforces the
// owning module's permissions.
// ============================================================
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { ATTACHABLE, attachableOf, assertEntityExists } from "../../services/attachments.js";
import { parseBody } from "../../services/list-query.js";

const ENTITY_TYPES = Object.keys(ATTACHABLE) as string[];

/** Whitelisted attachment categories (PART 03 §11: before/during/
 * after photos, reports...). PART 02 entities default to GENERAL. */
// PART 06: PAYMENT_PROOF for supplier bill / expense invoices & receipts
const ATTACHMENT_CATEGORIES = ["GENERAL", "PHOTO", "DOCUMENT", "BEFORE", "DURING", "AFTER", "REPORT", "PAYMENT_PROOF"] as const;

function attachmentUrl(entityType: string, entityId: string) {
  return `/api/attachments/${entityType}/${entityId}`;
}

export default async function attachmentRoutes(app: FastifyInstance) {
  // ---------------- List attachments of an entity ----------------
  app.get<{ Params: { entityType: string; entityId: string } }>(
    "/:entityType/:entityId",
    {
      preHandler: [
        async function (this: FastifyInstance, req: FastifyRequest, reply) {
          const conf = attachableOf((req.params as { entityType: string }).entityType);
          await this.authenticate(req, reply);
          if (!req.user?.permissions.has(conf.readPermission)) {
            throw new AppError(403, "FORBIDDEN", `Missing permission: ${conf.readPermission}`);
          }
        },
      ],
    },
    async (req) => {
      const { entityType, entityId } = req.params;
      const conf = attachableOf(entityType);
      await assertEntityExists(app, conf, req.user!.tenantId, entityId);
      const items = await app.prisma.attachment.findMany({
        where: { tenantId: req.user!.tenantId, entityType: entityType as never, entityId },
        include: { file: { select: { id: true, originalName: true, url: true, mimeType: true, sizeBytes: true, createdAt: true } } },
        orderBy: { createdAt: "desc" },
      });
      return { items: items.map((a) => ({ id: a.id, notes: a.notes, category: a.category, createdAt: a.createdAt, file: a.file })) };
    }
  );

  // ---------------- Attach a file (multipart) ----------------
  app.post<{ Params: { entityType: string; entityId: string } }>(
    "/:entityType/:entityId",
    {
      preHandler: [
        async function (this: FastifyInstance, req: FastifyRequest, reply) {
          const conf = attachableOf((req.params as { entityType: string }).entityType);
          await this.authenticate(req, reply);
          if (!req.user?.permissions.has(conf.writePermission)) {
            throw new AppError(403, "FORBIDDEN", `Missing permission: ${conf.writePermission}`);
          }
          if (!req.user?.permissions.has("files.upload")) {
            throw new AppError(403, "FORBIDDEN", "Missing permission: files.upload");
          }
        },
      ],
    },
    async (req, reply) => {
      const { entityType, entityId } = req.params;
      const conf = attachableOf(entityType);
      const tenantId = req.user!.tenantId;
      await assertEntityExists(app, conf, tenantId, entityId);

      // Optional classification (query param keeps the multipart body
      // single-file as the storage service expects).
      const catQuery = (req.query as Record<string, string | undefined>).category ?? "GENERAL";
      const category = (ATTACHMENT_CATEGORIES as readonly string[]).includes(catQuery) ? catQuery : "GENERAL";

      const file = await req.file();
      if (!file) throw new AppError(400, "NO_FILE", "Attach a file in the 'file' field");
      const { storeUpload } = await import("../../services/storage.js");
      const stored = await storeUpload(app, tenantId, req.user!.id, file);

      const exists = await app.prisma.attachment.findFirst({
        where: { tenantId, entityType: entityType as never, entityId, fileId: stored.id },
      });
      if (exists) {
        throw new AppError(409, "DUPLICATE", "This file is already attached to the entity");
      }

      const attachment = await app.prisma.attachment.create({
        data: {
          tenantId,
          entityType: entityType as never,
          entityId,
          fileId: stored.id,
          category: category as never,
          notes: null,
          uploadedBy: req.user!.id,
        },
        include: { file: { select: { id: true, originalName: true, url: true, mimeType: true, sizeBytes: true, createdAt: true } } },
      });

      await writeAudit(app, {
        tenantId,
        userId: req.user!.id,
        module: conf.auditModule,
        action: "ATTACHMENT_ADDED",
        entityType: conf.auditEntityType,
        entityId,
        after: { attachmentId: attachment.id, fileId: stored.id, originalName: stored.originalName, category },
        ...requestMeta(req),
      });

      reply.status(201);
      return { id: attachment.id, notes: attachment.notes, category: attachment.category, createdAt: attachment.createdAt, file: attachment.file };
    }
  );

  // ---------------- Update notes / detach ----------------
  app.patch<{ Params: { id: string } }>(
    "/:id",
    { preHandler: [app.requirePermission("files.upload")] },
    async (req) => {
      const body = parseBody(z.object({ notes: z.string().trim().max(500).optional() }), req.body);
      const tenantId = req.user!.tenantId;
      const before = await app.prisma.attachment.findFirst({ where: { id: req.params.id, tenantId } });
      if (!before) throw new AppError(404, "NOT_FOUND", "Attachment not found");
      const conf = attachableOf(before.entityType);
      if (!req.user!.permissions.has(conf.writePermission)) {
        throw new AppError(403, "FORBIDDEN", `Missing permission: ${conf.writePermission}`);
      }
      const attachment = await app.prisma.attachment.update({
        where: { id: before.id },
        data: { notes: body.notes !== undefined ? body.notes || null : undefined },
      });
      await writeAudit(app, {
        tenantId,
        userId: req.user!.id,
        module: conf.auditModule,
        action: "ATTACHMENT_UPDATED",
        entityType: conf.auditEntityType,
        entityId: before.entityId,
        before: { notes: before.notes },
        after: { notes: attachment.notes },
        ...requestMeta(req),
      });
      return attachment;
    }
  );

  app.delete<{ Params: { id: string } }>(
    "/:id",
    { preHandler: [app.requirePermission("files.upload")] },
    async (req) => {
      const tenantId = req.user!.tenantId;
      const before = await app.prisma.attachment.findFirst({ where: { id: req.params.id, tenantId } });
      if (!before) throw new AppError(404, "NOT_FOUND", "Attachment not found");
      const conf = attachableOf(before.entityType);
      if (!req.user!.permissions.has(conf.writePermission)) {
        throw new AppError(403, "FORBIDDEN", `Missing permission: ${conf.writePermission}`);
      }
      await app.prisma.attachment.delete({ where: { id: before.id } });
      await writeAudit(app, {
        tenantId,
        userId: req.user!.id,
        module: conf.auditModule,
        action: "ATTACHMENT_REMOVED",
        entityType: conf.auditEntityType,
        entityId: before.entityId,
        before: { fileId: before.fileId, category: before.category },
        ...requestMeta(req),
      });
      return { ok: true };
    }
  );

  // Kept for route discovery/documentation completeness
  void ENTITY_TYPES;
  void attachmentUrl;
}
