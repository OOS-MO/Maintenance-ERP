import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeApp, loginAdmin, auth } from "./helpers.js";
import { allocateDocumentNumber } from "../src/services/numbering.js";

let app: FastifyInstance;
let admin: Awaited<ReturnType<typeof loginAdmin>>;
let tenantId: string;

beforeAll(async () => {
  app = await makeApp();
  admin = await loginAdmin(app);
  tenantId = (await app.prisma.tenant.findFirstOrThrow({ where: { isDefault: true } })).id;
});
afterAll(async () => { await app.close(); });

describe("document numbering", () => {
  it("sequences are configurable via API and audited", async () => {
    const res = await app.inject({
      method: "PUT",
      url: "/api/numbering/sequences/QUOTATION",
      headers: auth(admin.accessToken),
      payload: { prefix: "QUO", padding: 4, resetPolicy: "YEARLY" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().docType).toBe("QUOTATION");

    const audit = await app.prisma.auditLog.findFirst({
      where: { entityType: "DocumentSequence", action: "SEQUENCE_UPDATED" },
      orderBy: { createdAt: "desc" },
    });
    expect(audit).toBeTruthy();
  });

  it("allocates strictly unique numbers under concurrency", async () => {
    const results = await Promise.all(
      Array.from({ length: 50 }, () => allocateDocumentNumber(app, tenantId, "SERVICE_REQUEST"))
    );
    const unique = new Set(results);
    expect(unique.size).toBe(50);
    // all match the configured format SR-00001 style (5 digits by seed default)
    for (const n of results) expect(n).toMatch(/^SR-\d{5}$/);
  });

  it("numbers are sequential from the current counter", async () => {
    const a = await allocateDocumentNumber(app, tenantId, "SERVICE_REQUEST");
    const b = await allocateDocumentNumber(app, tenantId, "SERVICE_REQUEST");
    const na = Number(a.split("-")[1]);
    const nb = Number(b.split("-")[1]);
    expect(nb).toBe(na + 1);
  });

  it("resets yearly sequences when the period changes", async () => {
    const now = new Date();
    const lastYear = new Date(now.getTime() - 400 * 86_400_000);
    // allocate in the past year twice
    await allocateDocumentNumber(app, tenantId, "INVOICE", lastYear);
    await allocateDocumentNumber(app, tenantId, "INVOICE", lastYear);
    // allocate in the current period -> counter restarts at 1
    const first = await allocateDocumentNumber(app, tenantId, "INVOICE", now);
    expect(first).toBe("INV-00001");
    // but past-period allocations continue the old counter, they are separate
    const seq = await app.prisma.documentSequence.findUniqueOrThrow({
      where: { tenantId_docType: { tenantId, docType: "INVOICE" } },
    });
    expect(seq.nextNumber).toBe(2);
  });

  it("rejects invalid sequence configuration", async () => {
    const res = await app.inject({
      method: "PUT",
      url: "/api/numbering/sequences/BADTYPE_!x",
      headers: auth(admin.accessToken),
      payload: { prefix: "X", padding: 4, resetPolicy: "NEVER" },
    });
    expect(res.statusCode).toBe(400);
  });
});
