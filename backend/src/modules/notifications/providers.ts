// ============================================================
// PART 12 - Notification providers.
//
// Provider interface + registry. The FAKE provider is the default for
// every channel: it "delivers" by writing a NotificationLog row (and
// can simulate failures via NOTIFY_FAKE_FAIL=1 for tests / drills).
//
// Real providers are generic HTTP gateways configured ENTIRELY through
// environment variables - API keys and endpoints are never stored in
// the database:
//   NOTIFY_EMAIL_API_URL    + NOTIFY_EMAIL_API_KEY
//   NOTIFY_SMS_API_URL      + NOTIFY_SMS_API_KEY
//   NOTIFY_WHATSAPP_API_URL + NOTIFY_WHATSAPP_API_KEY
// When the URL is absent the channel falls back to the FAKE provider.
// ============================================================
import type { PrismaClient } from "@prisma/client";

export type Channel = "EMAIL" | "SMS" | "WHATSAPP";

export interface Delivery {
  tenantId: string;
  notificationId: string;
  channel: Channel;
  recipient: string;
  subject: string;
  body: string;
}

export interface NotificationProvider {
  readonly name: string;
  send(prisma: PrismaClient, delivery: Delivery): Promise<void>;
}

/** Development / test stand-in: one NotificationLog row per delivery.
 * Set NOTIFY_FAKE_FAIL=1 to simulate gateway failures (retry drills). */
class FakeProvider implements NotificationProvider {
  readonly name = "FAKE";

  async send(prisma: PrismaClient, d: Delivery): Promise<void> {
    if (process.env.NOTIFY_FAKE_FAIL === "1") {
      throw new Error("Fake provider failure simulation (NOTIFY_FAKE_FAIL=1)");
    }
    await prisma.notificationLog.create({
      data: { tenantId: d.tenantId, notificationId: d.notificationId, channel: d.channel, recipient: d.recipient, subject: d.subject, body: d.body },
    });
  }
}

/** Generic HTTP gateway (real provider): POSTs the message as JSON with
 * a bearer key from the environment. No secret ever touches the DB. */
class HttpGatewayProvider implements NotificationProvider {
  readonly name: string;

  constructor(
    readonly channel: Channel,
    readonly url: string,
    readonly apiKey: string
  ) {
    this.name = `HTTP_${channel}`;
  }

  async send(_prisma: PrismaClient, d: Delivery): Promise<void> {
    const res = await fetch(this.url, {
      method: "POST",
      headers: { "content-type": "application/json", ...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}) },
      body: JSON.stringify({ channel: d.channel, to: d.recipient, subject: d.subject, body: d.body }),
    });
    if (!res.ok) throw new Error(`Gateway responded ${res.status} ${res.statusText}`);
  }
}

const fake = new FakeProvider();

/** Resolve the provider of a channel from the environment. */
export function providerFor(channel: Channel): NotificationProvider {
  const url = process.env[`NOTIFY_${channel}_API_URL`];
  if (url) return new HttpGatewayProvider(channel, url, process.env[`NOTIFY_${channel}_API_KEY`] ?? "");
  return fake;
}
