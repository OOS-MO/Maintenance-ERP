// ============================================================
// PART 07 - isolated inventory test worlds.
//
// Each inventory test file gets its own tenant (createFinanceWorld:
// own CoA, posting rules, finance seed, fiscal year) plus the PART 07
// inventory seed (permissions are global rows created by the main
// seed; settings/sequences/rules/roles are per tenant).
// ============================================================
import type { FastifyInstance } from "fastify";
import bcrypt from "bcryptjs";
import { Prisma } from "@prisma/client";
import { createFinanceWorld, type FinanceWorld } from "./finance-helpers.js";
import { seedInventory, INVENTORY_PERMISSIONS } from "../src/inventory-seed.js";
import { login } from "./helpers.js";
import { invalidatePermissionsFor } from "../src/plugins/auth.js";

export interface InventoryWorld extends FinanceWorld {
  invToken: string; // full inventory access (creator)
  invToken2: string; // second full-access user (approver - four eyes)
  invViewer: string; // view-only
  invStore: string; // storekeeper: create/post, no approve/reverse/settings
  invStore2: string; // PART 09: second storekeeper (four-eyes poster)
  warehouseId: string;
  warehouse2Id: string; // PART 09: transfer destination warehouse
  itemA: { id: string; code: string };
  itemB: { id: string; code: string };
}

async function grantAll(app: FastifyInstance, roleId: string, codes: string[]) {
  const perms = await app.prisma.permission.findMany({ where: { code: { in: codes } } });
  const have = new Set((await app.prisma.rolePermission.findMany({ where: { roleId }, select: { permissionId: true } })).map((r) => r.permissionId));
  const missing = perms.filter((p) => !have.has(p.id));
  if (missing.length) await app.prisma.rolePermission.createMany({ data: missing.map((p) => ({ roleId, permissionId: p.id })) });
}

export async function createInventoryWorld(app: FastifyInstance): Promise<InventoryWorld> {
  const fw = await createFinanceWorld(app);
  const tenantId = fw.tenantId;
  await seedInventory(app.prisma, tenantId);
  const full = INVENTORY_PERMISSIONS.map((p) => p.code);
  const role = await app.prisma.role.findFirstOrThrow({ where: { tenantId, code: "ACC_SUPER" } });
  await grantAll(app, role.id, full);
  // permission grants below must be visible immediately (auth caches for 30s)
  invalidatePermissionsFor();

  const mkUser = async (label: string, codes: string[]) => {
    const r = await app.prisma.role.create({ data: { tenantId, code: label.toUpperCase().replace(/-/g, "_"), name: label } });
    await grantAll(app, r.id, codes);
    const email = `${fw.world.tenantSlug}-${label}@test.local`;
    const password = "InvWorld@123!";
    await app.prisma.user.create({ data: { tenantId, email, passwordHash: await bcrypt.hash(password, 10), fullName: `Inventory ${label}`, roles: { create: [{ roleId: r.id }] } } });
    return (await login(app, email, password)).accessToken;
  };

  const token = (await login(app, fw.world.email, fw.world.password)).accessToken;
  const token2 = await mkUser("inv-approver", full);
  const viewer = await mkUser("inv-viewer", ["inventory.transactions.view", "inventory.valuation.view"]);
  const store = await mkUser("inv-store", ["inventory.transactions.view", "inventory.valuation.view", "inventory.receipts.create", "inventory.receipts.post", "inventory.issues.create", "inventory.issues.post", "inventory.transfers.create", "inventory.transfers.post", "inventory.counts.create", "inventory.counts.post"]);
  const store2 = await mkUser("inv-store2", ["inventory.transactions.view", "inventory.transfers.create", "inventory.transfers.post", "inventory.counts.create", "inventory.counts.post"]);
  invalidatePermissionsFor();

  // master data: category, UOM, main warehouse, two items
  const category = await app.prisma.itemCategory.upsert({ where: { tenantId_code: { tenantId, code: "SPARE" } }, update: {}, create: { tenantId, code: "SPARE", nameEn: "Spare parts" } });
  const uom = await app.prisma.unitOfMeasure.upsert({ where: { tenantId_code: { tenantId, code: "PCS" } }, update: {}, create: { tenantId, code: "PCS", nameEn: "Pieces" } });
  const wh = await app.prisma.warehouse.upsert({ where: { tenantId_code: { tenantId, code: "MAIN" } }, update: {}, create: { tenantId, code: "MAIN", nameEn: "Main Warehouse", isMain: true } });
  const wh2 = await app.prisma.warehouse.upsert({ where: { tenantId_code: { tenantId, code: "SECOND" } }, update: {}, create: { tenantId, code: "SECOND", nameEn: "Second Warehouse" } });
  const mkItem = async (code: string, name: string, reorder = 0) =>
    app.prisma.inventoryItem.upsert({
      where: { tenantId_code: { tenantId, code } },
      update: {},
      create: { tenantId, code, nameEn: name, categoryId: category.id, uomId: uom.id, itemType: "SPARE_PART", reorderLevel: new Prisma.Decimal(reorder) },
    });
  const a = await mkItem("ITM-A", "Ball valve 1/2in", 5);
  const b = await mkItem("ITM-B", "PVC pipe 1m");

  return {
    ...fw,
    invToken: token,
    invToken2: token2,
    invViewer: viewer,
    invStore: store,
    invStore2: store2,
    warehouseId: wh.id,
    warehouse2Id: wh2.id,
    itemA: { id: a.id, code: a.code },
    itemB: { id: b.id, code: b.code },
  };
}

/** Create a stock issue body for a work-order-like consumption. */
export const issueBody = (iw: Pick<InventoryWorld, "warehouseId" | "technicianId">, lines: { itemId: string; quantity: string }[], extra: Record<string, unknown> = {}) => ({
  warehouseId: iw.warehouseId,
  issueType: "TECHNICIAN",
  technicianId: iw.technicianId,
  issueDate: "2026-12-10",
  lines,
  ...extra,
});
