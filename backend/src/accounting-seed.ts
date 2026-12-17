// ============================================================
// OOS MAINTENANCE ERP - Accounting seed (PART 05)
//
// Idempotent upserts ONLY (safe to re-run; re-running creates
// nothing new - proven by tests). Creates:
//   * ACCOUNTANT system role (upsert-only baseline grants, PART 04
//     §13 seed policy reused)
//   * Chart of accounts template (no balances, no invented figures)
//   * Posting rules (incl. PENDING_POLICY placeholders - Q4 and the
//     PART 06/07 document types, no code path)
//   * Accounting settings module defaults (Q1/Q3/Q6/Q10 answers)
//   * JOURNAL + REMITTANCE document sequences
//   * Default cash/bank accounts linked to the GL
//   * Cost centers linked to the existing service categories (Q9)
//
// The accounting PERMISSIONS are seeded by the main seed catalog
// (src/seed.ts) together with all other permissions.
// ============================================================
import type { PrismaClient } from "@prisma/client";

// ------------------------- Chart of accounts template -------------------------

interface AccountSeed {
  code: string;
  nameEn: string;
  nameAr: string;
  type: "ASSET" | "LIABILITY" | "EQUITY" | "REVENUE" | "EXPENSE";
  parent?: string;
  isPostable?: boolean;
  isControl?: boolean;
  normalSide: "DEBIT" | "CREDIT";
  isCash?: boolean;
  isBank?: boolean;
  allowManualPosting?: boolean;
  description?: string;
}

const ACCOUNTS: AccountSeed[] = [
  { code: "1000", nameEn: "Assets", nameAr: "الأصول", type: "ASSET", normalSide: "DEBIT", isPostable: false },
  { code: "1100", nameEn: "Cash & Banks", nameAr: "النقد والبنوك", type: "ASSET", parent: "1000", normalSide: "DEBIT", isPostable: false },
  { code: "1101", nameEn: "Cash on Hand", nameAr: "الصندوق", type: "ASSET", parent: "1100", normalSide: "DEBIT", isCash: true },
  { code: "1110", nameEn: "Bank Account", nameAr: "البنك", type: "ASSET", parent: "1100", normalSide: "DEBIT", isBank: true },
  { code: "1150", nameEn: "Technician Cash Clearing", nameAr: "تصفية نقدية الفنيين", type: "ASSET", parent: "1000", normalSide: "DEBIT", isControl: true, allowManualPosting: false, description: "Company cash collected by technicians on the company's behalf (PART 00 §4). Balance = technician-collected fees - received remittances." },
  { code: "1200", nameEn: "Accounts Receivable - Customers", nameAr: "الذمم المدينة - العملاء", type: "ASSET", parent: "1000", normalSide: "DEBIT", isControl: true, allowManualPosting: false },
  { code: "1300", nameEn: "Input VAT Receivable", nameAr: "ضريبة القيمة المضافة القابلة للاسترداد", type: "ASSET", parent: "1000", normalSide: "DEBIT" },
  { code: "1400", nameEn: "Inventory", nameAr: "المخزون", type: "ASSET", parent: "1000", normalSide: "DEBIT", description: "Placeholder - stock movements arrive in PART 07." },
  { code: "1500", nameEn: "Fixed Assets", nameAr: "الأصول الثابتة", type: "ASSET", parent: "1000", normalSide: "DEBIT" },
  { code: "2000", nameEn: "Liabilities", nameAr: "الالتزامات", type: "LIABILITY", normalSide: "CREDIT", isPostable: false },
  { code: "2100", nameEn: "Accounts Payable", nameAr: "الذمم الدائنة", type: "LIABILITY", parent: "2000", normalSide: "CREDIT", isPostable: false },
  { code: "2110", nameEn: "Accounts Payable - Suppliers", nameAr: "الذمم الدائنة - الموردون", type: "LIABILITY", parent: "2100", normalSide: "CREDIT", isControl: true, allowManualPosting: false },
  { code: "2120", nameEn: "Technician Payable", nameAr: "مستحقات الفنيين", type: "LIABILITY", parent: "2100", normalSide: "CREDIT", isControl: true, allowManualPosting: false },
  { code: "2200", nameEn: "Output VAT Payable", nameAr: "ضريبة القيمة المضافة المستحقة", type: "LIABILITY", parent: "2000", normalSide: "CREDIT" },
  { code: "2300", nameEn: "Customer Advances", nameAr: "دفعات مقدمة من العملاء", type: "LIABILITY", parent: "2000", normalSide: "CREDIT" },
  { code: "3000", nameEn: "Equity", nameAr: "حقوق الملكية", type: "EQUITY", normalSide: "CREDIT", isPostable: false },
  { code: "3100", nameEn: "Owner Capital", nameAr: "رأس مال المالك", type: "EQUITY", parent: "3000", normalSide: "CREDIT" },
  { code: "3200", nameEn: "Retained Earnings", nameAr: "الأرباح المحتجزة", type: "EQUITY", parent: "3000", normalSide: "CREDIT", description: "Year-end closing target (revenue/expense closing procedure)." },
  { code: "4000", nameEn: "Revenue", nameAr: "الإيرادات", type: "REVENUE", normalSide: "CREDIT", isPostable: false },
  { code: "4100", nameEn: "Service Revenue", nameAr: "إيرادات الخدمات", type: "REVENUE", parent: "4000", normalSide: "CREDIT" },
  { code: "4110", nameEn: "Inspection Fee Revenue", nameAr: "إيرادات رسوم المعاينة", type: "REVENUE", parent: "4000", normalSide: "CREDIT" },
  { code: "4120", nameEn: "Parts Revenue", nameAr: "إيرادات قطع الغيار", type: "REVENUE", parent: "4000", normalSide: "CREDIT" },
  { code: "4900", nameEn: "FX Gains", nameAr: "أرباح فروق العملة", type: "REVENUE", parent: "4000", normalSide: "CREDIT", description: "Exchange differences at settlement (PART 06)." },
  { code: "5000", nameEn: "Expenses", nameAr: "المصروفات", type: "EXPENSE", normalSide: "DEBIT", isPostable: false },
  { code: "5100", nameEn: "COGS - Parts", nameAr: "تكلفة قطع الغيار", type: "EXPENSE", parent: "5000", normalSide: "DEBIT", description: "PART 07." },
  { code: "5200", nameEn: "Technician Incentives Expense", nameAr: "مصروف حوافز الفنيين", type: "EXPENSE", parent: "5000", normalSide: "DEBIT" },
  { code: "5300", nameEn: "Operating Expenses", nameAr: "مصروفات تشغيلية", type: "EXPENSE", parent: "5000", normalSide: "DEBIT", isPostable: false },
  { code: "5310", nameEn: "Rent Expense", nameAr: "مصروف الإيجار", type: "EXPENSE", parent: "5300", normalSide: "DEBIT" },
  { code: "5320", nameEn: "Utilities Expense", nameAr: "مصروف المرافق", type: "EXPENSE", parent: "5300", normalSide: "DEBIT" },
  { code: "5330", nameEn: "Salaries & Wages", nameAr: "الرواتب والأجور", type: "EXPENSE", parent: "5300", normalSide: "DEBIT" },
  { code: "5340", nameEn: "Fuel & Transport", nameAr: "الوقود والنقل", type: "EXPENSE", parent: "5300", normalSide: "DEBIT" },
  { code: "5390", nameEn: "Other Operating Expense", nameAr: "مصروفات تشغيلية أخرى", type: "EXPENSE", parent: "5300", normalSide: "DEBIT" },
  { code: "5450", nameEn: "FX Losses", nameAr: "خسائر فروق العملة", type: "EXPENSE", parent: "5000", normalSide: "DEBIT", description: "Exchange differences at settlement (PART 06)." },
];

// ------------------------- Posting rules -------------------------
// Templates reference ACCOUNT CODES, resolved to ids at posting time.
// role CASH_BY_METHOD resolves: CASH -> cashAccountCode,
// BANK_TRANSFER -> bankAccountCode (remittances).
// noPosting: true = event recorded, never posted (SKIPPED_BY_RULE).

interface RuleSeed {
  code: string;
  eventType: string;
  description: string;
  status: "ACTIVE" | "DISABLED" | "PENDING_POLICY";
  template: Record<string, unknown>;
}

const POSTING_RULES: RuleSeed[] = [
  {
    code: "INSPECTION_FEE_COMPANY_COLLECTION",
    eventType: "INSPECTION_FEE_COMPANY_COLLECTION",
    description: "Fee collected by the company: Dr Cash on Hand / Cr Inspection Fee Revenue (Q3: cash basis at collection). PART 04 fee documents do not record cash-vs-bank - documented in ACCOUNTING_RULES.md §2.",
    status: "ACTIVE",
    template: { lines: [{ side: "DEBIT", accountCode: "1101", role: "FIXED" }, { side: "CREDIT", accountCode: "4110", role: "FIXED" }] },
  },
  {
    code: "INSPECTION_FEE_TECHNICIAN_COLLECTION",
    eventType: "INSPECTION_FEE_TECHNICIAN_COLLECTION",
    description: "Fee collected by a technician on the company's behalf: Dr Technician Cash Clearing / Cr Inspection Fee Revenue. The technician holds company cash (Q4 split stays unposted).",
    status: "ACTIVE",
    template: { lines: [{ side: "DEBIT", accountCode: "1150", role: "FIXED" }, { side: "CREDIT", accountCode: "4110", role: "FIXED" }] },
  },
  {
    code: "INSPECTION_FEE_WAIVED",
    eventType: "INSPECTION_FEE_WAIVED",
    description: "Fee waived before collection: no revenue, no posting (Q3). Event recorded SKIPPED_BY_RULE.",
    status: "ACTIVE",
    template: { noPosting: true },
  },
  {
    code: "INSPECTION_FEE_DEDUCTED",
    eventType: "INSPECTION_FEE_DEDUCTED",
    description: "Fee deducted into an approved quotation: fee revenue already recognized at collection; no reversal (Q3). Event recorded SKIPPED_BY_RULE.",
    status: "ACTIVE",
    template: { noPosting: true },
  },
  {
    code: "INSPECTION_FEE_WAIVER_REVERSAL",
    eventType: "INSPECTION_FEE_WAIVER_REVERSAL",
    description: "Fee waived AFTER collection (posted): mirrored reversal so waived = no revenue (Q3). Engine-generated reversal of the original entry.",
    status: "ACTIVE",
    template: { reversalOfOriginal: true },
  },
  {
    code: "INSPECTION_FEE_CANCEL_REVERSAL",
    eventType: "INSPECTION_FEE_CANCEL_REVERSAL",
    description: "Fee cancelled AFTER collection (posted): mirrored reversal (collection undone).",
    status: "ACTIVE",
    template: { reversalOfOriginal: true },
  },
  {
    code: "TECHNICIAN_REWARD_INCENTIVE",
    eventType: "TECHNICIAN_REWARD_INCENTIVE",
    description: "Approved incentive (Q6 auto-post): Dr Technician Incentives Expense / Cr Technician Payable.",
    status: "ACTIVE",
    template: { lines: [{ side: "DEBIT", accountCode: "5200", role: "FIXED" }, { side: "CREDIT", accountCode: "2120", role: "FIXED" }] },
  },
  {
    code: "TECHNICIAN_REWARD_DEDUCTION",
    eventType: "TECHNICIAN_REWARD_DEDUCTION",
    description: "Approved deduction (Q6): Dr Technician Payable / Cr Technician Incentives Expense (recovery).",
    status: "ACTIVE",
    template: { lines: [{ side: "DEBIT", accountCode: "2120", role: "FIXED" }, { side: "CREDIT", accountCode: "5200", role: "FIXED" }] },
  },
  {
    code: "TECHNICIAN_CASH_REMITTANCE",
    eventType: "TECHNICIAN_CASH_REMITTANCE",
    description: "Received remittance: Dr Cash (method CASH) or Bank (method BANK_TRANSFER) / Cr Technician Cash Clearing.",
    status: "ACTIVE",
    template: { lines: [{ side: "DEBIT", role: "CASH_BY_METHOD" }, { side: "CREDIT", accountCode: "1150", role: "FIXED" }], cashAccountCode: "1101", bankAccountCode: "1110" },
  },
  {
    code: "TECHNICIAN_JOB_SHARE",
    eventType: "TECHNICIAN_JOB_SHARE",
    description: "PENDING_POLICY (Q4, owner decision 2026-12-18): does the company owe technicians a share of collected job money? NOTHING is posted until the owner answers. Enabling later = documented reversal + repost procedure.",
    status: "PENDING_POLICY",
    template: { lines: [] },
  },
  { code: "CUSTOMER_INVOICE", eventType: "CUSTOMER_INVOICE", description: "PART 06 placeholder - no code path in PART 05.", status: "PENDING_POLICY", template: { lines: [] } },
  { code: "CUSTOMER_RECEIPT", eventType: "CUSTOMER_RECEIPT", description: "PART 06 placeholder - no code path in PART 05.", status: "PENDING_POLICY", template: { lines: [] } },
  { code: "CUSTOMER_PAYMENT", eventType: "CUSTOMER_PAYMENT", description: "PART 06 placeholder - no code path in PART 05.", status: "PENDING_POLICY", template: { lines: [] } },
  { code: "SUPPLIER_BILL", eventType: "SUPPLIER_BILL", description: "PART 06 placeholder - no code path in PART 05.", status: "PENDING_POLICY", template: { lines: [] } },
  { code: "SUPPLIER_PAYMENT", eventType: "SUPPLIER_PAYMENT", description: "PART 06 placeholder - no code path in PART 05.", status: "PENDING_POLICY", template: { lines: [] } },
  { code: "EXPENSE_DOCUMENT", eventType: "EXPENSE_DOCUMENT", description: "PART 06 placeholder - no code path in PART 05.", status: "PENDING_POLICY", template: { lines: [] } },
  { code: "INVENTORY_RECEIPT", eventType: "INVENTORY_RECEIPT", description: "PART 07 placeholder - no code path in PART 05.", status: "PENDING_POLICY", template: { lines: [] } },
  { code: "INVENTORY_ISSUE", eventType: "INVENTORY_ISSUE", description: "PART 07 placeholder - no code path in PART 05.", status: "PENDING_POLICY", template: { lines: [] } },
  { code: "INVENTORY_COGS", eventType: "INVENTORY_COGS", description: "PART 07 placeholder - no code path in PART 05.", status: "PENDING_POLICY", template: { lines: [] } },
];

const ACCOUNTING_SETTINGS_SEED: Record<string, unknown> = {
  // confirmed policy answers (docs/ACCOUNTING_POLICY_QUESTIONS.md)
  fiscalYearStart: "01-01",
  periodLength: "MONTH",
  postingDatePolicy: "SOURCE_DATE",
  rounding: "HALF_UP",
  autoPost: { inspectionFees: true, technicianRewards: true, remittances: true },
  lockPolicy: "OVERRIDE_ALLOWED",
  defaultCostCenterType: "SERVICE_CATEGORY",
};

const ACCOUNTING_SEQUENCES = [
  { docType: "JOURNAL", prefix: "JE", padding: 6, resetPolicy: "NEVER" as const },
  { docType: "REMITTANCE", prefix: "REM", padding: 5, resetPolicy: "NEVER" as const },
];

const CASH_BANK_ACCOUNTS = [
  { kind: "CASH" as const, code: "CASH-001", nameEn: "Main Cash Box", nameAr: "الصندوق الرئيسي", accountCode: "1101" },
  { kind: "BANK" as const, code: "BANK-001", nameEn: "Main Bank Account", nameAr: "الحساب البنكي الرئيسي", accountCode: "1110" },
];

// ------------------------- Seed routine -------------------------

export async function seedAccounting(prisma: PrismaClient, tenantId: string, accountantRolePermissionCodes: string[]) {
  // 1. Chart of accounts (upsert on tenant+code; existing names/flags of
  // already-customized accounts are never reset - update: {} keeps them).
  const codeToId = new Map<string, string>();
  for (const a of ACCOUNTS) {
    const parentId = a.parent ? codeToId.get(a.parent) : null;
    if (a.parent && !parentId) throw new Error(`Seed order broken: parent ${a.parent} missing for ${a.code}`);
    const account = await prisma.account.upsert({
      where: { tenantId_code: { tenantId, code: a.code } },
      update: {},
      create: {
        tenantId,
        code: a.code,
        nameEn: a.nameEn,
        nameAr: a.nameAr,
        type: a.type,
        parentId: parentId ?? null,
        isPostable: a.isPostable ?? true,
        isControl: a.isControl ?? false,
        normalSide: a.normalSide,
        isCash: a.isCash ?? false,
        isBank: a.isBank ?? false,
        allowManualPosting: a.allowManualPosting ?? true,
        status: "ACTIVE",
        description: a.description ?? null,
      },
    });
    codeToId.set(a.code, account.id);
  }

  // 2. Posting rules (upsert on tenant+code; templates of existing
  // rules are NOT reset so owner-customized codes survive re-seeds).
  for (const r of POSTING_RULES) {
    await prisma.postingRule.upsert({
      where: { tenantId_code: { tenantId, code: r.code } },
      update: {},
      create: {
        tenantId,
        code: r.code,
        eventType: r.eventType,
        description: r.description,
        status: r.status,
        template: r.template as object,
      },
    });
  }

  // 3. Accounting settings (create-only upsert per key)
  for (const [key, value] of Object.entries(ACCOUNTING_SETTINGS_SEED)) {
    await prisma.setting.upsert({
      where: { tenantId_module_key: { tenantId, module: "accounting", key } },
      update: {},
      create: { tenantId, module: "accounting", key, value: value as object },
    });
  }

  // 4. Sequences
  for (const s of ACCOUNTING_SEQUENCES) {
    await prisma.documentSequence.upsert({
      where: { tenantId_docType: { tenantId, docType: s.docType } },
      update: {},
      create: { tenantId, ...s },
    });
  }

  // 5. Default cash / bank accounts linked to the GL
  for (const c of CASH_BANK_ACCOUNTS) {
    const accountId = codeToId.get(c.accountCode);
    if (!accountId) throw new Error(`Seed order broken: GL account ${c.accountCode} missing`);
    await prisma.cashBankAccount.upsert({
      where: { tenantId_code: { tenantId, code: c.code } },
      update: {},
      create: { tenantId, kind: c.kind, code: c.code, nameEn: c.nameEn, nameAr: c.nameAr, accountId, currency: "EGP", status: "ACTIVE" },
    });
  }

  // 6. Cost centers per existing service category (Q9), create-only:
  // new categories get a cost center on the next seed run.
  const categories = await prisma.serviceCategory.findMany({ where: { tenantId } });
  for (const cat of categories) {
    const code = `SC-${cat.code}`;
    const cc = await prisma.costCenter.upsert({
      where: { tenantId_code: { tenantId, code } },
      update: {},
      create: { tenantId, code, nameEn: cat.nameEn, nameAr: cat.nameAr, type: "SERVICE_CATEGORY", status: "ACTIVE" },
    });
    const existingLink = await prisma.costCenterLink.findFirst({ where: { tenantId, serviceCategoryId: cat.id } });
    if (!existingLink) {
      await prisma.costCenterLink.create({ data: { tenantId, costCenterId: cc.id, serviceCategoryId: cat.id } });
    }
  }

  // 7. ACCOUNTANT system role - upsert-only baseline grants (same
  // migration-safe policy as ADMIN / COMMERCIAL_OFFICER).
  const accountant = await prisma.role.upsert({
    where: { tenantId_code: { tenantId, code: "ACCOUNTANT" } },
    update: { name: "Accountant" },
    create: {
      tenantId,
      code: "ACCOUNTANT",
      name: "Accountant",
      description: "Accounting desk: journal create/post/reverse, reports, ledger, cash & remittances (system role, PART 05 §10)",
      isSystem: true,
    },
  });
  const wanted = await prisma.permission.findMany({ where: { code: { in: accountantRolePermissionCodes } } });
  const existing = await prisma.rolePermission.findMany({ where: { roleId: accountant.id }, select: { permissionId: true } });
  const have = new Set(existing.map((r) => r.permissionId));
  const missing = wanted.filter((p) => !have.has(p.id));
  if (missing.length > 0) {
    await prisma.rolePermission.createMany({
      data: missing.map((p) => ({ roleId: accountant.id, permissionId: p.id })),
      skipDuplicates: true,
    });
  }
}
