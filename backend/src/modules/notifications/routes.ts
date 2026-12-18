// ============================================================
// PART 12 - Notifications  /api/notifications
//
//  GET    /                   queue list (filters: status, channel)
//  GET    /:id                one notification + its delivery log
//  POST   /                   manual enqueue (renders an ACTIVE template)
//  POST   /:id/retry          requeue a FAILED notification
//  POST   /process            deliver the queue (retry/back-off, audit)
//  GET|POST|PATCH /templates  template CRUD ({{placeholders}})
//  GET|PUT /settings          per-channel switches + default recipients
//
// Reads: notifications.view. Writes: notifications.manage.
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { listQuerySchema, buildOrderBy, pageWindow, parseBody } from "../../services/list-query.js";
import { toWire } from "../finance/common.js";
import { CHANNELS, MAX_ATTEMPTS, notifyEvent, processQueue, renderTemplate, backoffMs } from "./queue.js";

const ZCHANNEL = z.enum(["EMAIL", "SMS", "WHATSAPP"]);

const enqueueSchema = z.object({
  code: z.string().trim().min(1).max(60),
  channel: ZCHANNEL,
  recipient: z.string().trim().min(3).max(200),
  payload: z.record(z.string(), z.unknown()).default({}),
});

const templateSchema = z.object({
  code: z.string().trim().min(1).max(60).regex(/^[A-Z0-9_]+$/, "Template codes use A-Z, 0-9 and underscores"),
  channel: ZCHANNEL,
  subject: z.string().trim().min(1).max(300),
  body: z.string().trim().min(1).max(5000),
  isActive: z.boolean().optional().default(true),
});
const templatePatch = templateSchema.partial();

const settingsSchema = z.object({
  channel: ZCHANNEL,
  enabled: z.boolean(),
  defaultRecipient: z.string().trim().max(200).nullish(),
});

export default async function notificationRoutes(app: FastifyInstance) {
  const view = { preHandler: [app.requirePermission("notifications.view")] };
  const manage = { preHandler: [app.requirePermission("notifications.manage")] };

  // ---------------- Queue ----------------
  app.get("/", view, async (req) => {
    const q = listQuerySchema.extend({ status: z.enum(["QUEUED", "SENT", "FAILED"]).optional(), channel: ZCHANNEL.optional() }).parse(req.query);
    const where = {
      tenantId: req.user!.tenantId,
      ...(q.status ? { status: q.status } : {}),
      ...(q.channel ? { channel: q.channel } : {}),
    };
    const [total, items] = await Promise.all([
      app.prisma.notification.count({ where }),
      app.prisma.notification.findMany({ where, orderBy: buildOrderBy(q, { createdAt: "createdAt", status: "status", channel: "channel" }), ...pageWindow(q) }),
    ]);
    return { total, page: q.page, limit: q.limit, items: toWire(items) };
  });

  app.get<{ Params: { id: string } }>("/:id", view, async (req) => {
    const n = await app.prisma.notification.findFirst({ where: { id: req.params.id, tenantId: req.user!.tenantId } });
    if (!n) throw new AppError(404, "NOT_FOUND", "Notification not found");
    const logs = await app.prisma.notificationLog.findMany({ where: { tenantId: req.user!.tenantId, notificationId: n.id }, orderBy: { sentAt: "desc" } });
    return toWire({ ...n, logs });
  });

  app.post("/", manage, async (req, reply) => {
    const body = parseBody(enqueueSchema, req.body);
    const tenantId = req.user!.tenantId;
    const template = await app.prisma.notificationTemplate.findFirst({ where: { tenantId, code: body.code, channel: body.channel, isActive: true } });
    if (!template) throw new AppError(404, "TEMPLATE_NOT_FOUND", `No active ${body.channel} template with code ${body.code}`);
    const created = await app.prisma.notification.create({
      data: {
        tenantId,
        templateCode: body.code,
        channel: body.channel,
        recipient: body.recipient,
        subject: renderTemplate(template.subject, body.payload).slice(0, 300),
        body: renderTemplate(template.body, body.payload),
        payload: body.payload as Prisma.InputJsonValue,
        createdBy: req.user!.id,
      },
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "notifications", action: "NOTIFICATION_ENQUEUED", entityType: "Notification", entityId: created.id, after: { templateCode: body.code, channel: body.channel, recipient: body.recipient }, ...requestMeta(req) });
    reply.status(201);
    return toWire(created);
  });

  app.post<{ Params: { id: string } }>("/:id/retry", manage, async (req) => {
    const tenantId = req.user!.tenantId;
    const n = await app.prisma.notification.findFirst({ where: { id: req.params.id, tenantId } });
    if (!n) throw new AppError(404, "NOT_FOUND", "Notification not found");
    if (n.status !== "FAILED") throw new AppError(409, "INVALID_STATE", `Only FAILED notifications can be retried (this one is ${n.status})`);
    if (n.attempts >= MAX_ATTEMPTS) throw new AppError(409, "RETRIES_EXHAUSTED", `This notification already had ${n.attempts} attempts (max ${MAX_ATTEMPTS})`);
    const updated = await app.prisma.notification.update({ where: { id: n.id }, data: { status: "QUEUED" } });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "notifications", action: "NOTIFICATION_RETRIED", entityType: "Notification", entityId: n.id, after: { templateCode: n.templateCode, attempts: n.attempts }, ...requestMeta(req) });
    return toWire(updated);
  });

  app.post("/process", manage, async (req) => {
    const tenantId = req.user!.tenantId;
    const result = await processQueue(app, tenantId, req.user!.id);
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "notifications", action: "NOTIFICATION_QUEUE_PROCESSED", entityType: "Notification", after: result as unknown as Record<string, unknown>, ...requestMeta(req) });
    return toWire(result);
  });

  app.get("/process/meta", view, async () => {
    return { maxAttempts: MAX_ATTEMPTS, backoffMinutes: [1, 2, 4].map((m) => m), backoffMs: [1, 2, 4].map((a) => backoffMs(a)), channels: CHANNELS };
  });

  // ---------------- Templates ----------------
  app.get("/templates", view, async (req) => {
    const items = await app.prisma.notificationTemplate.findMany({ where: { tenantId: req.user!.tenantId }, orderBy: [{ code: "asc" }, { channel: "asc" }] });
    return { items: toWire(items) };
  });

  app.post("/templates", manage, async (req, reply) => {
    const body = parseBody(templateSchema, req.body);
    const tenantId = req.user!.tenantId;
    const exists = await app.prisma.notificationTemplate.findUnique({ where: { tenantId_code_channel: { tenantId, code: body.code, channel: body.channel } } });
    if (exists) throw new AppError(409, "DUPLICATE", `Template ${body.code} / ${body.channel} already exists`);
    const created = await app.prisma.notificationTemplate.create({ data: { tenantId, ...body, createdBy: req.user!.id, updatedBy: req.user!.id } });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "notifications", action: "NOTIFICATION_TEMPLATE_CREATED", entityType: "NotificationTemplate", entityId: created.id, after: { code: body.code, channel: body.channel }, ...requestMeta(req) });
    reply.status(201);
    return toWire(created);
  });

  app.patch<{ Params: { id: string } }>("/templates/:id", manage, async (req) => {
    const body = parseBody(templatePatch, req.body);
    const tenantId = req.user!.tenantId;
    const t = await app.prisma.notificationTemplate.findFirst({ where: { id: req.params.id, tenantId } });
    if (!t) throw new AppError(404, "NOT_FOUND", "Template not found");
    if (body.code && (body.code !== t.code || (body.channel && body.channel !== t.channel))) {
      const clash = await app.prisma.notificationTemplate.findFirst({ where: { tenantId, code: body.code, channel: body.channel ?? t.channel, NOT: { id: t.id } } });
      if (clash) throw new AppError(409, "DUPLICATE", `Template ${body.code} / ${body.channel ?? t.channel} already exists`);
    }
    const updated = await app.prisma.notificationTemplate.update({
      where: { id: t.id },
      data: {
        ...(body.code !== undefined ? { code: body.code } : {}),
        ...(body.channel !== undefined ? { channel: body.channel } : {}),
        ...(body.subject !== undefined ? { subject: body.subject } : {}),
        ...(body.body !== undefined ? { body: body.body } : {}),
        ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
        updatedBy: req.user!.id,
      },
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "notifications", action: "NOTIFICATION_TEMPLATE_UPDATED", entityType: "NotificationTemplate", entityId: t.id, before: { code: t.code, channel: t.channel, isActive: t.isActive }, after: { code: updated.code, channel: updated.channel, isActive: updated.isActive }, ...requestMeta(req) });
    return toWire(updated);
  });

  // ---------------- Settings ----------------
  app.get("/settings", view, async (req) => {
    const rows = await app.prisma.notificationSetting.findMany({ where: { tenantId: req.user!.tenantId }, orderBy: { channel: "asc" } });
    const byChannel = new Map(rows.map((r) => [r.channel, r]));
    const items = CHANNELS.map((channel) => ({
      channel,
      enabled: byChannel.get(channel)?.enabled ?? channel === "EMAIL",
      defaultRecipient: byChannel.get(channel)?.defaultRecipient ?? null,
    }));
    return { items };
  });

  app.put("/settings", manage, async (req) => {
    const body = parseBody(settingsSchema, req.body);
    const tenantId = req.user!.tenantId;
    const updated = await app.prisma.notificationSetting.upsert({
      where: { tenantId_channel: { tenantId, channel: body.channel } },
      update: { enabled: body.enabled, defaultRecipient: body.defaultRecipient ?? null, updatedBy: req.user!.id },
      create: { tenantId, channel: body.channel, enabled: body.enabled, defaultRecipient: body.defaultRecipient ?? null, updatedBy: req.user!.id },
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "notifications", action: "NOTIFICATION_SETTING_UPDATED", entityType: "NotificationSetting", entityId: updated.id, after: { channel: body.channel, enabled: body.enabled, defaultRecipient: body.defaultRecipient ?? null }, ...requestMeta(req) });
    return toWire(updated);
  });
}

/** Business-event helper re-export for the finance / operations hooks. */
export { notifyEvent };
