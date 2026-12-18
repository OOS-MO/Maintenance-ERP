// ============================================================
// OOS MAINTENANCE ERP - Notifications seed (PART 12)
//
// Idempotent upserts ONLY (safe to re-run). Creates:
//   * notifications permission catalog rows (module "notifications")
//     - added to the global catalog by the main seed (ALL_PERMISSIONS)
//   * NOTIFICATION_MANAGER system role (view + manage)
//   * four notification templates (invoice issued, receipt recorded,
//     payment recorded, work order scheduled) - existing templates are
//     never overwritten (owner edits preserved)
//   * per-channel settings: EMAIL enabled, SMS / WHATSAPP disabled by
//     default (no real gateway configured out of the box)
// ============================================================
import type { PrismaClient } from "@prisma/client";

export const NOTIFICATION_PERMISSIONS: { code: string; module: string; description: string }[] = [
  { code: "notifications.view", module: "notifications", description: "View notification templates, queue and delivery logs" },
  { code: "notifications.manage", module: "notifications", description: "Manage templates and settings, enqueue and process the notification queue" },
];

export const NOTIFICATION_MANAGER_CODES = ["notifications.view", "notifications.manage"];

const TEMPLATES: { code: string; channel: "EMAIL" | "SMS" | "WHATSAPP"; subject: string; body: string }[] = [
  {
    code: "INVOICE_ISSUED",
    channel: "EMAIL",
    subject: "Invoice {{invoiceNumber}} issued",
    body: "Dear {{customerName}},\n\nInvoice {{invoiceNumber}} for {{total}} {{currency}} was issued on {{issueDate}} and is due on {{dueDate}}.\n\nThank you for your business.",
  },
  {
    code: "RECEIPT_RECORDED",
    channel: "EMAIL",
    subject: "We received your payment - {{receiptNumber}}",
    body: "Dear {{customerName}},\n\nWe recorded {{amount}} {{currency}} on {{receiptDate}} (receipt {{receiptNumber}}). Thank you.",
  },
  {
    code: "PAYMENT_RECORDED",
    channel: "EMAIL",
    subject: "Payment {{paymentNumber}} recorded",
    body: "Payment {{paymentNumber}} of {{amount}} {{currency}} to {{payeeName}} was recorded on {{paymentDate}}.",
  },
  {
    code: "WORK_ORDER_SCHEDULED",
    channel: "EMAIL",
    subject: "Work order {{workOrderNumber}} scheduled",
    body: "Dear {{technicianName}},\n\nWork order {{workOrderNumber}} ({{jobDescription}}) is scheduled for {{scheduledStart}} - {{scheduledEnd}} at {{propertyName}}.\n\nCustomer: {{customerName}}.",
  },
];

const SETTINGS: { channel: "EMAIL" | "SMS" | "WHATSAPP"; enabled: boolean }[] = [
  { channel: "EMAIL", enabled: true },
  { channel: "SMS", enabled: false },
  { channel: "WHATSAPP", enabled: false },
];

export async function seedNotifications(prisma: PrismaClient, tenantId: string) {
  // 1. Templates: create-only (owner edits are never overwritten)
  for (const t of TEMPLATES) {
    const existing = await prisma.notificationTemplate.findUnique({ where: { tenantId_code_channel: { tenantId, code: t.code, channel: t.channel } } });
    if (!existing) {
      await prisma.notificationTemplate.create({ data: { tenantId, code: t.code, channel: t.channel, subject: t.subject, body: t.body } });
    }
  }
  // 2. Settings: create-only with the documented defaults
  for (const s of SETTINGS) {
    await prisma.notificationSetting.upsert({
      where: { tenantId_channel: { tenantId, channel: s.channel } },
      update: {},
      create: { tenantId, channel: s.channel, enabled: s.enabled },
    });
  }
  // 3. NOTIFICATION_MANAGER system role (upsert-only baseline grants)
  const role = await prisma.role.upsert({
    where: { tenantId_code: { tenantId, code: "NOTIFICATION_MANAGER" } },
    update: { name: "Notification Manager" },
    create: { tenantId, code: "NOTIFICATION_MANAGER", name: "Notification Manager", description: "Manage notification templates, settings and the delivery queue (system role, PART 12)", isSystem: true },
  });
  const wanted = await prisma.permission.findMany({ where: { code: { in: NOTIFICATION_MANAGER_CODES } } });
  const existing = await prisma.rolePermission.findMany({ where: { roleId: role.id }, select: { permissionId: true } });
  const have = new Set(existing.map((r) => r.permissionId));
  const missing = wanted.filter((p) => !have.has(p.id));
  if (missing.length > 0) {
    await prisma.rolePermission.createMany({ data: missing.map((p) => ({ roleId: role.id, permissionId: p.id })), skipDuplicates: true });
  }
}
