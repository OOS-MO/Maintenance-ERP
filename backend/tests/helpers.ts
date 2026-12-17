// Shared test helpers.
import type { FastifyInstance } from "fastify";
import bcrypt from "bcryptjs";

export async function makeApp(): Promise<FastifyInstance> {
  const { buildApp } = await import("../src/app.js");
  return buildApp();
}

export interface LoginResult {
  accessToken: string;
  refreshCookie: string | undefined;
  user: { id: string; email: string; fullName: string; mustChangePassword: boolean; roles: { code: string; name: string }[] };
}

export async function login(app: FastifyInstance, email: string, password: string, tenantSlug?: string): Promise<LoginResult> {
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: tenantSlug ? { email, password, tenantSlug } : { email, password },
  });
  const body = res.json();
  if (res.statusCode !== 200) {
    throw new Error(`Login failed (${res.statusCode}): ${JSON.stringify(body)}`);
  }
  const raw = res.headers["set-cookie"] as string | string[] | undefined;
  const cookies = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const refreshCookie = cookies.find((c) => c.trim().startsWith("oos_refresh="))?.split(";")[0];
  return { accessToken: body.accessToken, refreshCookie, user: body.user };
}

export function auth(token: string) {
  return { authorization: `Bearer ${token}` };
}

export async function loginAdmin(app: FastifyInstance): Promise<LoginResult> {
  return login(app, "admin@test.local", "TestAdmin@123!");
}

export async function createUserWithRoles(app: FastifyInstance, adminToken: string, user: { fullName: string; email: string; roleCodes: string[] }) {
  const res = await app.inject({
    method: "POST",
    url: "/api/users",
    headers: auth(adminToken),
    payload: user,
  });
  const body = res.json();
  if (res.statusCode !== 201) throw new Error(`createUser failed: ${JSON.stringify(body)}`);
  return body as { id: string; email: string; tempPassword?: string };
}

/**
 * PART 02 tenant isolation: create a SECOND tenant with its own
 * SUPER_ADMIN-like user (all customers.read/create permissions) directly
 * through Prisma, and return a login for it. Never touches the default
 * tenant seeded by db-manager.
 */
export async function createSecondTenant(
  app: FastifyInstance,
  label: string,
  password = "SecondTenant@123!"
) {
  const tenant = await app.prisma.tenant.create({
    data: { name: `Tenant ${label}`, slug: `tenant-${label}-${Date.now()}` },
  });
  const role = await app.prisma.role.create({
    data: { tenantId: tenant.id, code: "ISOLATION_ADMIN", name: "Isolation Admin", description: "Test role" },
  });
  const perms = await app.prisma.permission.findMany({
    where: { code: { in: ["customers.read", "customers.create", "properties.read", "technicians.read", "files.read", "files.upload"] } },
  });
  await app.prisma.rolePermission.createMany({
    data: perms.map((p) => ({ roleId: role.id, permissionId: p.id })),
  });
  // minimal tenant settings so auth (lockout policy) works
  await app.prisma.setting.createMany({
    data: [
      { tenantId: tenant.id, module: "auth", key: "accessTokenTtlMinutes", value: 15 },
      { tenantId: tenant.id, module: "auth", key: "refreshTokenTtlDays", value: 7 },
      { tenantId: tenant.id, module: "auth", key: "passwordMinLength", value: 8 },
      { tenantId: tenant.id, module: "auth", key: "passwordRequireUpperLowerDigit", value: true },
      { tenantId: tenant.id, module: "auth", key: "maxFailedLogins", value: 5 },
      { tenantId: tenant.id, module: "auth", key: "lockoutMinutes", value: 15 },
      { tenantId: tenant.id, module: "currency", key: "baseCurrency", value: "EGP" },
      { tenantId: tenant.id, module: "currency", key: "enabledCurrencies", value: ["EGP"] },
      // T7/PART 04: timezone-aware numbering needs localization
      { tenantId: tenant.id, module: "localization", key: "timezone", value: "Africa/Cairo" },
    ],
  });
  // document sequence so auto-numbering works in the isolated tenant
  await app.prisma.documentSequence.create({
    data: { tenantId: tenant.id, docType: "CUSTOMER", prefix: "CUS", padding: 5, resetPolicy: "NEVER" },
  });
  const email = `iso-${label}-${Date.now()}@test.local`;
  const user = await app.prisma.user.create({
    data: {
      tenantId: tenant.id,
      email,
      passwordHash: await bcrypt.hash(password, 10),
      fullName: `Isolation ${label}`,
      roles: { create: [{ roleId: role.id }] },
    },
  });
  return { tenantId: tenant.id, tenantSlug: tenant.slug, userId: user.id, email, password };
}
