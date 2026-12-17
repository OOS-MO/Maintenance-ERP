import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeApp, loginAdmin, auth, createSecondTenant, login } from "./helpers.js";

let app: FastifyInstance;
let admin: Awaited<ReturnType<typeof loginAdmin>>;

beforeAll(async () => {
  app = await makeApp();
  admin = await loginAdmin(app);
});
afterAll(async () => { await app.close(); });

// Minimal valid 1x1 PNG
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

describe("secure file uploads (T4: authenticated content only)", () => {
  it("uploads a PNG and returns the authenticated content path", async () => {
    const { body, contentType } = multipartBody("file", "logo.png", "image/png", PNG);
    const res = await app.inject({
      method: "POST",
      url: "/api/files/upload",
      headers: { ...auth(admin.accessToken), "content-type": contentType },
      payload: body,
    });
    expect(res.statusCode).toBe(201);
    const stored = res.json();
    // historical traceability key (never used for access control)
    expect(stored.url).toMatch(/^\/uploads\/[a-z0-9]+\.png$/i);
    expect(stored.contentPath).toBe(`/api/files/${stored.id}/content`);
    expect(stored.originalName).toBe("logo.png");

    const row = await app.prisma.storedFile.findFirstOrThrow({ where: { storageKey: stored.url.split("/").pop()! } });
    expect(row.mimeType).toBe("image/png");
    expect(row.uploadedBy).toBe(admin.user.id);
  });

  it("rejects a disallowed MIME type", async () => {
    const { body, contentType } = multipartBody("file", "virus.exe.txt", "text/plain", Buffer.from("hello"));
    const res = await app.inject({
      method: "POST",
      url: "/api/files/upload",
      headers: { ...auth(admin.accessToken), "content-type": contentType },
      payload: body,
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("UNSUPPORTED_TYPE");
  });

  it("serves content to an authenticated user holding files.read", async () => {
    const { body, contentType } = multipartBody("file", "photo.png", "image/png", PNG);
    const up = await app.inject({
      method: "POST",
      url: "/api/files/upload",
      headers: { ...auth(admin.accessToken), "content-type": contentType },
      payload: body,
    });
    const stored = up.json();

    const serve = await app.inject({
      method: "GET",
      url: `/api/files/${stored.id}/content`,
      headers: auth(admin.accessToken),
    });
    expect(serve.statusCode).toBe(200);
    expect(serve.headers["content-type"]).toContain("image/png");
    expect(serve.headers["content-disposition"]).toContain("photo.png");
    expect(Buffer.compare(serve.rawPayload, PNG)).toBe(0);
  });

  it("rejects anonymous content requests with 401 (T4 acceptance)", async () => {
    const { body, contentType } = multipartBody("file", "anon.png", "image/png", PNG);
    const up = await app.inject({
      method: "POST",
      url: "/api/files/upload",
      headers: { ...auth(admin.accessToken), "content-type": contentType },
      payload: body,
    });
    const stored = up.json();

    const serve = await app.inject({ method: "GET", url: `/api/files/${stored.id}/content` });
    expect(serve.statusCode).toBe(401);
  });

  it("no longer exposes /uploads/* publicly (static route removed)", async () => {
    const { body, contentType } = multipartBody("file", "gone.png", "image/png", PNG);
    const up = await app.inject({
      method: "POST",
      url: "/api/files/upload",
      headers: { ...auth(admin.accessToken), "content-type": contentType },
      payload: body,
    });
    const stored = up.json();

    const oldPath = await app.inject({ method: "GET", url: stored.url });
    expect(oldPath.statusCode).toBe(404);
  });

  it("hides other tenants' files: cross-tenant request -> 404 (T4 acceptance)", async () => {
    const { body, contentType } = multipartBody("file", "secret.png", "image/png", PNG);
    const up = await app.inject({
      method: "POST",
      url: "/api/files/upload",
      headers: { ...auth(admin.accessToken), "content-type": contentType },
      payload: body,
    });
    const stored = up.json();

    const iso = await createSecondTenant(app, "files-t4");
    const isoLogin = await login(app, iso.email, iso.password, iso.tenantSlug);

    const serve = await app.inject({
      method: "GET",
      url: `/api/files/${stored.id}/content`,
      headers: auth(isoLogin.accessToken),
    });
    expect(serve.statusCode).toBe(404);
  });
});
