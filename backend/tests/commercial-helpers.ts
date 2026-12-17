// Shared helpers for the PART 04 (commercial) test suites. Every helper
// performs real HTTP calls - no database shortcuts.
import type { FastifyInstance } from "fastify";
import { expect } from "vitest";
import { auth } from "./helpers.js";
import { createOpsBase, type OpsBase } from "./ops-helpers.js";

export interface CommercialBase extends OpsBase {
  serviceId: string;
  serviceCode: string;
}

/** Customer + property + a freshly created service (no price yet). */
export async function createCommercialBase(app: FastifyInstance, token: string, tag: string): Promise<CommercialBase> {
  const base = await createOpsBase(app, token, tag);
  const code = `SVC_${tag}_${Date.now()}`.replace(/[^A-Z0-9_]/g, "_").slice(0, 40);
  const created = await app.inject({
    method: "POST",
    url: "/api/services",
    headers: auth(token),
    payload: { code, categoryId: base.categoryId, nameEn: `Service ${tag}`, nameAr: `خدمة ${tag}`, estimatedDurationMinutes: 60 },
  });
  expect(created.statusCode).toBe(201);
  return { ...base, serviceId: created.json().id as string, serviceCode: code };
}

/** Publish a FIXED price (pricing.manage required - admin token works
 * only when it holds pricing.manage: the default test admin is
 * SUPER_ADMIN and holds everything). */
export async function publishFixedPrice(
  app: FastifyInstance,
  token: string,
  serviceId: string,
  basePrice: string,
  overrides: Record<string, unknown> = {}
) {
  const res = await app.inject({
    method: "POST",
    url: "/api/pricing/prices",
    headers: auth(token),
    payload: { serviceId, priceType: "FIXED", basePrice, currency: "EGP", warrantyDays: 14, ...overrides },
  });
  return res;
}

export async function publishRangePrice(
  app: FastifyInstance,
  token: string,
  serviceId: string,
  minPrice: string,
  maxPrice: string,
  overrides: Record<string, unknown> = {}
) {
  const res = await app.inject({
    method: "POST",
    url: "/api/pricing/prices",
    headers: auth(token),
    payload: { serviceId, priceType: "RANGE", minPrice, maxPrice, currency: "EGP", ...overrides },
  });
  return res;
}

/** Create a quotation payload line for the given service. */
export function serviceLine(serviceId: string, overrides: Record<string, unknown> = {}) {
  return {
    lineType: "SERVICE",
    serviceId,
    description: "AC service",
    quantity: "1",
    ...overrides,
  };
}

/** Create a DRAFT quotation with one SERVICE line through the API. */
export async function createDraftQuotation(
  app: FastifyInstance,
  token: string,
  base: CommercialBase,
  overrides: Record<string, unknown> = {},
  lines: Record<string, unknown>[] = [serviceLine("PLACEHOLDER")]
) {
  const payload = {
    customerId: base.customerId,
    propertyId: base.propertyId,
    categoryId: base.categoryId,
    serviceId: base.serviceId,
    priority: "NORMAL",
    currency: "EGP",
    notesCustomer: "Quotation for the AC repair",
    lines: lines.map((l) => (l.serviceId === "PLACEHOLDER" ? { ...l, serviceId: base.serviceId } : l)),
    ...overrides,
  };
  const res = await app.inject({
    method: "POST",
    url: "/api/quotations",
    headers: auth(token),
    payload,
  });
  return res;
}
