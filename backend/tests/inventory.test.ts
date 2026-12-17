// PART 02 - INVENTORY MASTER DATA: create item, category, UOM,
// warehouse, preferred supplier links (PART 02 §14).
// No stock quantities or movements exist in this PART.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeApp, loginAdmin, auth } from "./helpers.js";

let app: FastifyInstance;
let admin: Awaited<ReturnType<typeof loginAdmin>>;
let supplierId: string;
let pcsUomId: string;

beforeAll(async () => {
  app = await makeApp();
  admin = await loginAdmin(app);
  const supplier = await app.inject({
    method: "POST",
    url: "/api/suppliers",
    headers: auth(admin.accessToken),
    payload: { name: "HVAC Parts Depot", supplierType: "SPARE_PARTS", phone: "0653998877" },
  });
  supplierId = supplier.json().id;
});
afterAll(async () => { await app.close(); });

describe("inventory master data", () => {
  it("seeds the MAIN warehouse and standard UOMs", async () => {
    const warehouses = await app.inject({ method: "GET", url: "/api/inventory/warehouses", headers: auth(admin.accessToken) });
    expect(warehouses.statusCode).toBe(200);
    const main = (warehouses.json().items as { code: string; isMain: boolean; isActive: boolean }[]).find((w) => w.isMain);
    expect(main).toBeDefined();
    expect(main!.code).toBe("MAIN");
    expect(main!.isActive).toBe(true);

    const uoms = await app.inject({ method: "GET", url: "/api/inventory/uoms", headers: auth(admin.accessToken) });
    const codes = (uoms.json().items as { code: string; id: string }[]).map((u) => u.code);
    expect(codes).toContain("PCS");
    pcsUomId = (uoms.json().items as { code: string; id: string }[]).find((u) => u.code === "PCS")!.id;
  });

  it("creates additional item categories and UOMs with duplicate protection", async () => {
    const cat = await app.inject({
      method: "POST",
      url: "/api/inventory/categories",
      headers: auth(admin.accessToken),
      payload: { code: `FILTER_${Date.now()}`, nameEn: "AC Filters", nameAr: "فلاتر تكييف" },
    });
    expect(cat.statusCode).toBe(201);

    const dupCat = await app.inject({
      method: "POST",
      url: "/api/inventory/categories",
      headers: auth(admin.accessToken),
      payload: { code: "PCS", nameEn: "Collision" },
    });
    // no collision: separate catalogs - but a same-code category IS refused
    const catAgain = await app.inject({
      method: "POST",
      url: "/api/inventory/categories",
      headers: auth(admin.accessToken),
      payload: { code: cat.json().code, nameEn: "Dup" },
    });
    expect(catAgain.statusCode).toBe(409);

    const uom = await app.inject({
      method: "POST",
      url: "/api/inventory/uoms",
      headers: auth(admin.accessToken),
      payload: { code: "PACK", nameEn: "Pack" },
    });
    expect(uom.statusCode).toBe(201);
  });

  it("creates an item linked to category, UOM and preferred supplier", async () => {
    const cat = await app.inject({
      method: "POST",
      url: "/api/inventory/categories",
      headers: auth(admin.accessToken),
      payload: { code: `COMP_${Date.now()}`, nameEn: "Compressors" },
    });

    const created = await app.inject({
      method: "POST",
      url: "/api/inventory",
      headers: auth(admin.accessToken),
      payload: {
        code: `ITEM_${Date.now()}`,
        nameEn: "Rotary Compressor 1.5HP",
        nameAr: "كمبروسر دوّار",
        categoryId: cat.json().id,
        uomId: pcsUomId,
        itemType: "SPARE_PART",
        minStockLevel: 2,
        reorderLevel: 5,
        preferredSupplierId: supplierId,
      },
    });
    expect(created.statusCode).toBe(201);
    const item = created.json();
    expect(item.category.id).toBe(cat.json().id);
    expect(item.uom.code).toBe("PCS");
    expect(item.preferredSupplier.id).toBe(supplierId);
    expect(item.minStockLevel).toBe(2);
    expect(item.status).toBe("ACTIVE");

    // duplicate item code is refused
    const dup = await app.inject({
      method: "POST",
      url: "/api/inventory",
      headers: auth(admin.accessToken),
      payload: { code: item.code, nameEn: "Duplicate", categoryId: cat.json().id, uomId: pcsUomId, itemType: "SPARE_PART" },
    });
    expect(dup.statusCode).toBe(409);

    // invalid references are refused
    const badRef = await app.inject({
      method: "POST",
      url: "/api/inventory",
      headers: auth(admin.accessToken),
      payload: { code: `ITEM_BAD_${Date.now()}`, nameEn: "Bad", categoryId: "missing", uomId: pcsUomId, itemType: "SPARE_PART" },
    });
    expect(badRef.statusCode).toBe(400);

    // negative stock levels are refused
    const badLevel = await app.inject({
      method: "POST",
      url: "/api/inventory",
      headers: auth(admin.accessToken),
      payload: { code: `ITEM_BAD2_${Date.now()}`, nameEn: "Bad", categoryId: cat.json().id, uomId: pcsUomId, itemType: "SPARE_PART", minStockLevel: -1 },
    });
    expect(badLevel.statusCode).toBe(400);
  });

  it("updates an item and blocks deleting categories/UOMs in use", async () => {
    const cat = await app.inject({
      method: "POST",
      url: "/api/inventory/categories",
      headers: auth(admin.accessToken),
      payload: { code: `TOOL_${Date.now()}`, nameEn: "Hand Tools" },
    });
    const item = await app.inject({
      method: "POST",
      url: "/api/inventory",
      headers: auth(admin.accessToken),
      payload: { code: `DRILL_${Date.now()}`, nameEn: "Hammer Drill", categoryId: cat.json().id, uomId: pcsUomId, itemType: "TOOL" },
    });
    const upd = await app.inject({
      method: "PATCH",
      url: `/api/inventory/${item.json().id}`,
      headers: auth(admin.accessToken),
      payload: { reorderLevel: 3, status: "INACTIVE" },
    });
    expect(upd.statusCode).toBe(200);
    expect(upd.json().reorderLevel).toBe(3);
    expect(upd.json().status).toBe("INACTIVE");

    const delCat = await app.inject({ method: "DELETE", url: `/api/inventory/categories/${cat.json().id}`, headers: auth(admin.accessToken) });
    expect(delCat.statusCode).toBe(409);

    const delUom = await app.inject({ method: "DELETE", url: `/api/inventory/uoms/${pcsUomId}`, headers: auth(admin.accessToken) });
    expect(delUom.statusCode).toBe(409);
  });

  it("supports additional warehouses but protects the MAIN warehouse", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/inventory/warehouses",
      headers: auth(admin.accessToken),
      payload: { code: `WH_${Date.now()}`, nameEn: "Van Stock", nameAr: "مخزن السيارة" },
    });
    expect(created.statusCode).toBe(201);

    const main = await app.inject({
      method: "GET",
      url: "/api/inventory/warehouses",
      headers: auth(admin.accessToken),
    });
    const mainRow = (main.json().items as { code: string; id: string; isMain: boolean }[]).find((w) => w.isMain)!;
    const demote = await app.inject({
      method: "PATCH",
      url: `/api/inventory/warehouses/${mainRow.id}`,
      headers: auth(admin.accessToken),
      payload: { isMain: false },
    });
    expect(demote.statusCode).toBe(409);
    expect(demote.json().error.code).toBe("MAIN_WAREHOUSE");
  });

  it("lists items with search and filters", async () => {
    const all = await app.inject({ method: "GET", url: "/api/inventory?q=Drill", headers: auth(admin.accessToken) });
    expect(all.json().total).toBeGreaterThan(0);

    const tools = await app.inject({ method: "GET", url: "/api/inventory?itemType=TOOL", headers: auth(admin.accessToken) });
    expect((tools.json().items as { itemType: string }[]).every((i) => i.itemType === "TOOL")).toBe(true);

    const bySupplier = await app.inject({
      method: "GET",
      url: `/api/inventory?preferredSupplierId=${supplierId}`,
      headers: auth(admin.accessToken),
    });
    expect(bySupplier.json().total).toBeGreaterThan(0);
  });
});
