// ============================================================
// Local-disk storage driver (shared by the file upload endpoint and
// the master-data attachment pipeline). Same contract as the future
// S3-compatible driver: MIME whitelist, size limit, generated
// storage keys, metadata persisted in StoredFile.
// ============================================================
import type { FastifyInstance } from "fastify";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { ulid } from "ulidx";
import { AppError } from "../plugins/errors.js";
import { env } from "../config/env";

export const MIME_WHITELIST: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/svg+xml": ".svg",
  "image/webp": ".webp",
  "application/pdf": ".pdf",
};

export type MultipartFile = {
  filename: string;
  mimetype: string;
  file: { truncated: boolean };
  toBuffer: () => Promise<Buffer>;
};

/** Validate + persist an uploaded file; returns the StoredFile row. */
export async function storeUpload(
  app: FastifyInstance,
  tenantId: string,
  uploadedBy: string,
  file: MultipartFile
) {
  const ext = MIME_WHITELIST[file.mimetype];
  if (!ext) {
    throw new AppError(400, "UNSUPPORTED_TYPE", `Unsupported file type: ${file.mimetype}. Allowed: png, jpeg, svg, webp, pdf`);
  }
  if (file.file.truncated) {
    throw new AppError(413, "FILE_TOO_LARGE", `File exceeds the ${env.MAX_UPLOAD_MB} MB limit`);
  }

  const storageKey = `${ulid()}${ext}`;
  const dir = env.uploadDirAbs;
  await mkdir(dir, { recursive: true });
  const buffer = await file.toBuffer();
  await writeFile(path.join(dir, storageKey), buffer);

  return app.prisma.storedFile.create({
    data: {
      tenantId,
      originalName: file.filename,
      storageKey,
      // T4: the URL is retained for traceability only; actual content
      // is served by the authenticated GET /api/files/:id/content.
      url: `/uploads/${storageKey}`,
      mimeType: file.mimetype,
      sizeBytes: buffer.byteLength,
      uploadedBy,
    },
  });
}

/** T4 (PART 04 §3): read stored content through the same storage
 * abstraction (local-disk driver now; S3-compatible driver later).
 * `file` must already be tenant-verified by the caller. */
export async function readStoredContent(
  file: { storageKey: string; mimeType: string; originalName: string }
): Promise<Buffer> {
  const target = path.join(env.uploadDirAbs, file.storageKey);
  if (!target.startsWith(env.uploadDirAbs)) {
    throw new AppError(404, "NOT_FOUND", "File not found");
  }
  try {
    return await readFile(target);
  } catch {
    throw new AppError(404, "NOT_FOUND", "File content is no longer available");
  }
}
