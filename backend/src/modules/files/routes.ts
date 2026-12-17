// ============================================================
// /api/files - Secure file uploads + authenticated downloads.
//
// T4 (PART 04 §3): uploaded files are no longer served publicly
// under /uploads/. Content is streamed by
//   GET /api/files/:id/content
// which enforces: authentication (401 anonymous), the `files.read`
// permission (403 without it), and tenant isolation (404 for files
// of another tenant). The storage abstraction (local disk now,
// S3-compatible later) is unchanged, as are the generated keys.
// ============================================================
import type { FastifyInstance } from "fastify";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { storeUpload, readStoredContent } from "../../services/storage.js";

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
    return {
      id: stored.id,
      // historical traceability key - NEVER used for access control (T4)
      url: stored.url,
      // the only supported way to read the content back
      contentPath: `/api/files/${stored.id}/content`,
      originalName: stored.originalName,
      mimeType: stored.mimeType,
      sizeBytes: stored.sizeBytes,
    };
  });

  // ---------------- Authenticated content download (T4) ----------------
  app.get<{ Params: { id: string } }>("/:id/content", { preHandler: [app.requirePermission("files.read")] }, async (req, reply) => {
    const file = await app.prisma.storedFile.findFirst({
      where: { id: req.params.id, tenantId: req.user!.tenantId },
    });
    // Cross-tenant ids look exactly like missing ids (no enumeration)
    if (!file) throw new AppError(404, "NOT_FOUND", "File not found");

    const content = await readStoredContent(file);
    const safeName = file.originalName.replace(/[\r\n"\\]/g, "_");
    reply
      .status(200)
      .header("Content-Type", file.mimeType)
      .header("Content-Disposition", `inline; filename="${safeName}"`)
      .header("Content-Length", String(content.byteLength))
      .header("Cache-Control", "private, no-store");
    return reply.send(content);
  });
}
