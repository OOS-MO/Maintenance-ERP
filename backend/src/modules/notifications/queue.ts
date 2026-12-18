// ============================================================
// PART 12 - Notification queue core.
//
//   renderTemplate : {{placeholders}} -> text (missing keys -> "")
//   notifyEvent    : best-effort enqueue after a business posting
//                    (never throws - notifications must not break the
//                    business flow)
//   processQueue   : deliver QUEUED (+ retryable FAILED) rows with
//                    exponential back-off and a full audit trail
// ============================================================
import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import { writeAudit } from "../../services/audit.js";
import { providerFor, type Channel } from "./providers.js";

export const CHANNELS: Channel[] = ["EMAIL", "SMS", "WHATSAPP"];
export const MAX_ATTEMPTS = 3;
/** Exponential back-off: 1 min, 2 min, 4 min ... between attempts. */
export const backoffMs = (attempts: number) => Math.min(60, 2 ** Math.max(0, attempts - 1)) * 60_000;

/** Replace every {{placeholder}} with the payload value (missing -> ""). */
export function renderTemplate(text: string, payload: Record<string, unknown>): string {
  return text.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, key: string) => {
    const v = payload[key];
    return v === null || v === undefined ? "" : String(v);
  });
}

export interface EventRecipient {
  email?: string | null;
  phone?: string | null;
}

export interface NotifyEventInput {
  /** template code, e.g. INVOICE_ISSUED */
  code: string;
  recipient: EventRecipient;
  payload: Record<string, unknown>;
  sourceType?: string;
  sourceId?: string;
  userId?: string | null;
}

/**
 * Enqueue a notification event on every enabled channel that has an
 * ACTIVE template and a resolvable recipient (channel address, else the
 * channel's defaultRecipient setting). Best-effort: every error is
 * swallowed - a notification problem must never fail the business
 * operation that triggered it.
 */
export async function notifyEvent(app: FastifyInstance, tenantId: string, event: NotifyEventInput): Promise<void> {
  try {
    for (const channel of CHANNELS) {
      const setting = await app.prisma.notificationSetting.findUnique({ where: { tenantId_channel: { tenantId, channel } } });
      // no row = channel not configured; only EMAIL is on by default (seed)
      const enabled = setting ? setting.enabled : channel === "EMAIL";
      if (!enabled) continue;
      const template = await app.prisma.notificationTemplate.findFirst({ where: { tenantId, code: event.code, channel, isActive: true } });
      if (!template) continue;
      let to = channel === "EMAIL" ? event.recipient.email : event.recipient.phone;
      if (!to) to = setting?.defaultRecipient ?? null;
      if (!to) continue;
      await app.prisma.notification.create({
        data: {
          tenantId,
          templateCode: event.code,
          channel,
          recipient: to,
          subject: renderTemplate(template.subject, event.payload).slice(0, 300),
          body: renderTemplate(template.body, event.payload),
          payload: event.payload as Prisma.InputJsonValue,
          sourceType: event.sourceType ?? null,
          sourceId: event.sourceId ?? null,
          createdBy: event.userId ?? null,
        },
      });
    }
  } catch {
    // best-effort by design
  }
}

export interface ProcessResult {
  processed: number;
  sent: number;
  failed: number;
  skipped: number;
}

/**
 * Deliver the queue: up to `limit` notifications that are QUEUED, or
 * FAILED with attempts < MAX_ATTEMPTS whose back-off window has passed.
 * Every attempt is audited (NOTIFICATION_SENT / NOTIFICATION_DELIVERY_FAILED).
 */
export async function processQueue(app: FastifyInstance, tenantId: string, userId: string, limit = 50): Promise<ProcessResult> {
  const now = new Date();
  const candidates = await app.prisma.notification.findMany({
    where: {
      tenantId,
      OR: [
        { status: "QUEUED" },
        { status: "FAILED", attempts: { lt: MAX_ATTEMPTS }, lastAttemptAt: { lte: new Date(now.getTime() - backoffMs(1)) } },
      ],
    },
    orderBy: [{ attempts: "asc" }, { createdAt: "asc" }],
    take: limit,
  });
  let sent = 0;
  let failed = 0;
  let skipped = 0;
  for (const n of candidates) {
    if (n.status === "FAILED" && n.lastAttemptAt) {
      const dueAt = new Date(n.lastAttemptAt.getTime() + backoffMs(n.attempts));
      if (dueAt > now) {
        skipped++; // back-off window not over yet
        continue;
      }
    }
    const attempts = n.attempts + 1;
    try {
      await providerFor(n.channel as Channel).send(app.prisma, { tenantId, notificationId: n.id, channel: n.channel as Channel, recipient: n.recipient, subject: n.subject, body: n.body });
      await app.prisma.notification.update({ where: { id: n.id }, data: { status: "SENT", attempts, lastAttemptAt: new Date(), sentAt: new Date(), lastError: null } });
      sent++;
      await writeAudit(app, { tenantId, userId, module: "notifications", action: "NOTIFICATION_SENT", entityType: "Notification", entityId: n.id, after: { templateCode: n.templateCode, channel: n.channel, recipient: n.recipient, attempts } });
    } catch (e) {
      const error = String((e as Error).message).slice(0, 500);
      await app.prisma.notification.update({ where: { id: n.id }, data: { status: "FAILED", attempts, lastAttemptAt: new Date(), lastError: error } });
      failed++;
      await writeAudit(app, { tenantId, userId, module: "notifications", action: "NOTIFICATION_DELIVERY_FAILED", entityType: "Notification", entityId: n.id, after: { templateCode: n.templateCode, channel: n.channel, recipient: n.recipient, attempts, error } });
    }
  }
  return { processed: candidates.length, sent, failed, skipped };
}
