// ============================================================
// PART 05 - isolated accounting test worlds.
//
// vitest runs test FILES concurrently against ONE database, so each
// accounting test file gets its OWN tenant (own CoA, posting rules,
// settings, sequences, fiscal years). This mirrors the repo's
// createSecondTenant isolation pattern and removes cross-file
// interference (locked periods of one file breaking another's postings).
// ============================================================
import type { FastifyInstance } from "fastify";
import bcrypt from "bcryptjs";
import { seedAccounting } from "../src/accounting-seed.js";

export interface AccountingWorld {
  tenantId: string;
  tenantSlug: string;
  userId: string;
  email: string;
  password: string;
}

const ALL_ACCOUNTING_PERMISSIONS = [
  "dashboard.view",
  "settings.read",
  "settings.manage",
  "customers.read",
  "customers.create",
  "properties.read",
  "properties.create",
  "technicians.read",
  "technicians.create",
  "technicians.rewards.read",
  "technicians.rewards.create",
  "technicians.rewards.approve",
  "services.read",
  "inspection_fees.view",
  "inspection_fees.record_collection",
  "inspection_fees.waive",
  "quotations.view",
  "accounting.coa.view",
  "accounting.coa.manage",
  "accounting.journal.view",
  "accounting.journal.create",
  "accounting.journal.post",
  "accounting.journal.reverse",
  "accounting.period.view",
  "accounting.period.manage",
  "accounting.period.lock",
  "accounting.period.override",
  "accounting.reports.view",
  "accounting.ledger.view",
  "accounting.cash.view",
  "accounting.cash.manage",
  "accounting.cash.remittance.record",
  "accounting.settings.manage",
  "accounting.dashboard.view",
  "accounting.opening_balance.post",
];

let counter = 0;

export async function createAccountingWorld(app: FastifyInstance): Promise<AccountingWorld> {
  const tag = `acc-${Date.now()}-${counter++}`;
  const tenant = await app.prisma.tenant.create({
    data: { name: `Accounting Test ${tag}`, slug: tag },
  });

  // minimal settings so auth + pricing + accounting work
  await app.prisma.setting.createMany({
    data: [
      { tenantId: tenant.id, module: "auth", key: "accessTokenTtlMinutes", value: 15 },
      { tenantId: tenant.id, module: "auth", key: "refreshTokenTtlDays", value: 7 },
      { tenantId: tenant.id, module: "auth", key: "passwordMinLength", value: 8 },
      { tenantId: tenant.id, module: "auth", key: "passwordRequireUpperLowerDigit", value: true },
      { tenantId: tenant.id, module: "auth", key: "maxFailedLogins", value: 5 },
      { tenantId: tenant.id, module: "auth", key: "lockoutMinutes", value: 15 },
      { tenantId: tenant.id, module: "currency", key: "baseCurrency", value: "EGP" },
      { tenantId: tenant.id, module: "currency", key: "enabledCurrencies", value: ["EGP", "USD", "EUR"] },
      { tenantId: tenant.id, module: "localization", key: "timezone", value: "Africa/Cairo" },
      { tenantId: tenant.id, module: "tax", key: "defaultVatRate", value: 14 },
      { tenantId: tenant.id, module: "pricing", key: "inspectionFees", value: { defaultAmount: 250, byCategory: {}, byService: {}, deductible: true, refundable: false, currency: "EGP" } },
      { tenantId: tenant.id, module: "pricing", key: "surcharges", value: { urgentPercent: 30, urgentPriorities: ["URGENT"], sameDayOnly: true, eveningPercent: 0, eveningFrom: "18:00", eveningTo: "23:59", fridayPercent: 0, holidayPercent: 0, holidays: [], capPercent: null } },
      { tenantId: tenant.id, module: "pricing", key: "quotations", value: { validityDays: 14, autoSendMaxAmount: 0, segregationOfDuties: true, maxDiscountPercent: 0, autoSendDiscountLimit: 0, rounding: "HALF_UP", showTaxOnQuotation: true } },
      { tenantId: tenant.id, module: "pricing", key: "billing", value: { requireApprovalBeforeExecution: true, enforceUrgentSameDay: false, unapprovedExecutionWarningDays: 3, blockCompletionOnAdditionalWork: true } },
    ],
  });

  // accounting world: CoA, posting rules, accounting settings, sequences,
  // cash/bank accounts, cost centers (no service categories yet)
  await seedAccounting(app.prisma, tenant.id, []);

  // extra sequences the business endpoints need
  for (const s of [
    { docType: "CUSTOMER", prefix: "CUS", padding: 5, resetPolicy: "NEVER" as const },
    { docType: "PROPERTY", prefix: "PRP", padding: 5, resetPolicy: "NEVER" as const },
    { docType: "TECHNICIAN", prefix: "TEC", padding: 5, resetPolicy: "NEVER" as const },
    { docType: "INSPECTION_FEE", prefix: "INF", padding: 5, resetPolicy: "NEVER" as const },
  ]) {
    await app.prisma.documentSequence.create({ data: { tenantId: tenant.id, ...s } });
  }

  // a full-access accounting role + user
  const role = await app.prisma.role.create({
    data: { tenantId: tenant.id, code: "ACC_SUPER", name: "Accounting Super" },
  });
  const perms = await app.prisma.permission.findMany({ where: { code: { in: ALL_ACCOUNTING_PERMISSIONS } } });
  await app.prisma.rolePermission.createMany({ data: perms.map((p) => ({ roleId: role.id, permissionId: p.id })) });

  const email = `${tag}@test.local`;
  const password = "AccWorld@123!";
  const user = await app.prisma.user.create({
    data: {
      tenantId: tenant.id,
      email,
      passwordHash: await bcrypt.hash(password, 10),
      fullName: "Accounting World Admin",
      roles: { create: [{ roleId: role.id }] },
    },
  });

  return { tenantId: tenant.id, tenantSlug: tenant.slug, userId: user.id, email, password };
}

/** Create the master-data context (customer/property/technician) inside a world. */
export async function worldMasterData(app: FastifyInstance, world: AccountingWorld) {
  const customer = await app.prisma.customer.create({
    data: { tenantId: world.tenantId, code: "CUS-00001", customerType: "INDIVIDUAL", firstName: "Acc", lastName: "World", primaryPhone: "01000000001" },
  });
  const property = await app.prisma.property.create({
    data: { tenantId: world.tenantId, code: "PRP-00001", customerId: customer.id, name: "Acc World Villa", propertyType: "VILLA" as never },
  });
  const category = await app.prisma.serviceCategory.create({
    data: { tenantId: world.tenantId, code: "PLUMBING", nameEn: "Plumbing", nameAr: "سباكة", sortOrder: 1 },
  });
  // link a cost center to the category (Q9) - normally done by the seed
  const cc = await app.prisma.costCenter.create({
    data: { tenantId: world.tenantId, code: "SC-PLUMBING", nameEn: "Plumbing", type: "SERVICE_CATEGORY" as never },
  });
  await app.prisma.costCenterLink.create({ data: { tenantId: world.tenantId, costCenterId: cc.id, serviceCategoryId: category.id } });
  const technician = await app.prisma.technician.create({
    data: { tenantId: world.tenantId, code: "TEC-00001", fullName: "Acc World Tech", mobile: "01000000002", technicianType: "INDEPENDENT_CONTRACTOR" as never },
  });
  return { customer, property, category, technician };
}
