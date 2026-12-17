// PART 02 - SUPPLIERS: CRUD, validation, search, archiving,
// contacts (PART 02 §14).
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeApp, loginAdmin, auth } from "./helpers.js";

let app: FastifyInstance;
let admin: Awaited<ReturnType<typeof loginAdmin>>;

beforeAll(async () => {
  app = await makeApp();
  admin = await loginAdmin(app);
});
afterAll(async () => { await app.close(); });

const supplierPayload = (tag: string, overrides: Record<string, unknown> = {}) => ({
  name: `El Gouna Supplies ${tag}`,
  nameAr: "مستلزمات الجونة",
  contactPerson: "Hassan Ibrahim",
  phone: "0653445566",
  whatsapp: "",
  email: "",
  address: "Industrial area, Hurghada",
  taxRegistrationNumber: "EG-11223",
  supplierType: "SPARE_PARTS",
  paymentTerms: "Net 30",
  notes: "",
  ...overrides,
});

describe("supplier management", () => {
  it("creates a supplier with automatic numbering and validates required fields", async () => {
    const ok = await app.inject({
      method: "POST",
      url: "/api/suppliers",
      headers: auth(admin.accessToken),
      payload: supplierPayload("One"),
    });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().code).toMatch(/^SUP-\d{5}$/);

    const bad = await app.inject({
      method: "POST",
      url: "/api/suppliers",
      headers: auth(admin.accessToken),
      payload: supplierPayload("Bad", { name: "x", supplierType: "NOPE" }),
    });
    expect(bad.statusCode).toBe(400);
  });

  it("updates a supplier and blocks updates while archived", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/suppliers",
      headers: auth(admin.accessToken),
      payload: supplierPayload("Archive"),
    });
    const id = created.json().id;

    const upd = await app.inject({
      method: "PATCH",
      url: `/api/suppliers/${id}`,
      headers: auth(admin.accessToken),
      payload: { paymentTerms: "Net 45" },
    });
    expect(upd.statusCode).toBe(200);
    expect(upd.json().paymentTerms).toBe("Net 45");

    const archive = await app.inject({ method: "POST", url: `/api/suppliers/${id}/archive`, headers: auth(admin.accessToken) });
    expect(archive.statusCode).toBe(200);
    expect(archive.json().status).toBe("ARCHIVED");

    const edit = await app.inject({
      method: "PATCH",
      url: `/api/suppliers/${id}`,
      headers: auth(admin.accessToken),
      payload: { paymentTerms: "Net 60" },
    });
    expect(edit.statusCode).toBe(409);

    const restore = await app.inject({ method: "POST", url: `/api/suppliers/${id}/restore`, headers: auth(admin.accessToken) });
    expect(restore.json().status).toBe("ACTIVE");
  });

  it("manages supplier contacts (create, update, delete)", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/suppliers",
      headers: auth(admin.accessToken),
      payload: supplierPayload("Contacts"),
    });
    const id = created.json().id;

    const contact = await app.inject({
      method: "POST",
      url: `/api/suppliers/${id}/contacts`,
      headers: auth(admin.accessToken),
      payload: { name: "Sales Manager", position: "Sales", phone: "01011223344", email: "sales@example.com" },
    });
    expect(contact.statusCode).toBe(201);

    const upd = await app.inject({
      method: "PATCH",
      url: `/api/suppliers/contacts/${contact.json().id}`,
      headers: auth(admin.accessToken),
      payload: { position: "Head of Sales" },
    });
    expect(upd.statusCode).toBe(200);
    expect(upd.json().position).toBe("Head of Sales");

    const del = await app.inject({
      method: "DELETE",
      url: `/api/suppliers/contacts/${contact.json().id}`,
      headers: auth(admin.accessToken),
    });
    expect(del.statusCode).toBe(200);

    const detail = await app.inject({ method: "GET", url: `/api/suppliers/${id}`, headers: auth(admin.accessToken) });
    expect(detail.json().contacts.length).toBe(0);
  });

  it("searches and filters suppliers", async () => {
    const tag = `srch-${Date.now()}`;
    await app.inject({
      method: "POST",
      url: "/api/suppliers",
      headers: auth(admin.accessToken),
      payload: supplierPayload(tag, { supplierType: "EQUIPMENT", taxRegistrationNumber: `TAX-${tag}` }),
    });
    const byName = await app.inject({ method: "GET", url: `/api/suppliers?q=${tag}`, headers: auth(admin.accessToken) });
    expect(byName.json().total).toBe(1);

    const byTax = await app.inject({ method: "GET", url: `/api/suppliers?q=TAX-${tag}`, headers: auth(admin.accessToken) });
    expect(byTax.json().total).toBe(1);

    const byType = await app.inject({ method: "GET", url: "/api/suppliers?supplierType=EQUIPMENT", headers: auth(admin.accessToken) });
    expect(byType.json().total).toBeGreaterThan(0);
  });
});
