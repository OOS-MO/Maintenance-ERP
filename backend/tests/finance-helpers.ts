// ============================================================
// PART 06 - isolated finance test worlds.
//
// Each finance test file gets its own tenant (via createAccountingWorld)
// plus the PART 06 finance seed (permissions are global rows created by
// the main seed; roles/settings/sequences/rules are per tenant).
// ============================================================
import type { FastifyInstance } from "fastify";
import bcrypt from "bcryptjs";
import { Prisma } from "@prisma/client";
import { createAccountingWorld, worldMasterData, type AccountingWorld } from "./accounting-helpers.js";
import { seedFinance, FINANCE_PERMISSIONS } from "../src/finance-seed.js";
import { login, auth } from "./helpers.js";

export interface FinanceWorld {
  world: AccountingWorld;
  tenantId: string;
  token: string; // full finance access (creator)
  token2: string; // second full-access user (approver - four eyes)
  tokenViewer: string; // only *.view + settings.read
  tokenOfficer: string; // create/issue/post, NO approvals, overrides or reversals
  customerId: string;
  propertyId: string;
  categoryId: string;
  technicianId: string;
  supplierId: string;
}

async function grantAll(app: FastifyInstance, tenantId: string, roleId: string, codes: string[]) {
  const perms = await app.prisma.permission.findMany({ where: { code: { in: codes } } });
  const have = new Set((await app.prisma.rolePermission.findMany({ where: { roleId }, select: { permissionId: true } })).map((r) => r.permissionId));
  const missing = perms.filter((p) => !have.has(p.id));
  if (missing.length) await app.prisma.rolePermission.createMany({ data: missing.map((p) => ({ roleId, permissionId: p.id })) });
}

export async function createFinanceWorld(app: FastifyInstance): Promise<FinanceWorld> {
  const world = await createAccountingWorld(app);
  await seedFinance(app.prisma, world.tenantId);
  const role = await app.prisma.role.findFirstOrThrow({ where: { tenantId: world.tenantId, code: "ACC_SUPER" } });
  await grantAll(app, world.tenantId, role.id, FINANCE_PERMISSIONS.map((p) => p.code));

  const mkUser = async (label: string) => {
    const email = `${world.tenantSlug}-${label}@test.local`;
    const password = "FinWorld@123!";
    await app.prisma.user.create({
      data: { tenantId: world.tenantId, email, passwordHash: await bcrypt.hash(password, 10), fullName: `Finance ${label}`, roles: { create: [{ roleId: role.id }] } },
    });
    return (await login(app, email, password)).accessToken;
  };
  const viewerRole = await app.prisma.role.create({ data: { tenantId: world.tenantId, code: "FIN_VIEWER", name: "Finance viewer" } });
  await grantAll(app, world.tenantId, viewerRole.id, ["invoices.view", "receipts.view", "payments.view", "supplier_bills.view", "expenses.view", "settings.read", "customers.read", "properties.read", "accounting.ledger.view"]);
  const viewerEmail = `${world.tenantSlug}-viewer@test.local`;
  await app.prisma.user.create({
    data: { tenantId: world.tenantId, email: viewerEmail, passwordHash: await bcrypt.hash("FinViewer@123!", 10), fullName: "Finance Viewer", roles: { create: [{ roleId: viewerRole.id }] } },
  });

  const token = (await login(app, world.email, world.password)).accessToken;
  const officerRole = await app.prisma.role.create({ data: { tenantId: world.tenantId, code: "FIN_OFFICER", name: "Finance officer" } });
  await grantAll(app, world.tenantId, officerRole.id, ["invoices.view", "invoices.create", "invoices.update", "invoices.issue", "invoices.print", "receipts.view", "receipts.create", "receipts.post", "settings.read", "customers.read"]);
  const officerEmail = `${world.tenantSlug}-officer@test.local`;
  await app.prisma.user.create({
    data: { tenantId: world.tenantId, email: officerEmail, passwordHash: await bcrypt.hash("FinOfficer@123!", 10), fullName: "Finance Officer", roles: { create: [{ roleId: officerRole.id }] } },
  });
  const md = await worldMasterData(app, world);
  const supplier = await app.prisma.supplier.create({
    data: { tenantId: world.tenantId, code: "SUP-00001", name: "Acme Plumbing Supply", supplierType: "SPARE_PARTS" as never, paymentTerms: "NET_30" },
  });
  // fiscal year so postings can happen
  const fy = await app.inject({ method: "POST", url: "/api/accounting/fiscal-years", headers: auth(token), payload: { year: 2026 } });
  if (fy.statusCode !== 201 && fy.json().error?.code !== "FISCAL_YEAR_EXISTS") throw new Error(`fiscal year: ${fy.body}`);
  return {
    world,
    tenantId: world.tenantId,
    token,
    token2: await mkUser("approver"),
    tokenViewer: (await login(app, viewerEmail, "FinViewer@123!")).accessToken,
    tokenOfficer: (await login(app, officerEmail, "FinOfficer@123!")).accessToken,
    customerId: md.customer.id,
    propertyId: md.property.id,
    categoryId: md.category.id,
    technicianId: md.technician.id,
    supplierId: supplier.id,
  };
}

let qn = 0;
/** Insert an approved quotation with one SERVICE line (net 1000, VAT 14%, total 1140). */
export async function makeQuotation(
  app: FastifyInstance,
  fw: Pick<FinanceWorld, "tenantId" | "customerId" | "propertyId" | "categoryId">,
  opts: { status?: "CUSTOMER_APPROVED" | "SENT" | "DRAFT"; net?: string; taxRate?: string | null } = {},
) {
  const net = new Prisma.Decimal(opts.net ?? "1000");
  const rate = opts.taxRate === undefined ? "14" : opts.taxRate;
  const tax = rate === null ? new Prisma.Decimal(0) : net.mul(new Prisma.Decimal(rate)).div(100).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
  qn++;
  return app.prisma.quotation.create({
    data: {
      tenantId: fw.tenantId,
      quotationNumber: `QTN-${String(qn).padStart(4, "0")}`,
      revision: 1,
      customerId: fw.customerId,
      propertyId: fw.propertyId,
      categoryId: fw.categoryId,
      currency: "EGP",
      status: (opts.status ?? "CUSTOMER_APPROVED") as never,
      validUntil: new Date("2027-12-31"),
      subtotal: net,
      taxTotal: tax,
      grandTotal: net.add(tax),
      lines: { create: [{ tenantId: fw.tenantId, lineType: "SERVICE" as never, description: "Fix leaking tap", quantity: new Prisma.Decimal(1), unitPrice: net, lineTotal: net, taxRate: rate === null ? null : new Prisma.Decimal(rate), sortOrder: 1 }] },
    },
  });
}

export type Line = readonly [code: string, debit: string, credit: string];
/** Journal lines of an entry as [accountCode, debit, credit] (2dp strings), sorted by lineNo. */
export async function entryLines(app: FastifyInstance, entryId: string | null | undefined): Promise<Line[]> {
  if (!entryId) throw new Error("entryLines: no journal entry id");
  const lines = await app.prisma.journalLine.findMany({ where: { entryId }, include: { account: true }, orderBy: { lineNo: "asc" } });
  return lines.map((l) => [l.account.code, new Prisma.Decimal(l.debit).toFixed(2), new Prisma.Decimal(l.credit).toFixed(2)] as const);
}

/** Balance (net movement, debit positive) of a GL account for the tenant. */
/** Wire money strings are Decimal.toString() (PART 05 convention) - compare with 2dp. */
export const d2 = (v: unknown) => new Prisma.Decimal(String(v ?? "0")).toFixed(2);
export async function accountNet(app: FastifyInstance, tenantId: string, code: string): Promise<string> {
  const acct = await app.prisma.account.findFirstOrThrow({ where: { tenantId, code } });
  const lines = await app.prisma.journalLine.findMany({ where: { tenantId, accountId: acct.id, entry: { status: { in: ["POSTED", "REVERSED"] } } } });
  let net = new Prisma.Decimal(0);
  for (const l of lines) net = net.add(l.debit).sub(l.credit);
  return net.toFixed(2);
}

let fileN = 0;
/** Create a stored file row (test only - real uploads go through /api/files/upload). */
export async function makeFile(app: FastifyInstance, tenantId: string, userId?: string) {
  fileN++;
  return app.prisma.storedFile.create({
    data: { tenantId, originalName: `receipt-${fileN}.png`, storageKey: `test-fin-${tenantId}-${fileN}-${Date.now()}.png`, url: `/uploads/test-fin-${fileN}.png`, mimeType: "image/png", sizeBytes: 70, uploadedBy: userId ?? null },
  });
}

/** Attach a (new) stored file to a document via the Attachment table. */
export async function attach(app: FastifyInstance, tenantId: string, entityType: "SUPPLIER_BILL" | "EXPENSE" | "INVOICE" | "RECEIPT", entityId: string, category: "PAYMENT_PROOF" | "GENERAL" = "PAYMENT_PROOF") {
  const f = await makeFile(app, tenantId);
  await app.prisma.attachment.create({ data: { tenantId, entityType: entityType as never, entityId, fileId: f.id, category: category as never } });
  return f;
}
