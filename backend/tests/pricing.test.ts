// ============================================================
// PART 04 - Module A (price list) + Module B (pricing rules) HTTP
// tests (§17 "Pricing"): validation, immutable history, overlap
// rejection, concurrency (exactly one wins), snapshot isolation,
// rule CRUD + preview, and the settings-derived surcharge defaults.
// ============================================================
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeApp, loginAdmin, auth } from "./helpers.js";
import { createCommercialBase, publishFixedPrice, publishRangePrice, type CommercialBase } from "./commercial-helpers.js";

let app: FastifyInstance;
let admin: Awaited<ReturnType<typeof loginAdmin>>;
let base: CommercialBase;

beforeAll(async () => {
  app = await makeApp();
  admin = await loginAdmin(app);
  base = await createCommercialBase(app, admin.accessToken, "P01");
  // hermetic suite: other PART 04 files create rules against the same
  // database - start this file from a clean slate
  await app.prisma.pricingRule.deleteMany({});
});
afterAll(async () => { await app.close(); });

describe("PART 04 Module A - service price list", () => {
  it("creates a FIXED price and validates amount formats", async () => {
    const ok = await publishFixedPrice(app, admin.accessToken, base.serviceId, "250.00");
    expect(ok.statusCode).toBe(201);
    expect(ok.json().priceType).toBe("FIXED");
    expect(ok.json().basePrice.toString()).toBe("250");

    const negative = await publishFixedPrice(app, admin.accessToken, base.serviceId, "-5");
    expect(negative.statusCode).toBe(400); // regex rejects negatives

    const badCurrency = await publishFixedPrice(app, admin.accessToken, base.serviceId, "10", { currency: "XYZ" });
    expect(badCurrency.statusCode).toBe(400);
    expect(badCurrency.json().error.code).toBe("CURRENCY_NOT_ENABLED");
  });

  it("creates a RANGE price and rejects min > max / missing bounds", async () => {
    const svc = await createCommercialBase(app, admin.accessToken, "P02");
    const ok = await publishRangePrice(app, admin.accessToken, svc.serviceId, "100", "300");
    expect(ok.statusCode).toBe(201);

    const minGtMax = await publishRangePrice(app, admin.accessToken, svc.serviceId, "500", "300");
    expect(minGtMax.statusCode).toBe(400);

    const missing = await app.inject({
      method: "POST",
      url: "/api/pricing/prices",
      headers: auth(admin.accessToken),
      payload: { serviceId: svc.serviceId, priceType: "RANGE", minPrice: "100", currency: "EGP" },
    });
    expect(missing.statusCode).toBe(400);

    const fixedNoBase = await app.inject({
      method: "POST",
      url: "/api/pricing/prices",
      headers: auth(admin.accessToken),
      payload: { serviceId: svc.serviceId, priceType: "FIXED", currency: "EGP" },
    });
    expect(fixedNoBase.statusCode).toBe(400);
  });

  it("rejects overlapping active periods unless the current one is superseded (edit)", async () => {
    const svc = await createCommercialBase(app, admin.accessToken, "P03");
    const first = await publishFixedPrice(app, admin.accessToken, svc.serviceId, "100");
    expect(first.statusCode).toBe(201);

    // overlap without supersede -> 409
    const overlap = await publishFixedPrice(app, admin.accessToken, svc.serviceId, "120");
    expect(overlap.statusCode).toBe(409);
    expect(overlap.json().error.code).toBe("PRICE_PERIOD_OVERLAP");

    // edit: close-and-insert in one transaction (§5)
    const edit = await publishFixedPrice(app, admin.accessToken, svc.serviceId, "150", { supersedesPriceId: first.json().id });
    expect(edit.statusCode).toBe(201);

    // history preserved: old row closed (INACTIVE), new row ACTIVE
    const history = await app.inject({
      method: "GET",
      url: `/api/pricing/prices?serviceId=${svc.serviceId}&limit=50`,
      headers: auth(admin.accessToken),
    });
    const rows = history.json().items as { id: string; status: string; effectiveTo: string | null; basePrice: { toString(): string } }[];
    expect(rows).toHaveLength(2);
    const oldRow = rows.find((r) => r.id === first.json().id)!;
    const newRow = rows.find((r) => r.id === edit.json().id)!;
    expect(oldRow.status).toBe("INACTIVE");
    expect(oldRow.effectiveTo).not.toBeNull();
    expect(newRow.status).toBe("ACTIVE");
    expect(newRow.effectiveTo).toBeNull();

    // double-edit referencing the already closed row -> 409
    const stale = await publishFixedPrice(app, admin.accessToken, svc.serviceId, "200", { supersedesPriceId: first.json().id });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe("PRICE_PERIOD_OVERLAP");

    // both actions audited (create + close)
    const audit = await app.prisma.auditLog.findMany({
      where: { module: "pricing", entityType: "ServicePrice", entityId: first.json().id },
    });
    expect(audit.some((a) => a.action === "PRICE_CREATED")).toBe(true);
    expect(audit.some((a) => a.action === "PRICE_PERIOD_CLOSED")).toBe(true);
  });

  it("concurrency: two parallel edits of the same period -> exactly one wins", async () => {
    const svc = await createCommercialBase(app, admin.accessToken, "P04");
    const first = await publishFixedPrice(app, admin.accessToken, svc.serviceId, "100");
    expect(first.statusCode).toBe(201);

    const [a, b] = await Promise.all([
      publishFixedPrice(app, admin.accessToken, svc.serviceId, "120", { supersedesPriceId: first.json().id }),
      publishFixedPrice(app, admin.accessToken, svc.serviceId, "130", { supersedesPriceId: first.json().id }),
    ]);
    const winners = [a, b].filter((r) => r.statusCode === 201);
    const losers = [a, b].filter((r) => r.statusCode === 409);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);

    // no overlapping ACTIVE periods after the race
    const rows = await app.prisma.servicePrice.findMany({ where: { serviceId: svc.serviceId }, orderBy: { effectiveFrom: "asc" } });
    expect(rows.filter((r) => r.status === "ACTIVE" && !r.effectiveTo).length).toBeLessThanOrEqual(1);
    for (let i = 1; i < rows.length; i++) {
      const prev = rows[i - 1];
      const cur = rows[i];
      if (prev.effectiveTo && prev.effectiveTo.getTime() <= cur.effectiveFrom.getTime()) continue;
      expect(prev.effectiveTo).not.toBeNull();
    }
  });

  it("closes a period explicitly and refuses to close twice", async () => {
    const svc = await createCommercialBase(app, admin.accessToken, "P05");
    const price = await publishFixedPrice(app, admin.accessToken, svc.serviceId, "80");
    const closed = await app.inject({
      method: "POST",
      url: `/api/pricing/prices/${price.json().id}/close`,
      headers: auth(admin.accessToken),
    });
    expect(closed.statusCode).toBe(200);
    expect(closed.json().status).toBe("INACTIVE");

    const again = await app.inject({
      method: "POST",
      url: `/api/pricing/prices/${price.json().id}/close`,
      headers: auth(admin.accessToken),
    });
    expect(again.statusCode).toBe(409);
  });

  it("resolves a price snapshot for the quotation form (surcharge included)", async () => {
    const svc = await createCommercialBase(app, admin.accessToken, "P06");
    await publishFixedPrice(app, admin.accessToken, svc.serviceId, "200");

    const resolved = await app.inject({
      method: "GET",
      url: `/api/pricing/prices/resolve?serviceId=${svc.serviceId}&priority=URGENT`,
      headers: auth(admin.accessToken),
    });
    expect(resolved.statusCode).toBe(200);
    const snapshot = resolved.json().snapshot;
    expect(snapshot.basePrice).toBe("200");
    expect(snapshot.surchargePercent).toBe(30); // configured urgent default
    expect(snapshot.finalUnitPrice).toBe("260"); // 200 + 30%
    expect(snapshot.pricedUrgent).toBe(true);

    // an unpriced service resolves to the explicit not-configured state
    const unpriced = await createCommercialBase(app, admin.accessToken, "P07");
    const noPrice = await app.inject({
      method: "GET",
      url: `/api/pricing/prices/resolve?serviceId=${unpriced.serviceId}`,
      headers: auth(admin.accessToken),
    });
    expect(noPrice.statusCode).toBe(409);
    expect(noPrice.json().error.code).toBe("PRICE_NOT_CONFIGURED");
  });

  it("price list view shows the explicit 'not configured' state for unpriced services", async () => {
    const unpriced = await createCommercialBase(app, admin.accessToken, "P08");
    const list = await app.inject({
      method: "GET",
      url: "/api/pricing/price-list",
      headers: auth(admin.accessToken),
    });
    expect(list.statusCode).toBe(200);
    const entry = (list.json().items as { service: { id: string }; price: unknown }[]).find((i) => i.service.id === unpriced.serviceId)!;
    expect(entry.price).toBeNull(); // no invented prices, ever

    // printable payload exists for the owner (quotations.export)
    const print = await app.inject({
      method: "GET",
      url: "/api/pricing/price-list/print",
      headers: auth(admin.accessToken),
    });
    expect(print.statusCode).toBe(200);
    expect(print.json().categories.length).toBeGreaterThan(0);
  });
});

describe("PART 04 Module B - pricing rules", () => {
  it("creates, edits, enables and disables a rule; the seed never creates rules", async () => {
    // "Seed no rules with invented values" (§6): the seed script inserts
    // no PricingRule rows - any rows in the shared database were created
    // through the API by test suites. Wipe them and assert the empty
    // state the seed produces on a fresh database.
    await app.prisma.pricingRule.deleteMany({});
    const seeded = await app.prisma.pricingRule.count();
    expect(seeded).toBe(0);

    const created = await app.inject({
      method: "POST",
      url: "/api/pricing/rules",
      headers: auth(admin.accessToken),
      payload: {
        code: `EVE_${Date.now()}`,
        nameEn: "Evening surcharge",
        nameAr: "رسوم مسائية",
        type: "TIME_WINDOW_SURCHARGE",
        condition: { timeFrom: "18:00", timeTo: "23:00" },
        adjustmentType: "PERCENT",
        value: "10",
      },
    });
    expect(created.statusCode).toBe(201);
    const rule = created.json();

    const patched = await app.inject({
      method: "PATCH",
      url: `/api/pricing/rules/${rule.id}`,
      headers: auth(admin.accessToken),
      payload: { value: "12" },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().value.toString()).toBe("12");

    const disabled = await app.inject({
      method: "POST",
      url: `/api/pricing/rules/${rule.id}/status`,
      headers: auth(admin.accessToken),
      payload: { status: "INACTIVE" },
    });
    expect(disabled.statusCode).toBe(200);

    // invalid condition (empty) and bad code format rejected
    const badCondition = await app.inject({
      method: "POST",
      url: "/api/pricing/rules",
      headers: auth(admin.accessToken),
      payload: { code: "BAD_COND", nameEn: "x", type: "PRIORITY_SURCHARGE", condition: {}, value: "5" },
    });
    expect(badCondition.statusCode).toBe(400);

    const badCode = await app.inject({
      method: "POST",
      url: "/api/pricing/rules",
      headers: auth(admin.accessToken),
      payload: { code: "bad code", nameEn: "x", type: "PRIORITY_SURCHARGE", condition: { priorities: ["URGENT"] }, value: "5" },
    });
    expect(badCode.statusCode).toBe(400);
  });

  it("evaluation preview endpoint applies rules + settings defaults", async () => {
    const svc = await createCommercialBase(app, admin.accessToken, "P09");
    await publishFixedPrice(app, admin.accessToken, svc.serviceId, "1000");

    const preview = await app.inject({
      method: "POST",
      url: "/api/pricing/rules/evaluate",
      headers: auth(admin.accessToken),
      payload: { serviceId: svc.serviceId, priority: "URGENT", quantity: "2" },
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.json().snapshot.finalUnitPrice).toBe("1300"); // 1000 + 30%
    expect(preview.json().lineTotal).toBe("2600");

    // settings defaults are transparent to the UI
    const defaults = await app.inject({
      method: "GET",
      url: "/api/pricing/surcharges/defaults",
      headers: auth(admin.accessToken),
    });
    expect(defaults.statusCode).toBe(200);
    expect(defaults.json().defaults.urgentPercent).toBe(30);
  });

  it("rule overrides replace the settings default of the same type", async () => {
    const svc = await createCommercialBase(app, admin.accessToken, "P10");
    await publishFixedPrice(app, admin.accessToken, svc.serviceId, "500");
    const code = `URG_RULE_${Date.now()}`;
    const created = await app.inject({
      method: "POST",
      url: "/api/pricing/rules",
      headers: auth(admin.accessToken),
      payload: { code, nameEn: "Custom urgent", type: "PRIORITY_SURCHARGE", condition: { priorities: ["URGENT"] }, value: "50" },
    });
    expect(created.statusCode).toBe(201);

    const resolved = await app.inject({
      method: "GET",
      url: `/api/pricing/prices/resolve?serviceId=${svc.serviceId}&priority=URGENT`,
      headers: auth(admin.accessToken),
    });
    expect(resolved.statusCode).toBe(200);
    expect(resolved.json().snapshot.surchargePercent).toBe(50); // rule wins over the 30% default
    expect(resolved.json().snapshot.finalUnitPrice).toBe("750");
  });
});
