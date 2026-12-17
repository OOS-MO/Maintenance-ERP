// ============================================================
// OOS MAINTENANCE ERP - Database Seed
// Idempotent: safe to run multiple times (all writes are upserts).
// Creates: default tenant, permission catalog, system roles,
// initial administrator, default settings, document sequences,
// PART 02 master-data catalogs (service categories, units of
// measurement, starter skills, main warehouse).
// ============================================================
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

// Load the repo-root .env following standard precedence:
// an explicit valid DATABASE_URL from the environment wins (tests/CI/
// production); the .env file is the fallback; sandbox-injected
// non-postgres defaults are discarded (this project requires PostgreSQL).
const seedDir = path.dirname(fileURLToPath(import.meta.url));
const parsed = dotenv.config({ path: path.resolve(seedDir, "../../.env") });
if (!(process.env.DATABASE_URL ?? "").startsWith("postgres") && parsed.parsed?.DATABASE_URL) {
  process.env.DATABASE_URL = parsed.parsed.DATABASE_URL;
}

const prisma = new PrismaClient();

// --- Permission catalog (PART 01 + PART 02) -----------------
const PERMISSIONS = [
  { code: "dashboard.view", module: "dashboard", description: "View the main dashboard" },
  { code: "users.read", module: "users", description: "List and view users" },
  { code: "users.create", module: "users", description: "Create users" },
  { code: "users.update", module: "users", description: "Update users, reset passwords" },
  { code: "users.delete", module: "users", description: "Deactivate/delete users" },
  { code: "roles.read", module: "roles", description: "List and view roles" },
  { code: "roles.create", module: "roles", description: "Create roles" },
  { code: "roles.update", module: "roles", description: "Update roles and permissions" },
  { code: "roles.delete", module: "roles", description: "Delete roles" },
  { code: "settings.read", module: "settings", description: "View settings" },
  { code: "settings.manage", module: "settings", description: "Modify settings, numbering, taxes, branding" },
  { code: "audit.read", module: "audit", description: "View audit logs" },
  { code: "files.upload", module: "files", description: "Upload files (logos, documents)" },
  // PART 02 - Master data
  { code: "customers.read", module: "customers", description: "List and view customers" },
  { code: "customers.create", module: "customers", description: "Create customers" },
  { code: "customers.update", module: "customers", description: "Update customers" },
  { code: "customers.archive", module: "customers", description: "Archive/unarchive customers" },
  { code: "properties.read", module: "properties", description: "List and view properties" },
  { code: "properties.create", module: "properties", description: "Create properties" },
  { code: "properties.update", module: "properties", description: "Update properties" },
  { code: "properties.archive", module: "properties", description: "Archive/unarchive properties" },
  { code: "technicians.read", module: "technicians", description: "List and view technicians" },
  { code: "technicians.create", module: "technicians", description: "Create technicians" },
  { code: "technicians.update", module: "technicians", description: "Update technicians, skills, service areas, agreements" },
  { code: "technicians.archive", module: "technicians", description: "Archive (deactivate/suspend) technicians" },
  { code: "technicians.availability.manage", module: "technicians", description: "Manage weekly schedules and availability" },
  { code: "technicians.leave.manage", module: "technicians", description: "Create, approve and reject leave records" },
  { code: "technicians.rewards.read", module: "technicians", description: "View incentives and deductions" },
  { code: "technicians.rewards.create", module: "technicians", description: "Create incentive/deduction records" },
  { code: "technicians.rewards.approve", module: "technicians", description: "Approve/reject incentives and deductions" },
  { code: "suppliers.read", module: "suppliers", description: "List and view suppliers" },
  { code: "suppliers.create", module: "suppliers", description: "Create suppliers" },
  { code: "suppliers.update", module: "suppliers", description: "Update suppliers and contacts" },
  { code: "suppliers.archive", module: "suppliers", description: "Archive/unarchive suppliers" },
  { code: "services.read", module: "services", description: "View service catalog and categories" },
  { code: "services.manage", module: "services", description: "Manage service catalog, categories and required skills" },
  { code: "inventory.master.read", module: "inventory", description: "View inventory master data" },
  { code: "inventory.master.manage", module: "inventory", description: "Manage items, categories, UOMs and warehouses" },
  // PART 03 - Operations management (PART 03 §14)
  { code: "service_requests.view", module: "service_requests", description: "List and view service requests" },
  { code: "service_requests.create", module: "service_requests", description: "Create service requests" },
  { code: "service_requests.update", module: "service_requests", description: "Update service requests" },
  { code: "service_requests.assign", module: "service_requests", description: "Assign an operations coordinator to a request" },
  { code: "service_requests.review", module: "service_requests", description: "Review requests and perform review-workflow status transitions" },
  { code: "service_requests.reject", module: "service_requests", description: "Reject service requests" },
  { code: "service_requests.convert", module: "service_requests", description: "Convert approved requests into work orders" },
  { code: "inspections.view", module: "inspections", description: "View inspections" },
  { code: "inspections.create", module: "inspections", description: "Create inspection records" },
  { code: "inspections.update", module: "inspections", description: "Update inspection records" },
  { code: "inspections.approve", module: "inspections", description: "Approve inspection results" },
  { code: "work_orders.view", module: "work_orders", description: "List and view work orders" },
  { code: "work_orders.create", module: "work_orders", description: "Create work orders (converted or standalone)" },
  { code: "work_orders.update", module: "work_orders", description: "Update work orders and perform coordinator transitions" },
  { code: "work_orders.approve", module: "work_orders", description: "Approve work orders" },
  { code: "work_orders.cancel", module: "work_orders", description: "Cancel work orders (reason required)" },
  { code: "work_orders.close", module: "work_orders", description: "Close verified work orders" },
  { code: "work_orders.checklist.manage", module: "work_orders", description: "Manage completion checklist templates per service category" },
  { code: "assignments.view", module: "assignments", description: "View technician assignments and history" },
  { code: "assignments.create", module: "assignments", description: "Assign technicians to work orders" },
  { code: "assignments.update", module: "assignments", description: "Reassign technicians and record acceptance" },
  { code: "assignments.override", module: "assignments", description: "Override assignment validation conflicts (reason required)" },
  { code: "scheduling.view", module: "scheduling", description: "View schedules and calendars" },
  { code: "scheduling.create", module: "scheduling", description: "Schedule work-order slots" },
  { code: "scheduling.update", module: "scheduling", description: "Reschedule slots" },
  { code: "scheduling.override", module: "scheduling", description: "Override scheduling conflicts (reason required)" },
  { code: "execution.view", module: "execution", description: "View execution records and events" },
  { code: "execution.update", module: "execution", description: "Update execution records and record execution events" },
  { code: "execution.complete", module: "execution", description: "Submit completion reports" },
  { code: "verification.view", module: "verification", description: "View verification records" },
  { code: "verification.approve", module: "verification", description: "Verify completed work" },
  { code: "verification.reject", module: "verification", description: "Reject completions (reason required)" },
  { code: "operations_dashboard.view", module: "operations_dashboard", description: "View the operations dashboard" },
];

const ALL_PERMISSION_CODES = PERMISSIONS.map((p) => p.code);
const ADMIN_PERMISSION_CODES = [
  "dashboard.view",
  "users.read",
  "users.create",
  "users.update",
  "users.delete",
  "roles.read",
  "roles.update",
  "settings.read",
  "audit.read",
  "files.upload",
  // PART 02 - operational subset (no rewards.approve: that stays
  // with SUPER_ADMIN as a financial control)
  "customers.read",
  "customers.create",
  "customers.update",
  "properties.read",
  "properties.create",
  "properties.update",
  "technicians.read",
  "technicians.create",
  "technicians.update",
  "technicians.availability.manage",
  "technicians.leave.manage",
  "technicians.rewards.read",
  "technicians.rewards.create",
  "suppliers.read",
  "suppliers.create",
  "suppliers.update",
  "services.read",
  "inventory.master.read",
  // PART 03 - operational subset (overrides and checklist-template
  // management stay with SUPER_ADMIN: they bypass operational
  // safeguards / shape the completion contract)
  "service_requests.view",
  "service_requests.create",
  "service_requests.update",
  "service_requests.assign",
  "service_requests.review",
  "service_requests.reject",
  "service_requests.convert",
  "inspections.view",
  "inspections.create",
  "inspections.update",
  "inspections.approve",
  "work_orders.view",
  "work_orders.create",
  "work_orders.update",
  "work_orders.approve",
  "work_orders.cancel",
  "work_orders.close",
  "assignments.view",
  "assignments.create",
  "assignments.update",
  "scheduling.view",
  "scheduling.create",
  "scheduling.update",
  "execution.view",
  "execution.update",
  "execution.complete",
  "verification.view",
  "verification.approve",
  "verification.reject",
  "operations_dashboard.view",
];

// --- Default settings (Master Instructions §7, §14) ------------
const DEFAULT_SETTINGS: Record<string, Record<string, unknown>> = {
  company: {
    companyName: "OOS",
    companyNameAr: "OOS",
    legalName: "",
    legalNameAr: "",
    taxNumber: "",
    phone: "",
    email: "",
    address: "",
    addressAr: "",
    logoUrl: "",
  },
  branding: {
    primaryColor: "#1d4ed8",
  },
  // Base currency fixed to EGP by Master Instructions §5; the list of
  // enabled currencies is configurable.
  currency: {
    baseCurrency: "EGP",
    enabledCurrencies: ["EGP", "USD", "EUR", "SAR", "AED"],
  },
  // Default VAT rate = Egypt standard rate at time of writing; it is a
  // configurable setting, NOT a hardcoded business rule. To be confirmed
  // with the product owner in the Accounting PART.
  tax: {
    defaultVatRate: 14,
  },
  payments: {
    methods: [
      { id: "cash", name: "Cash", accountInfo: "", instructions: "" },
      { id: "bank", name: "Bank transfer", accountInfo: "", instructions: "" },
    ],
  },
  auth: {
    accessTokenTtlMinutes: 15,
    refreshTokenTtlDays: 7,
    passwordMinLength: 8,
    passwordRequireUpperLowerDigit: true,
    maxFailedLogins: 5,
    lockoutMinutes: 15,
  },
  // PART 03 §8: scheduling must use the company's configured
  // timezone. IANA name, configurable - no location is hardcoded into
  // business logic.
  localization: {
    timezone: "Africa/Cairo",
  },
};

// --- Document sequences (operational + financial documents) ----
const DOC_SEQUENCES = [
  { docType: "SERVICE_REQUEST", prefix: "SR", padding: 5, resetPolicy: "NEVER" as const },
  { docType: "QUOTATION", prefix: "QUO", padding: 5, resetPolicy: "NEVER" as const },
  { docType: "WORK_ORDER", prefix: "WO", padding: 5, resetPolicy: "NEVER" as const },
  { docType: "INVOICE", prefix: "INV", padding: 5, resetPolicy: "YEARLY" as const },
  { docType: "RECEIPT", prefix: "RCP", padding: 5, resetPolicy: "YEARLY" as const },
  { docType: "PAYMENT", prefix: "PAY", padding: 5, resetPolicy: "YEARLY" as const },
  { docType: "CREDIT_NOTE", prefix: "CRN", padding: 5, resetPolicy: "YEARLY" as const },
  // PART 02 master-data sequences
  { docType: "CUSTOMER", prefix: "CUS", padding: 5, resetPolicy: "NEVER" as const },
  { docType: "PROPERTY", prefix: "PRP", padding: 5, resetPolicy: "NEVER" as const },
  { docType: "TECHNICIAN", prefix: "TEC", padding: 5, resetPolicy: "NEVER" as const },
  { docType: "SUPPLIER", prefix: "SUP", padding: 5, resetPolicy: "NEVER" as const },
  // PART 03 - operations sequences
  { docType: "INSPECTION", prefix: "INSP", padding: 5, resetPolicy: "NEVER" as const },
];

// --- PART 02 master-data catalogs ------------------------------
const SERVICE_CATEGORIES = [
  { code: "AIR_CONDITIONING", nameEn: "Air Conditioning", nameAr: "تكييف", sortOrder: 1 },
  { code: "PLUMBING", nameEn: "Plumbing", nameAr: "أعمال السباكة", sortOrder: 2 },
  { code: "ELECTRICAL", nameEn: "Electrical", nameAr: "أعمال كهربائية", sortOrder: 3 },
  { code: "APPLIANCES", nameEn: "Appliances", nameAr: "أجهزة منزلية", sortOrder: 4 },
  { code: "GENERAL_MAINTENANCE", nameEn: "General Maintenance", nameAr: "صيانة عامة", sortOrder: 5 },
];

const UNITS_OF_MEASUREMENT = [
  { code: "PCS", nameEn: "Pieces", nameAr: "قطعة" },
  { code: "BOX", nameEn: "Box", nameAr: "صندوق" },
  { code: "METER", nameEn: "Meter", nameAr: "متر" },
  { code: "LITER", nameEn: "Liter", nameAr: "لتر" },
  { code: "KG", nameEn: "Kilogram", nameAr: "كيلوجرام" },
  { code: "ROLL", nameEn: "Roll", nameAr: "لفة" },
  { code: "SET", nameEn: "Set", nameAr: "طقم" },
];

// Starter skill catalog (standard trade skills; administrators can
// add more). Shared by technicians and the service catalog.
const SKILLS = [
  { code: "AC_REPAIR", nameEn: "AC Repair & Refrigeration", nameAr: "صيانة تكييف وتبريد" },
  { code: "PLUMBING", nameEn: "Plumbing", nameAr: "سباكة" },
  { code: "ELECTRICAL", nameEn: "Electrical", nameAr: "كهرباء" },
  { code: "APPLIANCE_REPAIR", nameEn: "Appliance Repair", nameAr: "صيانة أجهزة" },
  { code: "PAINTING", nameEn: "Painting", nameAr: "دهانات" },
  { code: "CARPENTRY", nameEn: "Carpentry", nameAr: "نجارة" },
];

// Default completion checklist template per service category
// (PART 03 §10 - configurable; admins can add/remove items).
const COMPLETION_CHECKLIST_ITEMS = [
  "Work scope completed",
  "Equipment inspected",
  "Equipment tested",
  "Cleaning completed",
  "Reassembly completed",
  "Replaced parts documented",
  "Work area cleaned",
  "Before/after photos attached",
  "Customer informed",
  "Outstanding issues documented",
];

async function main() {
  // 1. Default tenant (tenant-ready design, single tenant for now)
  const tenant = await prisma.tenant.upsert({
    where: { slug: "gouna" },
    update: {},
    create: { name: "Gouna Maintenance Project", slug: "gouna", isDefault: true },
  });

  // 2. Permission catalog
  for (const p of PERMISSIONS) {
    await prisma.permission.upsert({
      where: { code: p.code },
      update: { module: p.module, description: p.description },
      create: p,
    });
  }

  // 3. System roles
  const superAdmin = await prisma.role.upsert({
    where: { tenantId_code: { tenantId: tenant.id, code: "SUPER_ADMIN" } },
    update: { name: "Super Administrator" },
    create: {
      tenantId: tenant.id,
      code: "SUPER_ADMIN",
      name: "Super Administrator",
      description: "Full unrestricted access (system role)",
      isSystem: true,
    },
  });
  const admin = await prisma.role.upsert({
    where: { tenantId_code: { tenantId: tenant.id, code: "ADMIN" } },
    update: { name: "Administrator" },
    create: {
      tenantId: tenant.id,
      code: "ADMIN",
      name: "Administrator",
      description: "Daily administration (system role)",
      isSystem: true,
    },
  });

  // 3a. Role permissions (replace the set every run)
  const allPerms = await prisma.permission.findMany({ where: { code: { in: ALL_PERMISSION_CODES } } });
  const adminPerms = await prisma.permission.findMany({ where: { code: { in: ADMIN_PERMISSION_CODES } } });
  await prisma.rolePermission.deleteMany({ where: { roleId: superAdmin.id } });
  await prisma.rolePermission.createMany({
    data: allPerms.map((p) => ({ roleId: superAdmin.id, permissionId: p.id })),
  });
  await prisma.rolePermission.deleteMany({ where: { roleId: admin.id } });
  await prisma.rolePermission.createMany({
    data: adminPerms.map((p) => ({ roleId: admin.id, permissionId: p.id })),
  });

  // 4. Initial administrator
  // Security correction (PART 02 review, issue C): the initial
  // administrator credential MUST be provided by the environment.
  // A hardcoded fallback is only permitted inside the explicitly
  // isolated test environment (NODE_ENV=test, database managed by
  // backend/tests/db-manager.mjs which injects its own credential).
  // The existing administrator account and sessions are never touched
  // (issue D): this block only runs when no administrator exists.
  const adminEmail = process.env.SEED_ADMIN_EMAIL || "admin@oos.local";
  let adminPassword = process.env.SEED_ADMIN_PASSWORD;
  if (!adminPassword) {
    if (process.env.NODE_ENV === "test") {
      adminPassword = "TestAdmin@123!"; // isolated test DB only
    } else {
      throw new Error(
        "SEED_ADMIN_PASSWORD is required to seed the initial administrator. " +
          "Generate a strong credential (e.g. `openssl rand -base64 24`), pass it via the " +
          "environment, and change it after first login. Seeding is aborted without touching any data."
      );
    }
  }
  const existingAdmin = await prisma.user.findFirst({
    where: { tenantId: tenant.id, email: adminEmail, deletedAt: null },
  });
  if (!existingAdmin) {
    await prisma.user.create({
      data: {
        tenantId: tenant.id,
        email: adminEmail,
        passwordHash: await bcrypt.hash(adminPassword, 10),
        fullName: "System Administrator",
        mustChangePassword: true,
        roles: { create: [{ roleId: superAdmin.id }] },
      },
    });
    console.log(`Seeded administrator: ${adminEmail}`);
  }

  // 5. Default settings
  for (const [module, entries] of Object.entries(DEFAULT_SETTINGS)) {
    for (const [key, value] of Object.entries(entries)) {
      await prisma.setting.upsert({
        where: { tenantId_module_key: { tenantId: tenant.id, module, key } },
        update: {},
        create: { tenantId: tenant.id, module, key, value: value as object },
      });
    }
  }

  // 6. Document sequences
  for (const s of DOC_SEQUENCES) {
    await prisma.documentSequence.upsert({
      where: { tenantId_docType: { tenantId: tenant.id, docType: s.docType } },
      update: {},
      create: { tenantId: tenant.id, ...s },
    });
  }

  // 7. PART 02 master-data catalogs (config/catalog data, not business data)
  for (const c of SERVICE_CATEGORIES) {
    await prisma.serviceCategory.upsert({
      where: { tenantId_code: { tenantId: tenant.id, code: c.code } },
      update: {},
      create: { tenantId: tenant.id, ...c },
    });
  }
  for (const u of UNITS_OF_MEASUREMENT) {
    await prisma.unitOfMeasure.upsert({
      where: { tenantId_code: { tenantId: tenant.id, code: u.code } },
      update: {},
      create: { tenantId: tenant.id, ...u },
    });
  }
  for (const s of SKILLS) {
    await prisma.skill.upsert({
      where: { tenantId_code: { tenantId: tenant.id, code: s.code } },
      update: {},
      create: { tenantId: tenant.id, ...s },
    });
  }

  // 8. Initial MAIN warehouse (Master Instructions §4: one warehouse
  // initially; the schema supports any number later).
  await prisma.warehouse.upsert({
    where: { tenantId_code: { tenantId: tenant.id, code: "MAIN" } },
    update: {},
    create: {
      tenantId: tenant.id,
      code: "MAIN",
      nameEn: "Main Warehouse",
      nameAr: "المخزن الرئيسي",
      isMain: true,
      isActive: true,
    },
  });

  // 9. PART 03 - default completion checklist templates for each
  // seeded service category (configurable via API afterwards).
  const categories = await prisma.serviceCategory.findMany({ where: { tenantId: tenant.id } });
  for (const category of categories) {
    let sortOrder = 1;
    for (const label of COMPLETION_CHECKLIST_ITEMS) {
      await prisma.completionChecklistItem.upsert({
        where: { tenantId_categoryId_label: { tenantId: tenant.id, categoryId: category.id, label } },
        update: {},
        create: { tenantId: tenant.id, categoryId: category.id, label, sortOrder: sortOrder++ },
      });
    }
  }

  console.log(`Seed complete. Tenant: ${tenant.name} (${tenant.slug})`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
