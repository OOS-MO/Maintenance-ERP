// ============================================================
// OOS MAINTENANCE ERP - BI seed (PART 11)
//
// Idempotent upserts ONLY (safe to re-run). Creates:
//   * bi.view permission (module "bi") - added to the global catalog
//     by the main seed (ALL_PERMISSIONS) and granted to SUPER_ADMIN
//   * BI_VIEWER system role (read-only BI dashboards + CSV exports)
// ============================================================
import type { PrismaClient } from "@prisma/client";

export const BI_PERMISSIONS: { code: string; module: string; description: string }[] = [
  { code: "bi.view", module: "bi", description: "View BI dashboards and download CSV exports (read-only, posted data only)" },
];

export const BI_VIEWER_CODES = ["bi.view"];

export async function seedBi(prisma: PrismaClient, tenantId: string) {
  const role = await prisma.role.upsert({
    where: { tenantId_code: { tenantId, code: "BI_VIEWER" } },
    update: { name: "BI Viewer" },
    create: { tenantId, code: "BI_VIEWER", name: "BI Viewer", description: "Read-only access to the BI dashboards and CSV exports (system role, PART 11)", isSystem: true },
  });
  const wanted = await prisma.permission.findMany({ where: { code: { in: BI_VIEWER_CODES } } });
  const existing = await prisma.rolePermission.findMany({ where: { roleId: role.id }, select: { permissionId: true } });
  const have = new Set(existing.map((r) => r.permissionId));
  const missing = wanted.filter((p) => !have.has(p.id));
  if (missing.length > 0) {
    await prisma.rolePermission.createMany({ data: missing.map((p) => ({ roleId: role.id, permissionId: p.id })), skipDuplicates: true });
  }
}
