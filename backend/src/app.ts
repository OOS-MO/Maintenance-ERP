// ============================================================
// Application assembly (Modular Monolith root)
// ============================================================
import Fastify, { type FastifyInstance } from "fastify";
import helmet from "@fastify/helmet";
import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import fjwt from "@fastify/jwt";
import fastifyStatic from "@fastify/static";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { env } from "./config/env.js";
import { PrismaClient } from "@prisma/client";
import { installErrorHandler } from "./plugins/errors.js";
import { installAuth } from "./plugins/auth.js";
import authRoutes from "./modules/auth/routes.js";
import usersRoutes from "./modules/users/routes.js";
import rolesRoutes from "./modules/roles/routes.js";
import settingsRoutes, { publicRoutes } from "./modules/settings/routes.js";
import numberingRoutes from "./modules/numbering/routes.js";
import auditRoutes from "./modules/audit/routes.js";
import filesRoutes from "./modules/files/routes.js";
import dashboardRoutes from "./modules/dashboard/routes.js";
// PART 02 - Master data
import customerRoutes from "./modules/customers/routes.js";
import propertyRoutes from "./modules/properties/routes.js";
import technicianRoutes from "./modules/technicians/routes.js";
import technicianCatalogRoutes from "./modules/technicians/catalogs.js";
import technicianLeaveRoutes from "./modules/technicians/leaves.js";
import technicianAvailabilityRoutes from "./modules/technicians/availability.js";
import rewardRoutes from "./modules/technicians/rewards.js";
import supplierRoutes from "./modules/suppliers/routes.js";
import serviceRoutes from "./modules/services/routes.js";
import inventoryRoutes from "./modules/inventory/routes.js";
import attachmentRoutes from "./modules/attachments/routes.js";
// PART 03 - Operations management
import serviceRequestRoutes from "./modules/operations/service-requests.js";
import inspectionRoutes from "./modules/operations/inspections.js";
import workOrderRoutes from "./modules/operations/work-orders.js";
import assignmentRoutes from "./modules/operations/assignments.js";
import schedulingRoutes from "./modules/operations/scheduling.js";
import executionRoutes from "./modules/operations/execution.js";
import checklistRoutes from "./modules/operations/checklists.js";
import operationsDashboardRoutes from "./modules/operations/dashboard-ops.js";
// PART 08 - work-order costing (labour CRUD + cost summary + report)
import labourRoutes from "./modules/operations/labour.js";
import costingReportRoutes from "./modules/operations/costing-report.js";
// PART 04 - Services pricing & quotations (commercial layer)
import pricingRoutes from "./modules/commercial/pricing.js";
import inspectionFeeRoutes from "./modules/commercial/inspection-fees.js";
import quotationRoutes from "./modules/commercial/quotations.js";
import commercialReportsRoutes from "./modules/commercial/reports.js";
// PART 05 - Accounting engine
import accountingRoutes from "./modules/accounting/routes.js";
// PART 06 - Finance
import financeRoutes from "./modules/finance/routes.js";
// PART 11 - BI dashboards
import biRoutes from "./modules/bi/routes.js";
// PART 12 - notifications
import notificationRoutes from "./modules/notifications/routes.js";

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: { level: env.LOG_LEVEL }, trustProxy: true });

  // ---- Security headers ----
  await app.register(helmet, { contentSecurityPolicy: false });

  // ---- CORS (same-origin by default; origins configurable via env) ----
  if (env.CORS_ORIGINS) {
    await app.register(cors, { origin: env.CORS_ORIGINS.split(",").map((s) => s.trim()), credentials: true });
  }

  // ---- Rate limiting ----
  if (!env.rateLimitDisabled) {
    await app.register(rateLimit, { global: true, max: 300, timeWindow: "1 minute" });
  }

  // ---- Cookies + JWT ----
  await app.register(cookie);
  await app.register(fjwt, { secret: env.JWT_ACCESS_SECRET });

  // ---- Database (Prisma singleton on the root instance) ----
  const prisma = new PrismaClient();
  app.decorate("prisma", prisma);
  app.addHook("onClose", async () => {
    await prisma.$disconnect();
  });

  // ---- Errors + auth decorators ----
  installErrorHandler(app);
  installAuth(app);

  // ---- Multipart uploads ----
  await app.register(multipart, {
    limits: { fileSize: env.MAX_UPLOAD_MB * 1024 * 1024, files: 1 },
  });

  // T4 (PART 04 §3): uploaded files are NO LONGER served publicly from
  // /uploads/. All file content now flows through the authenticated,
  // permission-checked GET /api/files/:id/content route. The storage
  // keys and the StoredFile.url column are unchanged (historical
  // traceability); they are never used for access control.

  // ---- API routes ----
  app.get("/api/health", async () => ({ status: "ok", service: "oos-maintenance-erp", time: new Date().toISOString() }));
  await app.register(authRoutes, { prefix: "/api/auth" });
  await app.register(usersRoutes, { prefix: "/api/users" });
  await app.register(rolesRoutes, { prefix: "/api/roles" });
  await app.register(settingsRoutes, { prefix: "/api/settings" });
  await app.register(publicRoutes, { prefix: "/api/public" });
  await app.register(numberingRoutes, { prefix: "/api/numbering" });
  await app.register(auditRoutes, { prefix: "/api/audit" });
  await app.register(filesRoutes, { prefix: "/api/files" });
  await app.register(dashboardRoutes, { prefix: "/api/dashboard" });
  // ---- PART 02: master data ----
  await app.register(customerRoutes, { prefix: "/api/customers" });
  await app.register(propertyRoutes, { prefix: "/api/properties" });
  await app.register(technicianRoutes, { prefix: "/api/technicians" });
  await app.register(technicianLeaveRoutes, { prefix: "/api/technicians" });
  await app.register(technicianAvailabilityRoutes, { prefix: "/api/technicians" });
  await app.register(technicianCatalogRoutes, { prefix: "/api/catalogs" });
  await app.register(rewardRoutes, { prefix: "/api/rewards" });
  await app.register(supplierRoutes, { prefix: "/api/suppliers" });
  await app.register(serviceRoutes, { prefix: "/api/services" });
  await app.register(inventoryRoutes, { prefix: "/api/inventory" });
  await app.register(attachmentRoutes, { prefix: "/api/attachments" });
  // ---- PART 03: operations management ----
  await app.register(serviceRequestRoutes, { prefix: "/api/service-requests" });
  await app.register(inspectionRoutes, { prefix: "/api/inspections" });
  await app.register(workOrderRoutes, { prefix: "/api/work-orders" });
  await app.register(assignmentRoutes, { prefix: "/api/work-orders" });
  await app.register(executionRoutes, { prefix: "/api/work-orders" });
  await app.register(schedulingRoutes, { prefix: "/api/scheduling" });
  await app.register(checklistRoutes, { prefix: "/api/completion-checklists" });
  await app.register(operationsDashboardRoutes, { prefix: "/api/dashboard" });
  // ---- PART 08: work-order costing ----
  await app.register(labourRoutes, { prefix: "/api/work-orders" });
  await app.register(costingReportRoutes, { prefix: "/api/reports" });
  // ---- PART 04: commercial layer ----
  await app.register(pricingRoutes, { prefix: "/api/pricing" });
  await app.register(inspectionFeeRoutes, { prefix: "/api/inspection-fees" });
  await app.register(quotationRoutes, { prefix: "/api/quotations" });
  await app.register(commercialReportsRoutes, { prefix: "/api/dashboard/commercial" });
  // ---- PART 05: accounting engine ----
  await app.register(accountingRoutes, { prefix: "/api/accounting" });
  await app.register(financeRoutes, { prefix: "/api/finance" });
  // ---- PART 11: BI dashboards + CSV exports ----
  await app.register(biRoutes, { prefix: "/api/bi" });
  // ---- PART 12: notifications ----
  await app.register(notificationRoutes, { prefix: "/api/notifications" });

  // ---- Production: serve the built SPA from the same port ----
  const srcDir = path.dirname(fileURLToPath(import.meta.url));
  const distDir = path.resolve(srcDir, "../../frontend/dist");
  if (existsSync(distDir)) {
    await app.register(fastifyStatic, { root: distDir, prefix: "/" });
    app.setNotFoundHandler((req, reply) => {
      // T4: /uploads/* must stay a hard 404 even with the SPA active -
      // stored files are served by GET /api/files/:id/content only.
      if (!req.url.startsWith("/api") && !req.url.startsWith("/uploads")) {
        return reply.sendFile("index.html");
      }
      return reply.status(404).send({ error: { code: "NOT_FOUND", message: "Not found" } });
    });
  }

  return app;
}
