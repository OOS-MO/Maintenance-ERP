// PART 02 - CUSTOMERS: create, update, duplicate warning, search,
// pagination, tenant isolation, permission enforcement, archiving,
// attachments, audit trail (PART 02 §14).
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeApp, loginAdmin, login, auth, createUserWithRoles, createSecondTenant } from "./helpers.js";

let app: FastifyInstance;
let admin: Awaited<ReturnType<typeof loginAdmin>>;
const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63f8cfc0f01f0005050201edb4ca9b0000000049454e44ae426082",
  "hex"
);

function multipartBody(field: string, filename: string, contentType: string, content: Buffer) {
  const boundary = "----ooserpboundary123";
  const header = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`
  );
  const footer = Buffer.from(`\r\n--${boundary}--\r\n`);
  return { body: Buffer.concat([header, content, footer]), contentType: `multipart/form-data; boundary=${boundary}` };
}

const indPayload = (tag: string, phone = "01012345678") => ({
  customerType: "INDIVIDUAL",
  firstName: "Mostafa",
  lastName: `Kamal ${tag}`,
  primaryPhone: phone,
  email: "",
  source: "whatsapp",
  notes: "",
});

beforeAll(async () => {
  app = await makeApp();
  admin = await loginAdmin(app);
});
afterAll(async () => { await app.close(); });

describe("customer management", () => {
  it("creates an individual customer with automatic numbering", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/customers",
      headers: auth(admin.accessToken),
      payload: indPayload("one"),
    });
    expect(res.statusCode).toBe(201);
    const c = res.json();
    expect(c.code).toMatch(/^CUS-\d{5}$/);
    expect(c.displayName).toBe("Mostafa Kamal one");
    expect(c.status).toBe("ACTIVE");
  });

  it("creates a company customer and rejects a company without any name", async () => {
    const ok = await app.inject({
      method: "POST",
      url: "/api/customers",
      headers: auth(admin.accessToken),
      payload: { customerType: "COMPANY", companyName: "Red Sea Villas", primaryPhone: "0653551122" },
    });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().displayName).toBe("Red Sea Villas");

    const bad = await app.inject({
      method: "POST",
      url: "/api/customers",
      headers: auth(admin.accessToken),
      payload: { customerType: "COMPANY", primaryPhone: "0653551123" },
    });
    expect(bad.statusCode).toBe(400);
  });

  it("rejects an individual without first/last name and an invalid phone", async () => {
    const noName = await app.inject({
      method: "POST",
      url: "/api/customers",
      headers: auth(admin.accessToken),
      payload: { customerType: "INDIVIDUAL", firstName: "Only", primaryPhone: "01012345678" },
    });
    expect(noName.statusCode).toBe(400);

    const badPhone = await app.inject({
      method: "POST",
      url: "/api/customers",
      headers: auth(admin.accessToken),
      payload: { customerType: "INDIVIDUAL", firstName: "A", lastName: "B", primaryPhone: "123" },
    });
    expect(badPhone.statusCode).toBe(400);
  });

  it("normalizes phones: different formats match in search and duplicate warnings", async () => {
    // created with international format
    const created = await app.inject({
      method: "POST",
      url: "/api/customers",
      headers: auth(admin.accessToken),
      payload: indPayload("dupcheck", "+20 100 555 6677"),
    });
    expect(created.statusCode).toBe(201);

    // duplicate warning by LOCAL format of the same number
    const dup = await app.inject({
      method: "GET",
      url: "/api/customers/duplicates?phone=01005556677",
      headers: auth(admin.accessToken),
    });
    expect(dup.statusCode).toBe(200);
    const matches = dup.json().duplicates as { id: string }[];
    expect(matches.some((m) => m.id === created.json().id)).toBe(true);

    // phones are NOT unique: same number again is allowed (warning only)
    const again = await app.inject({
      method: "POST",
      url: "/api/customers",
      headers: auth(admin.accessToken),
      payload: indPayload("dupallowed", "01005556677"),
    });
    expect(again.statusCode).toBe(201);

    // search by normalized number also finds it
    const search = await app.inject({
      method: "GET",
      url: "/api/customers?q=01005556677",
      headers: auth(admin.accessToken),
    });
    expect(search.statusCode).toBe(200);
    expect((search.json().items as { id: string }[]).some((i) => i.id === created.json().id)).toBe(true);
  });

  it("updates a customer and blocks editing archived customers", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/customers",
      headers: auth(admin.accessToken),
      payload: indPayload("arch", "01099998888"),
    });
    const id = created.json().id;

    const upd = await app.inject({
      method: "PATCH",
      url: `/api/customers/${id}`,
      headers: auth(admin.accessToken),
      payload: { notes: "VIP customer" },
    });
    expect(upd.statusCode).toBe(200);
    expect(upd.json().notes).toBe("VIP customer");

    const archive = await app.inject({ method: "POST", url: `/api/customers/${id}/archive`, headers: auth(admin.accessToken) });
    expect(archive.statusCode).toBe(200);
    expect(archive.json().status).toBe("ARCHIVED");

    const editArchived = await app.inject({
      method: "PATCH",
      url: `/api/customers/${id}`,
      headers: auth(admin.accessToken),
      payload: { notes: "should fail" },
    });
    expect(editArchived.statusCode).toBe(409);

    const restore = await app.inject({ method: "POST", url: `/api/customers/${id}/restore`, headers: auth(admin.accessToken) });
    expect(restore.statusCode).toBe(200);
    expect(restore.json().status).toBe("ACTIVE");
  });

  it("paginates, sorts and filters", async () => {
    const tag = `pg-${Date.now()}`;
    for (let i = 0; i < 15; i++) {
      await app.inject({
        method: "POST",
        url: "/api/customers",
        headers: auth(admin.accessToken),
        payload: { ...indPayload(`${tag}-${i}`), primaryPhone: `0120000${String(i).padStart(4, "0")}` },
      });
    }
    const page1 = await app.inject({
      method: "GET",
      url: `/api/customers?q=${tag}&limit=10&page=1&sortBy=code&sortDir=asc`,
      headers: auth(admin.accessToken),
    });
    expect(page1.statusCode).toBe(200);
    const body = page1.json();
    expect(body.total).toBe(15);
    expect(body.items.length).toBe(10);
    const codes = (body.items as { code: string }[]).map((i) => i.code);
    expect([...codes].sort()).toEqual(codes); // sorted ascending

    const page2 = await app.inject({
      method: "GET",
      url: `/api/customers?q=${tag}&limit=10&page=2`,
      headers: auth(admin.accessToken),
    });
    expect(page2.json().items.length).toBe(5);

    const filtered = await app.inject({
      method: "GET",
      url: `/api/customers?q=${tag}&customerType=INDIVIDUAL`,
      headers: auth(admin.accessToken),
    });
    expect(filtered.json().total).toBe(15);
  });

  it("enforces permissions server-side (no-permission role gets 403)", async () => {
    // create a role with zero permissions, then a user with it
    const role = await app.inject({
      method: "POST",
      url: "/api/roles",
      headers: auth(admin.accessToken),
      payload: { code: `NOCUST_${Date.now()}`, name: "No customer access", permissionCodes: [] },
    });
    expect(role.statusCode).toBe(201);
    const user = await createUserWithRoles(app, admin.accessToken, {
      fullName: "No Access",
      email: `nocust-${Date.now()}@test.local`,
      roleCodes: [role.json().code],
    });
    const u = await login(app, user.email, user.tempPassword!);

    const list = await app.inject({ method: "GET", url: "/api/customers", headers: auth(u.accessToken) });
    expect(list.statusCode).toBe(403);
    expect(list.json().error.code).toBe("FORBIDDEN");

    const create = await app.inject({
      method: "POST",
      url: "/api/customers",
      headers: auth(u.accessToken),
      payload: indPayload("forbidden"),
    });
    expect(create.statusCode).toBe(403);
  });

  it("isolates tenants: second tenant sees only its own customers", async () => {
    const mine = await app.inject({
      method: "POST",
      url: "/api/customers",
      headers: auth(admin.accessToken),
      payload: indPayload("tenant1", "01077776666"),
    });
    expect(mine.statusCode).toBe(201);

    const second = await createSecondTenant(app, "cust");
    const other = await login(app, second.email, second.password, second.tenantSlug);

    // their list is empty (fresh tenant)
    const theirList = await app.inject({ method: "GET", url: "/api/customers", headers: auth(other.accessToken) });
    expect(theirList.statusCode).toBe(200);
    expect(theirList.json().total).toBe(0);

    // direct access to tenant-1 customer id -> 404, never data
    const cross = await app.inject({ method: "GET", url: `/api/customers/${mine.json().id}`, headers: auth(other.accessToken) });
    expect(cross.statusCode).toBe(404);

    // and they can create their own
    const theirs = await app.inject({
      method: "POST",
      url: "/api/customers",
      headers: auth(other.accessToken),
      payload: indPayload("tenant2", "01066667777"),
    });
    expect(theirs.statusCode).toBe(201);
    expect(theirs.json().code).toMatch(/^CUS-/);
  });

  it("supports attachments and activity history via audit", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/customers",
      headers: auth(admin.accessToken),
      payload: indPayload("attach", "01055554444"),
    });
    const id = created.json().id;

    const { body, contentType } = multipartBody("file", "id-card.png", "image/png", PNG);
    const upload = await app.inject({
      method: "POST",
      url: `/api/attachments/CUSTOMER/${id}`,
      headers: { ...auth(admin.accessToken), "content-type": contentType },
      payload: body,
    });
    expect(upload.statusCode).toBe(201);
    expect(upload.json().file.originalName).toBe("id-card.png");

    const list = await app.inject({ method: "GET", url: `/api/attachments/CUSTOMER/${id}`, headers: auth(admin.accessToken) });
    expect(list.statusCode).toBe(200);
    expect(list.json().items.length).toBe(1);

    const detach = await app.inject({
      method: "DELETE",
      url: `/api/attachments/${upload.json().id}`,
      headers: auth(admin.accessToken),
    });
    expect(detach.statusCode).toBe(200);

    // activity history: audit rows exist for this entity
    const history = await app.inject({
      method: "GET",
      url: `/api/audit?entityType=Customer&entityId=${id}&module=customers`,
      headers: auth(admin.accessToken),
    });
    expect(history.statusCode).toBe(200);
    const actions = (history.json().items as { action: string }[]).map((i) => i.action);
    expect(actions).toContain("CUSTOMER_CREATED");
    expect(actions).toContain("ATTACHMENT_ADDED");
    expect(actions).toContain("ATTACHMENT_REMOVED");
  });
});
