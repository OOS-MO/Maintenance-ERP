// ============================================================
// PART 12 - Notifications engine: template seeding + rendering,
// manual enqueue, queue processing through the FAKE provider (log
// row + audit), failure handling with exponential back-off and retry
// exhaustion, the retry endpoint, template/settings CRUD, RBAC and
// cross-tenant isolation - plus the end-to-end INVOICE_ISSUED hook.
// ============================================================
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import bcrypt from "bcryptjs";
import { makeApp, auth, login } from "./helpers.js";
import { createFinanceWorld, makeQuotation, type FinanceWorld } from "./finance-helpers.js";
import { seedNotifications } from "../src/notifications-seed.js";

let app: FastifyInstance;
let fw: FinanceWorld;
let mgrToken: string; // notifications.view + manage
let viewerToken: string; // notifications.view only
const j = (r: { json: () => unknown }): any => r.json();

async function grantRole(codes: string[], label: string) {
  const role = await app.prisma.role.create({ data: { tenantId: fw.tenantId, code: `NTF_${label.toUpperCase()}`, name: label } });
  const perms = await app.prisma.permission.findMany({ where: { code: { in: codes } } });
  await app.prisma.rolePermission.createMany({ data: perms.map((p) => ({ roleId: role.id, permissionId: p.id })) });
  const email = `${fw.world.tenantSlug}-${label}@test.local`;
  await app.prisma.user.create({ data: { tenantId: fw.tenantId, email, passwordHash: await bcrypt.hash("NtfWorld@123!", 10), fullName: `NTF ${label}`, roles: { create: [{ roleId: role.id }] } } });
  return (await login(app, email, "NtfWorld@123!")).accessToken;
}

async function enqueue(payload: Record<string, unknown>, recipient = "customer@example.com", token = mgrToken) {
  const res = await app.inject({
    method: "POST",
    url: "/api/notifications",
    headers: auth(token),
    payload: { code: "INVOICE_ISSUED", channel: "EMAIL", recipient, payload },
  });
  expect(res.statusCode).toBe(201);
  return j(res);
}

async function runQueue(token = mgrToken) {
  const res = await app.inject({ method: "POST", url: "/api/notifications/process", headers: auth(token), payload: {} });
  expect(res.statusCode).toBe(200);
  return j(res);
}

beforeAll(async () => {
  app = await makeApp();
  fw = await createFinanceWorld(app);
  await seedNotifications(app.prisma, fw.tenantId);
  mgrToken = await grantRole(["notifications.view", "notifications.manage"], "ntf-manager");
  viewerToken = await grantRole(["notifications.view"], "ntf-viewer");
  // the world's customer has no email - give it one for the end-to-end hook
  await app.prisma.customer.update({ where: { id: fw.customerId }, data: { email: "acc-world@example.com" } });
});
afterAll(async () => {
  delete process.env.NOTIFY_FAKE_FAIL;
  await app.close();
});

describe("seeding", () => {
  it("seeds the four templates and the channel settings", async () => {
    const templates = j(await app.inject({ method: "GET", url: "/api/notifications/templates", headers: auth(viewerToken) }));
    expect(templates.items.map((t: { code: string }) => t.code).sort()).toEqual(["INVOICE_ISSUED", "PAYMENT_RECORDED", "RECEIPT_RECORDED", "WORK_ORDER_SCHEDULED"]);
    const settings = j(await app.inject({ method: "GET", url: "/api/notifications/settings", headers: auth(viewerToken) }));
    const byChannel = Object.fromEntries(settings.items.map((s: { channel: string; enabled: boolean }) => [s.channel, s.enabled]));
    expect(byChannel).toEqual({ EMAIL: true, SMS: false, WHATSAPP: false });
  });
});

describe("rendering and enqueue", () => {
  it("renders {{placeholders}} from the payload (missing keys become empty)", async () => {
    const n = await enqueue({ invoiceNumber: "INV-1", customerName: "ACME", total: "1140.00", currency: "EGP", issueDate: "2026-12-10", dueDate: "2026-12-24" });
    expect(n.status).toBe("QUEUED");
    expect(n.subject).toBe("Invoice INV-1 issued");
    expect(n.body).toContain("Dear ACME,");
    expect(n.body).toContain("Invoice INV-1 for 1140.00 EGP was issued on 2026-12-10 and is due on 2026-12-24.");
    // a non-existent template code is rejected
    const bad = await app.inject({ method: "POST", url: "/api/notifications", headers: auth(mgrToken), payload: { code: "NOPE", channel: "EMAIL", recipient: "x@y.z", payload: {} } });
    expect(bad.statusCode).toBe(404);
    expect(j(bad).error.code).toBe("TEMPLATE_NOT_FOUND");
  });
});

describe("queue processing (FAKE provider)", () => {
  it("delivers, writes the log row and audits the send", async () => {
    const n = await enqueue({ invoiceNumber: "INV-2", customerName: "Beta", total: "10.00", currency: "EGP" });
    const result = await runQueue();
    expect(result.sent).toBeGreaterThanOrEqual(1); // INV-2 (and any earlier queued row)
    expect(result.failed).toBe(0);
    const sent = await app.prisma.notification.findUniqueOrThrow({ where: { id: n.id } });
    expect(sent.status).toBe("SENT");
    expect(sent.attempts).toBe(1);
    expect(sent.sentAt).toBeTruthy();
    const log = await app.prisma.notificationLog.findFirstOrThrow({ where: { notificationId: n.id } });
    expect(log.subject).toBe("Invoice INV-2 issued");
    expect(log.recipient).toBe("customer@example.com");
    const audits = await app.prisma.auditLog.findMany({ where: { tenantId: fw.tenantId, entityId: n.id } });
    expect(audits.some((a) => a.action === "NOTIFICATION_SENT")).toBe(true);
    // processing again has nothing to do
    expect((await runQueue()).sent).toBe(0);
  });

  it("fails with back-off: retries only after the window, then exhausts", async () => {
    process.env.NOTIFY_FAKE_FAIL = "1";
    const n = await enqueue({ invoiceNumber: "INV-3", customerName: "Gamma", total: "1.00", currency: "EGP" });

    // attempt 1 fails
    const first = await runQueue();
    expect(first).toMatchObject({ failed: 1, sent: 0 });
    let row = await app.prisma.notification.findUniqueOrThrow({ where: { id: n.id } });
    expect(row.status).toBe("FAILED");
    expect(row.attempts).toBe(1);
    expect(row.lastError).toContain("NOTIFY_FAKE_FAIL");
    expect(await app.prisma.notificationLog.count({ where: { notificationId: n.id } })).toBe(0); // nothing delivered

    // immediate re-process: the back-off window (>= 1 min) has not passed
    const tooSoon = await runQueue();
    expect(tooSoon.processed).toBe(0);

    // after the window it retries (attempt 2 fails again)
    await app.prisma.notification.update({ where: { id: n.id }, data: { lastAttemptAt: new Date(Date.now() - 5 * 60_000) } });
    expect((await runQueue()).failed).toBe(1);
    row = await app.prisma.notification.findUniqueOrThrow({ where: { id: n.id } });
    expect(row.attempts).toBe(2);

    // attempt 3 fails -> retries exhausted (max 3)
    await app.prisma.notification.update({ where: { id: n.id }, data: { lastAttemptAt: new Date(Date.now() - 5 * 60_000) } });
    expect((await runQueue()).failed).toBe(1);
    row = await app.prisma.notification.findUniqueOrThrow({ where: { id: n.id } });
    expect(row.attempts).toBe(3);
    expect(row.status).toBe("FAILED");

    // beyond max attempts the queue never picks it up again
    await app.prisma.notification.update({ where: { id: n.id }, data: { lastAttemptAt: new Date(Date.now() - 60 * 60_000) } });
    expect((await runQueue()).processed).toBe(0);
    const retry = await app.inject({ method: "POST", url: `/api/notifications/${n.id}/retry`, headers: auth(mgrToken), payload: {} });
    expect(retry.statusCode).toBe(409);
    expect(j(retry).error.code).toBe("RETRIES_EXHAUSTED");
    const failedAudits = await app.prisma.auditLog.count({ where: { tenantId: fw.tenantId, entityId: n.id, action: "NOTIFICATION_DELIVERY_FAILED" } });
    expect(failedAudits).toBe(3); // every attempt is audited
    delete process.env.NOTIFY_FAKE_FAIL;
  });

  it("recovers on a later attempt once the gateway works again", async () => {
    process.env.NOTIFY_FAKE_FAIL = "1";
    const n = await enqueue({ invoiceNumber: "INV-4", customerName: "Delta", total: "2.00", currency: "EGP" });
    expect((await runQueue()).failed).toBe(1);
    delete process.env.NOTIFY_FAKE_FAIL;
    await app.prisma.notification.update({ where: { id: n.id }, data: { lastAttemptAt: new Date(Date.now() - 5 * 60_000) } });
    expect((await runQueue()).sent).toBe(1);
    const row = await app.prisma.notification.findUniqueOrThrow({ where: { id: n.id } });
    expect(row.status).toBe("SENT");
    expect(row.attempts).toBe(2); // 1 failure + 1 success
  });

  it("rejects retry for non-FAILED notifications", async () => {
    const n = await enqueue({ invoiceNumber: "INV-5", customerName: "Epsilon", total: "3.00", currency: "EGP" });
    const queued = await app.inject({ method: "POST", url: `/api/notifications/${n.id}/retry`, headers: auth(mgrToken), payload: {} });
    expect(queued.statusCode).toBe(409);
    await runQueue();
    const sent = await app.inject({ method: "POST", url: `/api/notifications/${n.id}/retry`, headers: auth(mgrToken), payload: {} });
    expect(sent.statusCode).toBe(409);
  });
});

describe("business hooks", () => {
  it("issuing an invoice queues the customer notification (best-effort)", async () => {
    const quote = await makeQuotation(app, fw);
    const inv = j(await app.inject({ method: "POST", url: "/api/finance/invoices", headers: auth(fw.token), payload: { quotationId: quote.id } }));
    expect((await app.inject({ method: "POST", url: `/api/finance/invoices/${inv.id}/issue`, headers: auth(fw.token), payload: {} })).statusCode).toBe(200);
    const queued = await app.prisma.notification.findFirstOrThrow({ where: { tenantId: fw.tenantId, templateCode: "INVOICE_ISSUED", sourceId: inv.id } });
    expect(queued.recipient).toBe("acc-world@example.com");
    expect(queued.subject).toContain(inv.invoiceNumber);
    expect(queued.body).toContain("Acc World");
    expect(queued.status).toBe("QUEUED");
  });
});

describe("RBAC and tenant isolation", () => {
  it("viewers read but cannot write; other permissions do not grant access", async () => {
    expect((await app.inject({ method: "GET", url: "/api/notifications", headers: auth(viewerToken) })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/api/notifications/templates", headers: auth(viewerToken) })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: "/api/notifications/process", headers: auth(viewerToken), payload: {} })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: "/api/notifications", headers: auth(viewerToken), payload: { code: "INVOICE_ISSUED", channel: "EMAIL", recipient: "x@y.z", payload: {} } })).statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url: "/api/notifications", headers: auth(fw.token) })).statusCode).toBe(403); // full finance access, no notifications permissions
  });

  it("another tenant cannot see this tenant's notifications", async () => {
    const other = await createFinanceWorld(app);
    await seedNotifications(app.prisma, other.tenantId);
    const mine = j(await app.inject({ method: "GET", url: "/api/notifications?limit=100", headers: auth(mgrToken) }));
    const otherMgr = await app.prisma.$transaction(async () => {
      const role = await app.prisma.role.create({ data: { tenantId: other.tenantId, code: "NTF_MGR2", name: "mgr2" } });
      const perms = await app.prisma.permission.findMany({ where: { code: { in: ["notifications.view", "notifications.manage"] } } });
      await app.prisma.rolePermission.createMany({ data: perms.map((p) => ({ roleId: role.id, permissionId: p.id })) });
      const email = `${other.world.tenantSlug}-mgr2@test.local`;
      await app.prisma.user.create({ data: { tenantId: other.tenantId, email, passwordHash: await bcrypt.hash("NtfWorld@123!", 10), fullName: "Other Mgr", roles: { create: [{ roleId: role.id }] } } });
      return (await login(app, email, "NtfWorld@123!")).accessToken;
    });
    const theirs = j(await app.inject({ method: "GET", url: "/api/notifications?limit=100", headers: auth(otherMgr) }));
    expect(theirs.total).toBe(0);
    expect(mine.total).toBeGreaterThan(0);
    const anyId = mine.items[0].id;
    expect((await app.inject({ method: "GET", url: `/api/notifications/${anyId}`, headers: auth(otherMgr) })).statusCode).toBe(404);
  });
});
