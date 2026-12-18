// ============================================================
// /api/settings - Centralized Settings module (Master §7)
// Grouped reads, per-module validated writes, public branding.
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { getModuleSettings, getAllSettings, setModuleSettings, moduleSchemas } from "../../services/settings.js";
import { readStoredContent } from "../../services/storage.js";

export default async function settingsRoutes(app: FastifyInstance) {
  // ---------------- List all (grouped) ----------------
  app.get("/", { preHandler: [app.requirePermission("settings.read")] }, async (req) => {
    return getAllSettings(app, req.user!.tenantId);
  });

  // ---------------- Get one module ----------------
  app.get<{ Params: { module: string } }>("/:module", { preHandler: [app.requirePermission("settings.read")] }, async (req, reply) => {
    const module = req.params.module;
    if (!moduleSchemas[module]) throw new AppError(404, "MODULE_NOT_FOUND", `Unknown settings module: ${module}`);
    reply.header("Cache-Control", "no-store");
    return getModuleSettings(app, req.user!.tenantId, module);
  });

  // ---------------- Update one module ----------------
  app.put<{ Params: { module: string } }>("/:module", { preHandler: [app.requirePermission("settings.manage")] }, async (req) => {
    const module = req.params.module;
    if (!moduleSchemas[module]) throw new AppError(404, "MODULE_NOT_FOUND", `Unknown settings module: ${module}`);

    const body = z.record(z.string(), z.unknown()).parse(req.body);
    const before = await getModuleSettings(app, req.user!.tenantId, module);

    // PART 10: the inventory valuation method (WEIGHTED_AVERAGE | FIFO)
    // can only be switched while NO stock is on hand - existing balances
    // and layers are costed under the current method and would be wrong
    // (and the 1400 ledger would drift from the stock valuation).
    if (module === "inventory") {
      const currentMethod = ((before.valuation as { method?: unknown } | undefined)?.method) ?? "WEIGHTED_AVERAGE";
      const nextMethod = (body.valuation as { method?: unknown } | undefined)?.method;
      if (typeof nextMethod === "string" && nextMethod !== currentMethod) {
        const onHand = await app.prisma.stockBalance.count({ where: { tenantId: req.user!.tenantId, quantity: { gt: 0 } } });
        if (onHand > 0) {
          throw new AppError(409, "VALUATION_METHOD_LOCKED", `The valuation method cannot be changed from ${currentMethod} while ${onHand} stock balance(s) still have quantity on hand - reverse the outstanding stock documents first`);
        }
      }
    }

    await setModuleSettings(app, req.user!.tenantId, module, body, req.user!.id);
    const after = await getModuleSettings(app, req.user!.tenantId, module);

    await writeAudit(app, {
      tenantId: req.user!.tenantId,
      userId: req.user!.id,
      module: "settings",
      action: "SETTINGS_UPDATED",
      entityType: "Settings",
      entityId: module,
      before,
      after,
      ...requestMeta(req),
    });

    return after;
  });
}

// ============================================================
// /api/public/* - Unauthenticated, non-sensitive read-only info
// (login screen branding only: company name + logo + color)
// ============================================================

/** Parse "/api/files/<id>/content" into the file id (T4). */
function fileIdFromContentPath(value: string): string | null {
  const m = /\/api\/files\/([A-Za-z0-9]+)\/content/.exec(value);
  return m ? m[1] : null;
}

export async function publicRoutes(app: FastifyInstance) {
  app.get("/branding", async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    const tenant = await app.prisma.tenant.findFirst({ where: { isDefault: true } });
    if (!tenant) throw new AppError(500, "NO_TENANT", "No default tenant configured");
    const settings = await getAllSettings(app, tenant.id);
    const company = settings.company ?? {};
    const branding = settings.branding ?? {};
    const storedLogoUrl = String(company.logoUrl ?? "");
    // T4: a logo uploaded through the secure pipeline lives behind the
    // authenticated file endpoint; the login screen cannot send a
    // Bearer token, so branding exposes it through the narrow public
    // logo route below (only the file explicitly configured as the
    // company logo is reachable). External http(s) URLs pass through.
    let logoUrl = storedLogoUrl;
    const logoFileId = fileIdFromContentPath(storedLogoUrl);
    if (logoFileId) logoUrl = `/api/public/logo/${logoFileId}`;
    return {
      companyName: company.companyName ?? "OOS",
      companyNameAr: company.companyNameAr ?? "",
      logoUrl,
      primaryColor: branding.primaryColor ?? "#1d4ed8",
    };
  });

  // Public company logo ONLY (T4): streams the stored file if and only
  // if it is the file the default tenant configured as its logo. No
  // other stored file is reachable without authentication.
  app.get<{ Params: { fileId: string } }>("/logo/:fileId", async (req, reply) => {
    const tenant = await app.prisma.tenant.findFirst({ where: { isDefault: true } });
    if (!tenant) throw new AppError(500, "NO_TENANT", "No default tenant configured");
    const settings = await getAllSettings(app, tenant.id);
    const configuredId = fileIdFromContentPath(String(settings.company?.logoUrl ?? ""));
    if (!configuredId || configuredId !== req.params.fileId) {
      throw new AppError(404, "NOT_FOUND", "Not found");
    }
    const file = await app.prisma.storedFile.findFirst({
      where: { id: req.params.fileId, tenantId: tenant.id },
    });
    if (!file) throw new AppError(404, "NOT_FOUND", "Not found");
    const content = await readStoredContent(file);
    const safeName = file.originalName.replace(/[\r\n"\\]/g, "_");
    reply
      .status(200)
      .header("Content-Type", file.mimeType)
      .header("Content-Disposition", `inline; filename="${safeName}"`)
      .header("Cache-Control", "public, max-age=3600");
    return reply.send(content);
  });
}
