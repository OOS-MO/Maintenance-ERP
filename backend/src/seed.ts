// ============================================================
// OOS MAINTENANCE ERP - Database Seed (implementation)
//
// T2 (PART 04 §3): the seed implementation now lives in backend/src
// so @prisma/client and bcryptjs resolve from backend/node_modules on
// a clean checkout. database/seeds/seed.ts is a thin re-export kept
// for the documented delivery structure (Master Instructions §13).
//
// Idempotent: safe to run multiple times (all writes are upserts).
// Creates: default tenant, permission catalog, system roles,
// initial administrator, default settings, document sequences,
// PART 02 master-data catalogs, PART 03 completion checklists,
// PART 04 pricing settings + INSPECTION_FEE sequence.
//
// PART 04 §13 - migration-safe permission seeding: role grants for
// ADMIN and COMMERCIAL_OFFICER are UPSERT-ONLY (missing baseline
// grants are added, manually customized grants are never wiped).
// Only SUPER_ADMIN is reset to "all permissions" on every run.
// ============================================================
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { seedAccounting } from "./accounting-seed.js";
import { seedFinance, FINANCE_PERMISSIONS, FINANCE_MANAGER_CODES, CASHIER_CODES } from "./finance-seed.js";
import { seedInventory, INVENTORY_PERMISSIONS, INVENTORY_MANAGER_CODES, STOREKEEPER_CODES, INVENTORY_VIEW_CODES } from "./inventory-seed.js";
import { seedBi, BI_PERMISSIONS } from "./bi-seed.js";
import { seedNotifications, NOTIFICATION_PERMISSIONS } from "./notifications-seed.js";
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

// --- Permission catalog (PART 01 + PART 02 + PART 03 + PART 04) ----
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
  // T4 (PART 04 §3): uploaded files are no longer publicly served.
  { code: "files.read", module: "files", description: "Download stored file content (authenticated endpoint)" },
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
  // PART 03 - Operations management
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
  // PART 04 - Services pricing & quotations (PART 04 §13)
  { code: "pricing.view", module: "pricing", description: "View the service price list and price history" },
  { code: "pricing.manage", module: "pricing", description: "Create, close and manage service prices" },
  { code: "pricing.rules.manage", module: "pricing", description: "Create, edit, enable and disable pricing rules" },
  { code: "inspection_fees.view", module: "inspection_fees", description: "View inspection fees" },
  { code: "inspection_fees.record_collection", module: "inspection_fees", description: "Record inspection-fee collection (company or technician)" },
  { code: "inspection_fees.waive", module: "inspection_fees", description: "Waive an inspection fee (reason required)" },
  { code: "quotations.view", module: "quotations", description: "List and view quotations" },
  { code: "quotations.create", module: "quotations", description: "Create draft quotations" },
  { code: "quotations.update", module: "quotations", description: "Edit draft quotations" },
  { code: "quotations.submit_internal", module: "quotations", description: "Submit a quotation for internal approval" },
  { code: "quotations.approve_internal", module: "quotations", description: "Approve or reject a quotation internally (four-eyes)" },
  { code: "quotations.send", module: "quotations", description: "Send a quotation to the customer" },
  { code: "quotations.customer_decision.record", module: "quotations", description: "Record the customer decision (approval/rejection with channel and evidence)" },
  { code: "quotations.revise", module: "quotations", description: "Create a new revision of a sent/approved quotation" },
  { code: "quotations.discount.apply", module: "quotations", description: "Apply discounts within the configured limit" },
  { code: "quotations.discount.override", module: "quotations", description: "Apply discounts above the configured limit (reason required)" },
  { code: "quotations.price.override", module: "quotations", description: "Record a technician price outside the published range (reason required)" },
  { code: "quotations.cancel", module: "quotations", description: "Cancel a quotation (reason required)" },
  { code: "quotations.convert", module: "quotations", description: "Convert a customer-approved quotation into a work order" },
  { code: "quotations.export", module: "quotations", description: "Print/export quotation and price-list views" },
  { code: "quotations.waive", module: "quotations", description: "Approve a zero-charge (waived) quotation path for execution" },
  { code: "work_orders.execute_without_approval", module: "work_orders", description: "Start emergency work before quotation approval (audited exception, reason required)" },
  { code: "commercial_dashboard.view", module: "commercial_dashboard", description: "View the commercial dashboard and reports" },
  // PART 05 - Accounting engine (§10)
  { code: "accounting.coa.view", module: "accounting", description: "View the chart of accounts" },
  { code: "accounting.coa.manage", module: "accounting", description: "Create leaf accounts, deactivate, edit names (code/type/parent immutable once used)" },
  { code: "accounting.journal.view", module: "accounting", description: "List and view journal entries" },
  { code: "accounting.journal.create", module: "accounting", description: "Create manual journal entries (draft)" },
  { code: "accounting.journal.post", module: "accounting", description: "Post manual journals" },
  { code: "accounting.journal.reverse", module: "accounting", description: "Reverse posted journal entries (reason required)" },
  { code: "accounting.period.view", module: "accounting", description: "View fiscal years and periods" },
  { code: "accounting.period.manage", module: "accounting", description: "Create fiscal years, soft-close periods" },
  { code: "accounting.period.lock", module: "accounting", description: "Lock periods (reason required)" },
  { code: "accounting.period.override", module: "accounting", description: "Unlock/reopen locked periods and post into soft-closed periods (reason required)" },
  { code: "accounting.reports.view", module: "accounting", description: "View trial balance, income statement, balance sheet, cash flow" },
  { code: "accounting.ledger.view", module: "accounting", description: "View general ledger, aging, control reconciliation" },
  { code: "accounting.cash.view", module: "accounting", description: "View cash/bank accounts and the technician clearing balance" },
  { code: "accounting.cash.manage", module: "accounting", description: "Manage cash/bank accounts" },
  { code: "accounting.cash.remittance.record", module: "accounting", description: "Record and receive technician cash remittances" },
  { code: "accounting.settings.manage", module: "accounting", description: "Modify accounting settings and posting-rule statuses" },
  { code: "accounting.dashboard.view", module: "accounting", description: "View the accounting dashboard" },
  { code: "accounting.opening_balance.post", module: "accounting", description: "Post the opening-balance journal (locked-period exception)" },
];

const ALL_PERMISSIONS = [...PERMISSIONS, ...FINANCE_PERMISSIONS, ...INVENTORY_PERMISSIONS, ...BI_PERMISSIONS, ...NOTIFICATION_PERMISSIONS];
const ALL_PERMISSION_CODES = ALL_PERMISSIONS.map((p) => p.code);

// ADMIN baseline (PART 04 §13): the operational commercial set, but
// WITHOUT pricing.manage, pricing.rules.manage, quotations.approve_internal,
// any .override, inspection_fees.waive, work_orders.execute_without_approval.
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
  "files.read",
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
  // PART 07 - inventory transactions (read-only view for ADMIN; posting,
  // approvals, reversals and settings stay with INVENTORY_MANAGER)
  ...INVENTORY_VIEW_CODES,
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
  // PART 04 - operational commercial subset (strict excludes kept)
  "pricing.view",
  "inspection_fees.view",
  "inspection_fees.record_collection",
  "quotations.view",
  "quotations.create",
  "quotations.update",
  "quotations.submit_internal",
  "quotations.send",
  "quotations.customer_decision.record",
  "quotations.revise",
  "quotations.discount.apply",
  "quotations.cancel",
  "quotations.convert",
  "quotations.export",
  "commercial_dashboard.view",
  // PART 05 - accounting (§10): ADMIN may view and post manual journals;
  // CoA manage, period lock/override, opening balances, accounting
  // settings and reversals stay with SUPER_ADMIN / ACCOUNTANT.
  "accounting.coa.view",
  "accounting.journal.view",
  "accounting.journal.create",
  "accounting.journal.post",
  "accounting.period.view",
  "accounting.period.manage",
  "accounting.reports.view",
  "accounting.ledger.view",
  "accounting.cash.view",
  "accounting.cash.manage",
  "accounting.cash.remittance.record",
  "accounting.dashboard.view",
];

// COMMERCIAL_OFFICER baseline (PART 04 §13, recommended system role):
// the quotation desk - view/create/update/send/record-decision only.
const COMMERCIAL_OFFICER_PERMISSION_CODES = [
  "quotations.view",
  "quotations.create",
  "quotations.update",
  "quotations.send",
  "quotations.customer_decision.record",
  "pricing.view",
  "inspection_fees.view",
];

// --- Default settings (Master Instructions §7, §14; PART 04 §4/§10) ----
// ACCOUNTANT baseline (PART 05 §10): journal create/post/reverse,
// reports, ledger, cash & remittances - NO CoA manage, NO accounting
// settings, NO period lock/override, NO opening balances.
const ACCOUNTANT_PERMISSION_CODES = [
  "dashboard.view",
  "accounting.coa.view",
  "accounting.journal.view",
  "accounting.journal.create",
  "accounting.journal.post",
  "accounting.journal.reverse",
  "accounting.period.view",
  "accounting.reports.view",
  "accounting.ledger.view",
  "accounting.cash.view",
  "accounting.cash.manage",
  "accounting.cash.remittance.record",
  "accounting.dashboard.view",
];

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
  localization: {
    timezone: "Africa/Cairo",
  },
  // ---------------- PART 04 - pricing (§4, §10) ----------------
  // All commercial policy is configuration, never code. Amounts are
  // deliberately NOT seeded ("blanks to be filled from the technicians'
  // own words"): inspectionFees.defaultAmount = null means "not
  // configured" and the fee endpoints return a clear
  // INSPECTION_FEE_NOT_CONFIGURED state until the owner fills them.
  pricing: {
    inspectionFees: {
      defaultAmount: null,
      byCategory: {},
      byService: {},
      deductible: true,
      refundable: false,
      currency: "EGP",
    },
    surcharges: {
      // Gouna plan: urgent same-day visit +30% (PART 04 §4). Stored as
      // a configurable setting, never as a code constant.
      urgentPercent: 30,
      urgentPriorities: ["URGENT"],
      sameDayOnly: true,
      eveningPercent: 0,
      eveningFrom: "18:00",
      eveningTo: "23:59",
      fridayPercent: 0,
      holidayPercent: 0,
      holidays: [],
      capPercent: null,
    },
    quotations: {
      validityDays: 14,
      // 0 = every quotation requires internal approval (strict default).
      autoSendMaxAmount: 0,
      segregationOfDuties: true,
      // 0 = any discount requires quotations.discount.override + reason.
      maxDiscountPercent: 0,
      autoSendDiscountLimit: 0,
      rounding: "HALF_UP",
      showTaxOnQuotation: true,
    },
    billing: {
      requireApprovalBeforeExecution: true,
      enforceUrgentSameDay: false,
      unapprovedExecutionWarningDays: 3,
      blockCompletionOnAdditionalWork: true,
    },
  },
  // PART 05 - accounting (confirmed policy answers, see
  // docs/ACCOUNTING_POLICY_QUESTIONS.md)
  accounting: {
    fiscalYearStart: "01-01",
    periodLength: "MONTH",
    postingDatePolicy: "SOURCE_DATE",
    rounding: "HALF_UP",
    autoPost: { inspectionFees: true, technicianRewards: true, remittances: true },
    lockPolicy: "OVERRIDE_ALLOWED",
    defaultCostCenterType: "SERVICE_CATEGORY",
  },
  // PART 08 - work-order costing: default labour rate. "0.00" = not
  // configured - labour entries must then carry an explicit hourlyRate
  // (HOURLY_RATE_REQUIRED), so hours are never costed at zero silently.
  labour: {
    defaultHourlyRate: "0.00",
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
  // PART 04 - commercial sequences (§7)
  { docType: "INSPECTION_FEE", prefix: "INF", padding: 5, resetPolicy: "NEVER" as const },
  // PART 05 - accounting sequences
  { docType: "JOURNAL", prefix: "JE", padding: 6, resetPolicy: "NEVER" as const },
  { docType: "REMITTANCE", prefix: "REM", padding: 5, resetPolicy: "NEVER" as const },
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

  // 2. Permission catalog (upsert: adds new PART 04 permissions,
  //    updates descriptions, never removes)
  for (const p of ALL_PERMISSIONS) {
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
  // PART 04 §13: seeded system role for the quotation desk.
  const commercialOfficer = await prisma.role.upsert({
    where: { tenantId_code: { tenantId: tenant.id, code: "COMMERCIAL_OFFICER" } },
    update: { name: "Commercial Officer" },
    create: {
      tenantId: tenant.id,
      code: "COMMERCIAL_OFFICER",
      name: "Commercial Officer",
      description: "Quotation desk: view/create/update/send/record-decision (system role)",
      isSystem: true,
    },
  });

  // PART 06 - finance roles (upsert-only baselines, see finance-seed.ts)
  const financeManager = await prisma.role.upsert({
    where: { tenantId_code: { tenantId: tenant.id, code: "FINANCE_MANAGER" } },
    update: { name: "Finance Manager" },
    create: { tenantId: tenant.id, code: "FINANCE_MANAGER", name: "Finance Manager", description: "Full finance authority (system role, PART 06)", isSystem: true },
  });
  const cashier = await prisma.role.upsert({
    where: { tenantId_code: { tenantId: tenant.id, code: "CASHIER" } },
    update: { name: "Cashier" },
    create: { tenantId: tenant.id, code: "CASHIER", name: "Cashier", description: "Front-desk collection (system role, PART 06)", isSystem: true },
  });
  // PART 07 - inventory transactions roles (see inventory-seed.ts)
  const inventoryManager = await prisma.role.upsert({
    where: { tenantId_code: { tenantId: tenant.id, code: "INVENTORY_MANAGER" } },
    update: { name: "Inventory Manager" },
    create: { tenantId: tenant.id, code: "INVENTORY_MANAGER", name: "Inventory Manager", description: "Full inventory transactions authority (system role, PART 07)", isSystem: true },
  });
  const storekeeper = await prisma.role.upsert({
    where: { tenantId_code: { tenantId: tenant.id, code: "STOREKEEPER" } },
    update: { name: "Storekeeper" },
    create: { tenantId: tenant.id, code: "STOREKEEPER", name: "Storekeeper", description: "Warehouse desk (system role, PART 07)", isSystem: true },
  });

  // 3a. Role permissions - migration-safe (PART 04 §13):
  //  * SUPER_ADMIN is always reset to the full catalog.
  //  * ADMIN / COMMERCIAL_OFFICER are UPSERT-ONLY: missing baseline
  //    grants are added; manually customized grants are never removed.
  const allPerms = await prisma.permission.findMany({ where: { code: { in: ALL_PERMISSION_CODES } } });
  await prisma.rolePermission.deleteMany({ where: { roleId: superAdmin.id } });
  await prisma.rolePermission.createMany({
    data: allPerms.map((p) => ({ roleId: superAdmin.id, permissionId: p.id })),
  });

  const baselines: { roleId: string; codes: string[] }[] = [
    { roleId: admin.id, codes: ADMIN_PERMISSION_CODES },
    { roleId: commercialOfficer.id, codes: COMMERCIAL_OFFICER_PERMISSION_CODES },
    { roleId: financeManager.id, codes: FINANCE_MANAGER_CODES },
    { roleId: cashier.id, codes: CASHIER_CODES },
    { roleId: inventoryManager.id, codes: INVENTORY_MANAGER_CODES },
    { roleId: storekeeper.id, codes: STOREKEEPER_CODES },
  ];
  for (const baseline of baselines) {
    const wanted = await prisma.permission.findMany({ where: { code: { in: baseline.codes } } });
    const existing = await prisma.rolePermission.findMany({
      where: { roleId: baseline.roleId },
      select: { permissionId: true },
    });
    const have = new Set(existing.map((r) => r.permissionId));
    const missing = wanted.filter((p) => !have.has(p.id));
    if (missing.length > 0) {
      await prisma.rolePermission.createMany({
        data: missing.map((p) => ({ roleId: baseline.roleId, permissionId: p.id })),
        skipDuplicates: true,
      });
    }
  }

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

  // 10. PART 05 - accounting engine seed (CoA template, posting rules,
  // settings, sequences, cash/bank accounts, cost centers, ACCOUNTANT
  // role). Idempotent upserts - see src/accounting-seed.ts.
  await seedAccounting(prisma, tenant.id, ACCOUNTANT_PERMISSION_CODES);

  // 11. PART 06 - finance seed (expense categories, finance settings,
  // sequences, posting-rule templates, FINANCE_MANAGER/CASHIER roles,
  // ACCOUNTANT finance grants). Idempotent - see src/finance-seed.ts.
  await seedFinance(prisma, tenant.id);

  // 12. PART 07 - inventory transactions seed (settings, sequences,
  // posting-rule templates, INVENTORY_MANAGER/STOREKEEPER roles,
  // ACCOUNTANT view grants). Idempotent - see src/inventory-seed.ts.
  await seedInventory(prisma, tenant.id);

  // 13. PART 11 - BI seed (bi.view permission catalog row + BI_VIEWER
  // system role). Idempotent - see src/bi-seed.ts.
  await seedBi(prisma, tenant.id);

  // 14. PART 12 - notifications seed (templates, channel settings,
  // NOTIFICATION_MANAGER system role). Idempotent - see
  // src/notifications-seed.ts.
  await seedNotifications(prisma, tenant.id);

  console.log(`Seed complete. Tenant: ${tenant.name} (${tenant.slug})`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
