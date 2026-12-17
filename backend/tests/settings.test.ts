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

describe("settings module", () => {
  it("returns all settings grouped by module", async () => {
    const res = await app.inject({ method: "GET", url: "/api/settings", headers: auth(admin.accessToken) });
    expect(res.statusCode).toBe(200);
    const all = res.json();
    for (const m of ["company", "branding", "currency", "tax", "payments", "auth"]) {
      expect(all[m]).toBeTruthy();
    }
  });

  it("updates company settings and persists", async () => {
    const res = await app.inject({
      method: "PUT",
      url: "/api/settings/company",
      headers: auth(admin.accessToken),
      payload: {
        companyName: "OOS Maintenance",
        companyNameAr: "أو أو إس للصيانة",
        legalName: "OOS Co.",
        taxNumber: "EG-123456",
        phone: "+20 100 000 0000",
        email: "info@example.com",
        address: "El Gouna, Red Sea, Egypt",
      },
    });
    expect(res.statusCode).toBe(200);
    const get = await app.inject({ method: "GET", url: "/api/settings/company", headers: auth(admin.accessToken) });
    expect(get.json().companyName).toBe("OOS Maintenance");
    expect(get.json().companyNameAr).toBe("أو أو إس للصيانة");
  });

  it("rejects invalid values (bad hex color)", async () => {
    const res = await app.inject({
      method: "PUT",
      url: "/api/settings/branding",
      headers: auth(admin.accessToken),
      payload: { primaryColor: "not-a-color" },
    });
    expect(res.statusCode).toBe(400);
  });

  it("rejects unknown module", async () => {
    const res = await app.inject({
      method: "PUT",
      url: "/api/settings/nope",
      headers: auth(admin.accessToken),
      payload: { x: 1 },
    });
    expect(res.statusCode).toBe(404);
  });

  it("currency settings expose EGP base and enabled list", async () => {
    const get = await app.inject({ method: "GET", url: "/api/settings/currency", headers: auth(admin.accessToken) });
    expect(get.json().baseCurrency).toBe("EGP");
    expect(get.json().enabledCurrencies).toContain("USD");
  });

  it("changed auth settings take effect on password policy", async () => {
    const set = await app.inject({
      method: "PUT",
      url: "/api/settings/auth",
      headers: auth(admin.accessToken),
      payload: {
        accessTokenTtlMinutes: 15,
        refreshTokenTtlDays: 7,
        passwordMinLength: 12,
        passwordRequireUpperLowerDigit: true,
        maxFailedLogins: 5,
        lockoutMinutes: 15,
      },
    });
    expect(set.statusCode).toBe(200);

    const create = await app.inject({
      method: "POST",
      url: "/api/users",
      headers: auth(admin.accessToken),
      payload: { fullName: "Policy Test", email: `policy-${Date.now()}@test.local`, roleCodes: ["ADMIN"], password: "Short1A" },
    });
    expect(create.statusCode).toBe(400);

    // restore
    await app.inject({
      method: "PUT",
      url: "/api/settings/auth",
      headers: auth(admin.accessToken),
      payload: {
        accessTokenTtlMinutes: 15,
        refreshTokenTtlDays: 7,
        passwordMinLength: 8,
        passwordRequireUpperLowerDigit: true,
        maxFailedLogins: 5,
        lockoutMinutes: 15,
      },
    });
  });

  it("public branding endpoint is readable without auth and leaks nothing", async () => {
    const res = await app.inject({ method: "GET", url: "/api/public/branding" });
    expect(res.statusCode).toBe(200);
    const branding = res.json();
    expect(branding.companyName).toBe("OOS Maintenance");
    expect(branding.primaryColor).toMatch(/^#[0-9a-f]{6}$/i);
    const keys = Object.keys(branding);
    for (const forbidden of ["password", "secret", "taxNumber", "email"]) {
      expect(keys.some((k) => k.toLowerCase().includes(forbidden))).toBe(false);
    }
  });
});
