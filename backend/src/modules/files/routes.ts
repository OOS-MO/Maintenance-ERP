// ============================================================
// /api/files - Secure file uploads (local-disk driver).
// The storage interface is designed for an S3-compatible driver
// (Master Instructions §3: S3-compatible object storage) which
// arrives with the Integration layer; PART 01/02 ship the local
// driver with the same contract: generated keys, MIME whitelist,
// size limit, metadata persisted in the database.
// ============================================================
import type { FastifyInstance } from "fastify";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { storeUpload } from "../../services/storage.js";

export default async function filesRoutes(app: FastifyInstance) {
  app.post("/upload", { preHandler: [app.requirePermission("files.upload")] }, async (req, reply) => {
    const file = await req.file();
    if (!file) throw new AppError(400, "NO_FILE", "Attach a file in the 'file' field");

    const stored = await storeUpload(app, req.user!.tenantId, req.user!.id, file);

    await writeAudit(app, {
      tenantId: req.user!.tenantId,
      userId: req.user!.id,
      module: "files",
      action: "FILE_UPLOADED",
      entityType: "StoredFile",
      entityId: stored.id,
      after: { originalName: stored.originalName, mimeType: stored.mimeType, sizeBytes: stored.sizeBytes, url: stored.url },
      ...requestMeta(req),
    });

    reply.status(201);
    return { id: stored.id, url: stored.url, originalName: stored.originalName, sizeBytes: stored.sizeBytes };
  });
}
