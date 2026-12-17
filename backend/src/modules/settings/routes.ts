// ============================================================
// /api/settings - Centralized Settings module (Master §7)
// Grouped reads, per-module validated writes, public branding.
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { getModuleSettings, getAllSettings, setModuleSettings, moduleSchemas } from "../../services/settings.js";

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
export async function publicRoutes(app: FastifyInstance) {
  app.get("/branding", async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    const tenant = await app.prisma.tenant.findFirst({ where: { isDefault: true } });
    if (!tenant) throw new AppError(500, "NO_TENANT", "No default tenant configured");
    const settings = await getAllSettings(app, tenant.id);
    const company = settings.company ?? {};
    const branding = settings.branding ?? {};
    return {
      companyName: company.companyName ?? "OOS",
      companyNameAr: company.companyNameAr ?? "",
      logoUrl: company.logoUrl ?? "",
      primaryColor: branding.primaryColor ?? "#1d4ed8",
    };
  });
}
