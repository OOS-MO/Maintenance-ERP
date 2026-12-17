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

describe("secure file uploads", () => {
  it("uploads a PNG, stores metadata and serves it back", async () => {
    const { body, contentType } = multipartBody("file", "logo.png", "image/png", PNG);
    const res = await app.inject({
      method: "POST",
      url: "/api/files/upload",
      headers: { ...auth(admin.accessToken), "content-type": contentType },
      payload: body,
    });
    expect(res.statusCode).toBe(201);
    const stored = res.json();
    expect(stored.url).toMatch(/^\/uploads\/[a-z0-9]+\.png$/i);
    expect(stored.originalName).toBe("logo.png");

    const serve = await app.inject({ method: "GET", url: stored.url });
    expect(serve.statusCode).toBe(200);
    expect(serve.headers["content-type"]).toContain("image/png");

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
});
