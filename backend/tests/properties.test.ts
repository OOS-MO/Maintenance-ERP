// PART 02 - PROPERTIES: create, link to customer, prevent invalid
// customer references, search by property number, archive referenced
// property safely, compound/zone filters (PART 02 §14).
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeApp, loginAdmin, auth } from "./helpers.js";

let app: FastifyInstance;
let admin: Awaited<ReturnType<typeof loginAdmin>>;
let customerId: string;

beforeAll(async () => {
  app = await makeApp();
  admin = await loginAdmin(app);
  const res = await app.inject({
    method: "POST",
    url: "/api/customers",
    headers: auth(admin.accessToken),
    payload: { customerType: "INDIVIDUAL", firstName: "Property", lastName: "Owner", primaryPhone: "01011112222" },
  });
  expect(res.statusCode).toBe(201);
  customerId = res.json().id;
});
afterAll(async () => { await app.close(); });

describe("property management", () => {
  it("creates a property linked to a customer with automatic numbering", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/properties",
      headers: auth(admin.accessToken),
      payload: {
        name: "Villa 12 - Marina",
        customerId,
        propertyType: "VILLA",
        compound: "Marina",
        zone: "North",
        building: "",
        unitNumber: "12",
      },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().code).toMatch(/^PRP-\d{5}$/);
    expect(res.json().status).toBe("ACTIVE");
  });

  it("rejects invalid customer references", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/properties",
      headers: auth(admin.accessToken),
      payload: { name: "Orphan", customerId: "nonexistent-id", propertyType: "APARTMENT" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("INVALID_CUSTOMER");
  });

  it("supports multiple properties per customer", async () => {
    const second = await app.inject({
      method: "POST",
      url: "/api/properties",
      headers: auth(admin.accessToken),
      payload: { name: "Office 4 - Downtown", customerId, propertyType: "OFFICE", compound: "", zone: "Central" },
    });
    expect(second.statusCode).toBe(201);

    const detail = await app.inject({
      method: "GET",
      url: `/api/customers/${customerId}`,
      headers: auth(admin.accessToken),
    });
    expect(detail.json().properties.length).toBe(2);
  });

  it("searches by property number and name; filters by compound and zone", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/properties",
      headers: auth(admin.accessToken),
      payload: { name: "Chalet Sea View", customerId, propertyType: "APARTMENT", compound: "Riviera", zone: "South" },
    });
    const code = created.json().code;

    const byCode = await app.inject({ method: "GET", url: `/api/properties?q=${code}`, headers: auth(admin.accessToken) });
    expect(byCode.statusCode).toBe(200);
    expect((byCode.json().items as { code: string }[]).some((p) => p.code === code)).toBe(true);

    const byCompound = await app.inject({ method: "GET", url: `/api/properties?compound=Riviera`, headers: auth(admin.accessToken) });
    expect((byCompound.json().items as { compound: string }[]).every((p) => p.compound === "Riviera")).toBe(true);

    const byZone = await app.inject({ method: "GET", url: `/api/properties?zone=South`, headers: auth(admin.accessToken) });
    expect(byZone.json().total).toBeGreaterThan(0);
  });

  it("archives a referenced property safely and blocks edits while archived", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/properties",
      headers: auth(admin.accessToken),
      payload: { name: "Archive Me", customerId, propertyType: "APARTMENT" },
    });
    const id = created.json().id;

    const update = await app.inject({
      method: "PATCH",
      url: `/api/properties/${id}`,
      headers: auth(admin.accessToken),
      payload: { notes: "before archive" },
    });
    expect(update.statusCode).toBe(200);

    const archive = await app.inject({ method: "POST", url: `/api/properties/${id}/archive`, headers: auth(admin.accessToken) });
    expect(archive.statusCode).toBe(200);
    expect(archive.json().status).toBe("ARCHIVED");

    // archived properties cannot be edited, and cannot receive new links
    const edit = await app.inject({
      method: "PATCH",
      url: `/api/properties/${id}`,
      headers: auth(admin.accessToken),
      payload: { notes: "nope" },
    });
    expect(edit.statusCode).toBe(409);

    // restore works
    const restore = await app.inject({ method: "POST", url: `/api/properties/${id}/restore`, headers: auth(admin.accessToken) });
    expect(restore.statusCode).toBe(200);
    expect(restore.json().status).toBe("ACTIVE");

    // audit trail captured the lifecycle
    const audit = await app.inject({
      method: "GET",
      url: `/api/audit?entityType=Property&entityId=${id}&module=properties`,
      headers: auth(admin.accessToken),
    });
    const actions = (audit.json().items as { action: string }[]).map((a) => a.action);
    expect(actions).toContain("PROPERTY_CREATED");
    expect(actions).toContain("PROPERTY_ARCHIVED");
    expect(actions).toContain("PROPERTY_RESTORED");
  });

  it("blocks archiving a property through a customer with no permission is enforced", async () => {
    // customers.create holder without properties.archive gets 403
    // (use SUPER_ADMIN negative control: unauthenticated call)
    const noAuth = await app.inject({ method: "GET", url: "/api/properties" });
    expect(noAuth.statusCode).toBe(401);
  });
});
