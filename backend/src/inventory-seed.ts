// ============================================================
// OOS MAINTENANCE ERP - Inventory transactions seed (PART 07 + 09)
//
// Idempotent upserts ONLY (safe to re-run). Creates:
//   * inventory transaction permission catalog (module.action)
//   * system roles INVENTORY_MANAGER and STOREKEEPER (upsert-only
//     baseline grants - same policy as PART 04/05/06)
//   * document sequences GRN (goods receipt) and ISS (stock issue)
//     + PART 09: TRF (stock transfer) and CNT (stock count)
//   * inventory settings module defaults (docs/INVENTORY_RULES.md)
//   * PART 07 posting-rule templates: only the PART 05 PENDING_POLICY
//     placeholders are upgraded to ACTIVE; owner edits are never
//     overwritten (PART 09 adds INVENTORY_ADJUST the same way)
// ============================================================
import type { PrismaClient } from "@prisma/client";
import { DEFAULT_INVENTORY_SETTINGS } from "./services/settings.js";

// ------------------------- Permission catalog -------------------------

export const INVENTORY_PERMISSIONS: { code: string; module: string; description: string }[] = [
  { code: "inventory.transactions.view", module: "inventory", description: "View stock balances, movements, goods receipts and issues" },
  { code: "inventory.receipts.create", module: "inventory", description: "Record draft goods receipts (GRN)" },
  { code: "inventory.receipts.approve", module: "inventory", description: "Approve goods receipts above the configured threshold (approver must differ from the creator)" },
  { code: "inventory.receipts.post", module: "inventory", description: "Post goods receipts (stock in, Dr Inventory)" },
  { code: "inventory.receipts.reverse", module: "inventory", description: "Reverse posted goods receipts while the stock is still on hand (reason required)" },
  { code: "inventory.issues.create", module: "inventory", description: "Record draft stock issues (job consumption, internal use, write-off)" },
  { code: "inventory.issues.approve", module: "inventory", description: "Approve stock issues above the configured threshold (approver must differ from the creator)" },
  { code: "inventory.issues.post", module: "inventory", description: "Post stock issues (stock out at weighted average, COGS / expense)" },
  { code: "inventory.issues.reverse", module: "inventory", description: "Reverse posted stock issues (goods return, reason required)" },
  { code: "inventory.valuation.view", module: "inventory", description: "View inventory valuation report (by warehouse and category)" },
  { code: "inventory.settings.manage", module: "inventory", description: "Manage inventory transaction settings (approval thresholds)" },
  // PART 09 - transfers and counts
  { code: "inventory.transfers.create", module: "inventory", description: "Create draft stock transfers between warehouses" },
  { code: "inventory.transfers.post", module: "inventory", description: "Post stock transfers (poster must differ from the creator - four eyes)" },
  { code: "inventory.transfers.reverse", module: "inventory", description: "Reverse posted stock transfers while the transferred stock is still on hand (reason required)" },
  { code: "inventory.counts.create", module: "inventory", description: "Create draft stock counts (physical inventory)" },
  { code: "inventory.counts.post", module: "inventory", description: "Post stock counts - surplus/shortage adjustment (poster must differ from the creator - four eyes)" },
  { code: "inventory.counts.reverse", module: "inventory", description: "Reverse posted stock counts and their adjustment journal (reason required)" },
];

export const INVENTORY_VIEW_CODES = ["inventory.transactions.view", "inventory.valuation.view"];

/** INVENTORY_MANAGER: full inventory transactions authority. */
export const INVENTORY_MANAGER_CODES = INVENTORY_PERMISSIONS.map((p) => p.code);

/** STOREKEEPER: warehouse desk - record and post receipts/issues and
 * (PART 09) transfers/counts, no approvals, no reversals, no
 * settings. Posting still needs a second user (four eyes). */
export const STOREKEEPER_CODES = [
  ...INVENTORY_VIEW_CODES,
  "inventory.receipts.create",
  "inventory.receipts.post",
  "inventory.issues.create",
  "inventory.issues.post",
  "inventory.transfers.create",
  "inventory.transfers.post",
  "inventory.counts.create",
  "inventory.counts.post",
];

/** ACCOUNTANT (PART 07 extension): read-only view of stock and valuation. */
export const ACCOUNTANT_INVENTORY_CODES = [...INVENTORY_VIEW_CODES];

// ------------------------- Sequences -------------------------

const INVENTORY_SEQUENCES = [
  { docType: "GOODS_RECEIPT", prefix: "GRN", padding: 5, resetPolicy: "YEARLY" as const },
  { docType: "STOCK_ISSUE", prefix: "ISS", padding: 5, resetPolicy: "YEARLY" as const },
  // PART 09
  { docType: "STOCK_TRANSFER", prefix: "TRF", padding: 5, resetPolicy: "YEARLY" as const },
  { docType: "STOCK_COUNT", prefix: "CNT", padding: 5, resetPolicy: "YEARLY" as const },
];

// ------------------------- Posting rules -------------------------
// Same template format as PART 06 (modules/finance/common.ts).
//   INVENTORY_RECEIPT: Dr Inventory 1400 + Dr Input VAT 1300 / Cr AP 2110
//     (Cr of a non-supplier account when the receipt has no supplier)
//   INVENTORY_COGS:    Dr COGS - Parts 5100 / Cr Inventory 1400
//     (job consumption: WORK_ORDER / TECHNICIAN issues)
//   INVENTORY_ISSUE:   Dr operating expense 5390 / Cr Inventory 1400
//     (INTERNAL_USE / WRITE_OFF issues)
//   PART 09 INVENTORY_ADJUST: Dr Inventory 1400 / Cr operating expense
//     5390 (stock-count NET surplus; the account comes from the
//     stockAdjust.defaultAccountCode setting via the EXPENSE role code)

interface RuleSeed {
  code: string;
  eventType: string;
  description: string;
  template: Record<string, unknown>;
}

const RULES: RuleSeed[] = [
  {
    code: "INVENTORY_RECEIPT",
    eventType: "INVENTORY_RECEIPT",
    description: "Goods receipt posted: Dr Inventory 1400 (net cost value) / Dr Input VAT 1300 / Cr Accounts Payable - Suppliers 2110 (or the receipt's credit account when there is no supplier).",
    template: {
      lines: [
        { side: "DEBIT", role: "INVENTORY", accountCode: "1400" },
        { side: "DEBIT", role: "INPUT_VAT", accountCode: "1300" },
        { side: "CREDIT", role: "AP", accountCode: "2110" },
      ],
    },
  },
  {
    code: "INVENTORY_COGS",
    eventType: "INVENTORY_COGS",
    description: "Parts consumed on a job (WORK_ORDER / TECHNICIAN issue) at moving weighted-average cost: Dr COGS - Parts 5100 / Cr Inventory 1400.",
    template: {
      lines: [
        { side: "DEBIT", role: "COGS", accountCode: "5100" },
        { side: "CREDIT", role: "INVENTORY", accountCode: "1400" },
      ],
    },
  },
  {
    code: "INVENTORY_ISSUE",
    eventType: "INVENTORY_ISSUE",
    description: "Stock issued for internal use or written off (damage/loss) at moving weighted-average cost: Dr operating expense (default 5390) / Cr Inventory 1400.",
    template: {
      lines: [
        { side: "DEBIT", role: "EXPENSE", accountCode: "5390" },
        { side: "CREDIT", role: "INVENTORY", accountCode: "1400" },
      ],
    },
  },
  {
    code: "INVENTORY_ADJUST",
    eventType: "INVENTORY_ADJUST",
    description: "Stock count with a net surplus: Dr Inventory 1400 / Cr stock-adjustment expense (default 5390, from setting stockAdjust.defaultAccountCode).",
    template: {
      lines: [
        { side: "DEBIT", role: "INVENTORY", accountCode: "1400" },
        { side: "CREDIT", role: "EXPENSE", accountCode: "5390" },
      ],
    },
  },
];

// ------------------------- Seed routine -------------------------

export async function seedInventory(prisma: PrismaClient, tenantId: string) {
  // 1. Settings (create-only)
  for (const [key, value] of Object.entries(DEFAULT_INVENTORY_SETTINGS)) {
    await prisma.setting.upsert({
      where: { tenantId_module_key: { tenantId, module: "inventory", key } },
      update: {},
      create: { tenantId, module: "inventory", key, value: value as object },
    });
  }

  // 2. Sequences (create-only)
  for (const s of INVENTORY_SEQUENCES) {
    await prisma.documentSequence.upsert({
      where: { tenantId_docType: { tenantId, docType: s.docType } },
      update: {},
      create: { tenantId, ...s },
    });
  }

  // 3. Posting rules: upgrade only the PART 05 PENDING_POLICY placeholders
  // (status PENDING_POLICY + no template lines); create missing rules.
  for (const r of RULES) {
    const existing = await prisma.postingRule.findUnique({ where: { tenantId_code: { tenantId, code: r.code } } });
    if (!existing) {
      await prisma.postingRule.create({ data: { tenantId, code: r.code, eventType: r.eventType, description: r.description, status: "ACTIVE", template: r.template as object } });
      continue;
    }
    const tpl = (existing.template ?? {}) as { lines?: unknown[] };
    const isPlaceholder = existing.status === "PENDING_POLICY" && (!Array.isArray(tpl.lines) || tpl.lines.length === 0);
    if (isPlaceholder) {
      await prisma.postingRule.update({ where: { id: existing.id }, data: { status: "ACTIVE", eventType: r.eventType, description: r.description, template: r.template as object } });
    }
  }

  // 4. INVENTORY_MANAGER and STOREKEEPER system roles - upsert-only baselines.
  const roles: { code: string; name: string; description: string; codes: string[] }[] = [
    { code: "INVENTORY_MANAGER", name: "Inventory Manager", description: "Full inventory transactions authority: receipts, issues, approvals, reversals, valuation, settings (system role, PART 07)", codes: INVENTORY_MANAGER_CODES },
    { code: "STOREKEEPER", name: "Storekeeper", description: "Warehouse desk: record/post goods receipts and stock issues, view stock and valuation (system role, PART 07)", codes: STOREKEEPER_CODES },
  ];
  for (const r of roles) {
    const role = await prisma.role.upsert({
      where: { tenantId_code: { tenantId, code: r.code } },
      update: { name: r.name },
      create: { tenantId, code: r.code, name: r.name, description: r.description, isSystem: true },
    });
    await grantMissing(prisma, role.id, r.codes);
  }

  // 5. ACCOUNTANT gets read-only stock/valuation view (grant-only).
  const accountant = await prisma.role.findUnique({ where: { tenantId_code: { tenantId, code: "ACCOUNTANT" } } });
  if (accountant) await grantMissing(prisma, accountant.id, ACCOUNTANT_INVENTORY_CODES);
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
