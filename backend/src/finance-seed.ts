// ============================================================
// OOS MAINTENANCE ERP - Finance seed (PART 06)
//
// Idempotent upserts ONLY (safe to re-run; creates nothing new on a
// second run). Creates:
//   * finance permission catalog (module.action)
//   * system roles FINANCE_MANAGER and CASHIER (upsert-only baseline
//     grants, same migration-safe policy as PART 04/05)
//   * finance document sequences (INV, RCP, PAY, CRN, SB, EXP, REF)
//   * finance settings module defaults (docs/FINANCE_POLICY_QUESTIONS.md)
//   * expense categories mapped to the CoA expense accounts
//   * PART 06 posting-rule templates (only rules still in the PART 05
//     PENDING_POLICY placeholder state are upgraded - owner edits to an
//     ACTIVE rule are never overwritten)
// ============================================================
import type { PrismaClient } from "@prisma/client";

// ------------------------- Permission catalog -------------------------

export const FINANCE_PERMISSIONS: { code: string; module: string; description: string }[] = [
  { code: "invoices.view", module: "invoices", description: "List and view customer invoices" },
  { code: "invoices.create", module: "invoices", description: "Create draft invoices from approved quotations" },
  { code: "invoices.update", module: "invoices", description: "Edit draft invoices (due date, notes)" },
  { code: "invoices.issue", module: "invoices", description: "Issue an invoice (posts Accounts Receivable)" },
  { code: "invoices.approve", module: "invoices", description: "Approve an invoice before issue (four-eyes when approval is required)" },
  { code: "invoices.void", module: "invoices", description: "Void an issued invoice without receipts (reason required)" },
  { code: "invoices.override_amount", module: "invoices", description: "Override an invoice amount away from the quotation snapshot (reason required)" },
  { code: "invoices.print", module: "invoices", description: "Print/export customer-facing invoices (never shows internal cost)" },
  { code: "receipts.view", module: "receipts", description: "List and view customer receipts" },
  { code: "receipts.create", module: "receipts", description: "Record draft customer receipts (company or technician collected)" },
  { code: "receipts.post", module: "receipts", description: "Post receipts (allocates to invoices, posts cash/bank)" },
  { code: "receipts.reverse", module: "receipts", description: "Reverse posted receipts not yet remitted (reason required)" },
  { code: "receipts.allocate.override", module: "receipts", description: "Allocate a receipt manually instead of FIFO" },
  { code: "payments.view", module: "payments", description: "List and view outgoing payments" },
  { code: "payments.create", module: "payments", description: "Create draft payments to suppliers, technicians or others" },
  { code: "payments.approve", module: "payments", description: "Approve payments (approver must differ from the creator above the threshold)" },
  { code: "payments.post", module: "payments", description: "Post approved payments" },
  { code: "payments.reverse", module: "payments", description: "Reverse posted payments (reason required)" },
  { code: "payments.override_limit", module: "payments", description: "Bypass the payment approval threshold (reason required)" },
  { code: "supplier_bills.view", module: "supplier_bills", description: "List and view supplier bills" },
  { code: "supplier_bills.create", module: "supplier_bills", description: "Record supplier bills" },
  { code: "supplier_bills.update", module: "supplier_bills", description: "Edit draft supplier bills" },
  { code: "supplier_bills.approve", module: "supplier_bills", description: "Approve supplier bills" },
  { code: "supplier_bills.post", module: "supplier_bills", description: "Post supplier bills (posts Accounts Payable)" },
  { code: "supplier_bills.void", module: "supplier_bills", description: "Void or reverse supplier bills without payments (reason required)" },
  { code: "expenses.view", module: "expenses", description: "List and view expenses" },
  { code: "expenses.create", module: "expenses", description: "Record expenses with a receipt attachment" },
  { code: "expenses.update", module: "expenses", description: "Edit draft expenses" },
  { code: "expenses.approve", module: "expenses", description: "Approve expenses above the configured threshold" },
  { code: "expenses.post", module: "expenses", description: "Post approved expenses (posts cash/bank)" },
  { code: "expenses.reverse", module: "expenses", description: "Reverse posted expenses (reason required)" },
  { code: "credit_notes.create", module: "credit_notes", description: "Create credit notes against issued invoices" },
  { code: "credit_notes.approve", module: "credit_notes", description: "Approve credit notes" },
  { code: "credit_notes.post", module: "credit_notes", description: "Post credit notes" },
  { code: "refunds.create", module: "refunds", description: "Create customer refunds from advance balances" },
  { code: "refunds.approve", module: "refunds", description: "Approve refunds" },
  { code: "refunds.post", module: "refunds", description: "Post refunds" },
  { code: "statements.view", module: "statements", description: "View customer/supplier statements and aging" },
  { code: "finance_dashboard.view", module: "finance_dashboard", description: "View the finance dashboard" },
  { code: "finance.settings.manage", module: "finance", description: "Manage finance settings, approval thresholds and expense categories" },
];

// ------------------------- Role baselines -------------------------

const VIEW_ALL = [
  "invoices.view",
  "invoices.print",
  "receipts.view",
  "payments.view",
  "supplier_bills.view",
  "expenses.view",
  "statements.view",
  "finance_dashboard.view",
];

/** ACCOUNTANT (PART 06 extension): finance desk - create/post, no
 * approvals, no voids/reversals above threshold controls. */
export const ACCOUNTANT_FINANCE_CODES = [
  ...VIEW_ALL,
  "invoices.create",
  "invoices.update",
  "invoices.issue",
  "receipts.create",
  "receipts.post",
  "receipts.allocate.override",
  "payments.create",
  "payments.post",
  "supplier_bills.create",
  "supplier_bills.update",
  "supplier_bills.post",
  "expenses.create",
  "expenses.update",
  "expenses.post",
  "credit_notes.create",
  "credit_notes.post",
  "refunds.create",
  "refunds.post",
];

/** FINANCE_MANAGER: full finance authority (approvals, voids, reversals,
 * settings). Four-eyes still applies to payments (approver != creator). */
export const FINANCE_MANAGER_CODES = [
  ...FINANCE_PERMISSIONS.map((p) => p.code),
];

/** CASHIER: front-desk collection only. */
export const CASHIER_CODES = [
  "invoices.view",
  "invoices.print",
  "receipts.view",
  "receipts.create",
  "receipts.post",
  "statements.view",
];

// ------------------------- Settings defaults -------------------------

export const DEFAULT_FINANCE_SETTINGS: Record<string, unknown> = {
  invoices: { requireApproval: false, defaultDueDays: 14 },
  receipts: { allowOverAllocation: false },
  payments: { approvalThreshold: "5000.00" },
  supplierBills: { requireApproval: false, requireAttachment: true, defaultDueDays: 30 },
  expenses: { requireApproval: true, approvalThreshold: "1000.00", requireAttachment: true },
  creditNotes: { requireApproval: true },
  refunds: { requireApproval: true },
};

// ------------------------- Sequences -------------------------

const FINANCE_SEQUENCES = [
  // customer documents (also created by the PART 02 seed; create-only)
  { docType: "INVOICE", prefix: "INV", padding: 5, resetPolicy: "YEARLY" as const },
  { docType: "RECEIPT", prefix: "RCP", padding: 5, resetPolicy: "YEARLY" as const },
  { docType: "PAYMENT", prefix: "PAY", padding: 5, resetPolicy: "YEARLY" as const },
  { docType: "CREDIT_NOTE", prefix: "CRN", padding: 5, resetPolicy: "YEARLY" as const },
  { docType: "SUPPLIER_BILL", prefix: "SB", padding: 5, resetPolicy: "YEARLY" as const },
  { docType: "EXPENSE", prefix: "EXP", padding: 5, resetPolicy: "YEARLY" as const },
  { docType: "REFUND", prefix: "REF", padding: 5, resetPolicy: "YEARLY" as const },
];

// ------------------------- Expense categories -------------------------

const EXPENSE_CATEGORIES = [
  { code: "RENT", nameEn: "Rent", nameAr: "إيجار", expenseAccountCode: "5310", sortOrder: 1 },
  { code: "UTILITIES", nameEn: "Utilities", nameAr: "مرافق", expenseAccountCode: "5320", sortOrder: 2 },
  { code: "SALARIES", nameEn: "Salaries & wages", nameAr: "رواتب وأجور", expenseAccountCode: "5330", sortOrder: 3 },
  { code: "FUEL_TRANSPORT", nameEn: "Fuel & transport", nameAr: "وقود ونقل", expenseAccountCode: "5340", sortOrder: 4 },
  { code: "OFFICE_SUPPLIES", nameEn: "Office & supplies", nameAr: "مكتبية ومستلزمات", expenseAccountCode: "5390", sortOrder: 5 },
  { code: "PARTS_PURCHASE", nameEn: "Parts & materials", nameAr: "قطع ومستلزمات", expenseAccountCode: "5390", sortOrder: 6 },
  { code: "OTHER", nameEn: "Other operating expense", nameAr: "مصروفات أخرى", expenseAccountCode: "5390", sortOrder: 99 },
];

// ------------------------- Posting-rule templates -------------------------
// PART 06 template format (parsed by modules/finance/common.ts):
//   { lines: [{ side: "DEBIT"|"CREDIT", role: <semantic role>,
//               accountCode: "<GL code>" }], cashAccountCode?, bankAccountCode? }
// Roles tell the posting builder which amount goes on the line.

interface FinanceRuleSeed {
  code: string;
  eventType: string;
  description: string;
  template: Record<string, unknown>;
}

const RULES: FinanceRuleSeed[] = [
  {
    code: "CUSTOMER_INVOICE",
    eventType: "CUSTOMER_INVOICE",
    description: "Invoice issued: Dr Accounts Receivable / Cr Service Revenue (net) / Cr Output VAT (F: totals from the quotation snapshot).",
    template: {
      lines: [
        { side: "DEBIT", role: "AR", accountCode: "1200" },
        { side: "CREDIT", role: "REVENUE", accountCode: "4100" },
        { side: "CREDIT", role: "VAT", accountCode: "2200" },
      ],
    },
  },
  {
    code: "CUSTOMER_RECEIPT",
    eventType: "CUSTOMER_RECEIPT",
    description: "Company-collected customer receipt: Dr Cash/Bank (by method) / Cr AR (allocated) / Cr Customer Advances (overpayment).",
    template: {
      lines: [
        { side: "DEBIT", role: "CASH_BY_METHOD", accountCode: "" },
        { side: "CREDIT", role: "AR", accountCode: "1200" },
        { side: "CREDIT", role: "ADVANCES", accountCode: "2300" },
      ],
      cashAccountCode: "1101",
      bankAccountCode: "1110",
    },
  },
  {
    code: "CUSTOMER_RECEIPT_TECHNICIAN",
    eventType: "CUSTOMER_RECEIPT_TECHNICIAN",
    description: "Technician-collected customer receipt (company cash held by a technician): Dr Technician Cash Clearing / Cr AR / Cr Customer Advances.",
    template: {
      lines: [
        { side: "DEBIT", role: "CLEARING", accountCode: "1150" },
        { side: "CREDIT", role: "AR", accountCode: "1200" },
        { side: "CREDIT", role: "ADVANCES", accountCode: "2300" },
      ],
    },
  },
  {
    code: "CUSTOMER_PAYMENT",
    eventType: "CUSTOMER_PAYMENT",
    description: "Customer refund paid from advance balance: Dr Customer Advances / Cr Cash/Bank (by method).",
    template: {
      lines: [
        { side: "DEBIT", role: "ADVANCES", accountCode: "2300" },
        { side: "CREDIT", role: "CASH_BY_METHOD", accountCode: "" },
      ],
      cashAccountCode: "1101",
      bankAccountCode: "1110",
    },
  },
  {
    code: "SUPPLIER_BILL",
    eventType: "SUPPLIER_BILL",
    description: "Supplier bill posted: Dr expense accounts (non-PARTS lines, by line) / Dr Inventory 1400 (PARTS lines - capitalised into stock, PART 08) / Dr Input VAT / Cr Accounts Payable - Suppliers.",
    template: {
      lines: [
        { side: "DEBIT", role: "INVENTORY", accountCode: "1400" },
        { side: "DEBIT", role: "EXPENSE", accountCode: "5390" },
        { side: "DEBIT", role: "INPUT_VAT", accountCode: "1300" },
        { side: "CREDIT", role: "AP", accountCode: "2110" },
      ],
    },
  },
  {
    code: "SUPPLIER_PAYMENT",
    eventType: "SUPPLIER_PAYMENT",
    description: "Payment to a supplier: Dr AP - Suppliers (allocated) / Dr expense (overpayment to Other payees) / Cr Cash/Bank (by method).",
    template: {
      lines: [
        { side: "DEBIT", role: "AP", accountCode: "2110" },
        { side: "DEBIT", role: "EXPENSE", accountCode: "5390" },
        { side: "CREDIT", role: "CASH_BY_METHOD", accountCode: "" },
      ],
      cashAccountCode: "1101",
      bankAccountCode: "1110",
    },
  },
  {
    code: "TECHNICIAN_PAYMENT",
    eventType: "TECHNICIAN_PAYMENT",
    description: "Payment to a technician (incentives/settlements): Dr Technician Payable / Cr Cash/Bank (by method).",
    template: {
      lines: [
        { side: "DEBIT", role: "TECH_PAYABLE", accountCode: "2120" },
        { side: "CREDIT", role: "CASH_BY_METHOD", accountCode: "" },
      ],
      cashAccountCode: "1101",
      bankAccountCode: "1110",
    },
  },
  {
    code: "EXPENSE_DOCUMENT",
    eventType: "EXPENSE_DOCUMENT",
    description: "Expense paid immediately: Dr expense account (by category) / Dr Input VAT / Cr Cash/Bank (by method).",
    template: {
      lines: [
        { side: "DEBIT", role: "EXPENSE", accountCode: "5390" },
        { side: "DEBIT", role: "INPUT_VAT", accountCode: "1300" },
        { side: "CREDIT", role: "CASH_BY_METHOD", accountCode: "" },
      ],
      cashAccountCode: "1101",
      bankAccountCode: "1110",
    },
  },
  {
    code: "CREDIT_NOTE",
    eventType: "CREDIT_NOTE",
    description: "Credit note posted: Dr Service Revenue (net) / Dr Output VAT / Cr Accounts Receivable.",
    template: {
      lines: [
        { side: "DEBIT", role: "REVENUE", accountCode: "4100" },
        { side: "DEBIT", role: "VAT", accountCode: "2200" },
        { side: "CREDIT", role: "AR", accountCode: "1200" },
      ],
    },
  },
  {
    code: "REFUND",
    eventType: "REFUND",
    description: "Refund of a customer advance: Dr Customer Advances / Cr Cash/Bank (by method).",
    template: {
      lines: [
        { side: "DEBIT", role: "ADVANCES", accountCode: "2300" },
        { side: "CREDIT", role: "CASH_BY_METHOD", accountCode: "" },
      ],
      cashAccountCode: "1101",
      bankAccountCode: "1110",
    },
  },
];

// ------------------------- Seed routine -------------------------

/** PART 08: superseded default templates. An ACTIVE rule whose lines
 * still exactly match one of these gets upgraded to the new default
 * (idempotent, owner-customized templates are never touched). */
const SUPERSEDED_DEFAULTS: Record<string, { side: string; role: string; accountCode: string }[]> = {
  // PART 06 default before PART 08: no INVENTORY debit for PARTS lines
  SUPPLIER_BILL: [
    { side: "DEBIT", role: "EXPENSE", accountCode: "5390" },
    { side: "DEBIT", role: "INPUT_VAT", accountCode: "1300" },
    { side: "CREDIT", role: "AP", accountCode: "2110" },
  ],
};

function templateLinesOf(raw: unknown): { side: string; role: string; accountCode: string }[] {
  const lines = (raw ?? {}) as { lines?: unknown[] };
  if (!Array.isArray(lines.lines)) return [];
  return (lines.lines as Record<string, unknown>[]).map((l) => ({
    side: String(l.side),
    role: String(l.role),
    accountCode: String(l.accountCode ?? ""),
  }));
}

function sameLines(a: { side: string; role: string; accountCode: string }[], b: { side: string; role: string; accountCode: string }[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((l, i) => l.side === b[i].side && l.role === b[i].role && l.accountCode === b[i].accountCode);
}

export async function seedFinance(prisma: PrismaClient, tenantId: string) {
  // 1. Expense categories
  for (const c of EXPENSE_CATEGORIES) {
    await prisma.expenseCategory.upsert({
      where: { tenantId_code: { tenantId, code: c.code } },
      update: {},
      create: { tenantId, isSystem: true, isActive: true, ...c },
    });
  }

  // 2. Finance settings (create-only)
  for (const [key, value] of Object.entries(DEFAULT_FINANCE_SETTINGS)) {
    await prisma.setting.upsert({
      where: { tenantId_module_key: { tenantId, module: "finance", key } },
      update: {},
      create: { tenantId, module: "finance", key, value: value as object },
    });
  }

  // 3. Sequences (create-only)
  for (const s of FINANCE_SEQUENCES) {
    await prisma.documentSequence.upsert({
      where: { tenantId_docType: { tenantId, docType: s.docType } },
      update: {},
      create: { tenantId, ...s },
    });
  }

  // 4. Posting rules: upgrade only rules that are still the PART 05
  // PENDING_POLICY placeholder (status PENDING_POLICY + no template lines);
  // create the new finance rules. Owner-configured ACTIVE rules are kept,
  // except rules that still carry the exact superseded default template
  // (PART 08: SUPPLIER_BILL gains the INVENTORY debit role) - those are
  // upgraded to the new shipped default.
  for (const r of RULES) {
    const existing = await prisma.postingRule.findUnique({ where: { tenantId_code: { tenantId, code: r.code } } });
    if (!existing) {
      await prisma.postingRule.create({ data: { tenantId, code: r.code, eventType: r.eventType, description: r.description, status: "ACTIVE", template: r.template as object } });
      continue;
    }
    const tpl = (existing.template ?? {}) as { lines?: unknown[] };
    const isPlaceholder = existing.status === "PENDING_POLICY" && (!Array.isArray(tpl.lines) || tpl.lines.length === 0);
    const old = SUPERSEDED_DEFAULTS[r.code];
    const isSupersededDefault = old ? sameLines(templateLinesOf(existing.template), old) : false;
    if (isPlaceholder || isSupersededDefault) {
      await prisma.postingRule.update({ where: { id: existing.id }, data: { status: "ACTIVE", eventType: r.eventType, description: r.description, template: r.template as object } });
    }
  }

  // 5. FINANCE_MANAGER and CASHIER system roles - upsert-only baselines.
  const roles: { code: string; name: string; description: string; codes: string[] }[] = [
    { code: "FINANCE_MANAGER", name: "Finance Manager", description: "Full finance authority: documents, approvals, voids, reversals, settings (system role, PART 06)", codes: FINANCE_MANAGER_CODES },
    { code: "CASHIER", name: "Cashier", description: "Front-desk collection: create/post receipts, view invoices and statements (system role, PART 06)", codes: CASHIER_CODES },
  ];
  for (const r of roles) {
    const role = await prisma.role.upsert({
      where: { tenantId_code: { tenantId, code: r.code } },
      update: { name: r.name },
      create: { tenantId, code: r.code, name: r.name, description: r.description, isSystem: true },
    });
    await grantMissing(prisma, role.id, r.codes);
  }

  // 6. ACCOUNTANT role gets the finance desk set (grant-only; never
  // strips manual grants - same policy as PART 04 §13).
  const accountant = await prisma.role.findUnique({ where: { tenantId_code: { tenantId, code: "ACCOUNTANT" } } });
  if (accountant) await grantMissing(prisma, accountant.id, ACCOUNTANT_FINANCE_CODES);
}

async function grantMissing(prisma: PrismaClient, roleId: string, codes: string[]) {
  const wanted = await prisma.permission.findMany({ where: { code: { in: codes } } });
  const existing = await prisma.rolePermission.findMany({ where: { roleId }, select: { permissionId: true } });
  const have = new Set(existing.map((r) => r.permissionId));
  const missing = wanted.filter((p) => !have.has(p.id));
  if (missing.length > 0) {
    await prisma.rolePermission.createMany({ data: missing.map((p) => ({ roleId, permissionId: p.id })), skipDuplicates: true });
  }
}
