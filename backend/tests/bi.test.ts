// ============================================================
// PART 11 - BI dashboards: numbers against known fixtures across
// operations, finance, inventory and technician performance, CSV
// exports, RBAC (bi.view / BI_VIEWER) and cross-tenant isolation.
// All fixtures are inserted directly with known dates/amounts so the
// assertions are exact.
// ============================================================
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { Prisma } from "@prisma/client";
import { makeApp, auth } from "./helpers.js";
import { createInventoryWorld, type InventoryWorld } from "./inventory-helpers.js";
import { login } from "./helpers.js";
import { makeQuotation } from "./finance-helpers.js";
import bcrypt from "bcryptjs";

let app: FastifyInstance;
let iw: InventoryWorld;
let biToken: string; // only bi.view (BI_VIEWER-style)
const j = (r: { json: () => unknown }): any => r.json();

const FROM = "2026-12-01T00:00:00.000Z";
const TO = "2026-12-31T23:59:59.999Z";
const qs = `from=${FROM.slice(0, 10)}&to=${TO.slice(0, 10)}`;

async function mkWorkOrder(n: number, data: Partial<{ status: string; priority: string; primaryTechnicianId: string; plannedCompletionDate: Date; actualCompletionDate: Date; createdAt: Date }>) {
  return app.prisma.workOrder.create({
    data: {
      tenantId: iw.tenantId,
      workOrderNumber: `WO-BI-${String(n).padStart(3, "0")}`,
      customerId: iw.customerId,
      propertyId: iw.propertyId,
      categoryId: iw.categoryId,
      workOrderType: "CORRECTIVE_MAINTENANCE",
      jobDescription: `BI fixture ${n}`,
      status: (data.status ?? "SCHEDULED") as never,
      priority: (data.priority ?? "NORMAL") as never,
      primaryTechnicianId: data.primaryTechnicianId ?? null,
      plannedCompletionDate: data.plannedCompletionDate ?? null,
      actualCompletionDate: data.actualCompletionDate ?? null,
      createdAt: data.createdAt ?? new Date(FROM),
      ...(data.primaryTechnicianId ? { primaryTechnicianId: data.primaryTechnicianId } : {}),
    } as never,
  });
}

beforeAll(async () => {
  app = await makeApp();
  iw = await createInventoryWorld(app);

  // ---- operations fixtures ----
  const tech = iw.technicianId;
  const wo1 = await mkWorkOrder(1, { status: "IN_PROGRESS", priority: "HIGH", primaryTechnicianId: tech, plannedCompletionDate: new Date("2026-12-05"), createdAt: new Date("2026-12-02") }); // overdue
  const wo2 = await mkWorkOrder(2, { status: "COMPLETED", priority: "NORMAL", primaryTechnicianId: tech, actualCompletionDate: new Date("2026-12-10"), createdAt: new Date("2026-12-03") });
  await mkWorkOrder(3, { status: "SCHEDULED", priority: "URGENT", plannedCompletionDate: new Date("2027-01-30"), createdAt: new Date("2026-12-04") }); // not overdue
  void wo1;

  // ---- technician performance fixtures ----
  await app.prisma.workOrderLabour.createMany({
    data: [
      { tenantId: iw.tenantId, workOrderId: wo2.id, technicianId: tech, workDate: new Date("2026-12-08"), hours: new Prisma.Decimal(2), hourlyRate: new Prisma.Decimal(50), amount: new Prisma.Decimal(100) },
      { tenantId: iw.tenantId, workOrderId: wo2.id, technicianId: tech, workDate: new Date("2026-12-09"), hours: new Prisma.Decimal(3), hourlyRate: new Prisma.Decimal(40), amount: new Prisma.Decimal(120) },
    ],
  });
  await app.prisma.stockIssue.createMany({
    data: [
      { tenantId: iw.tenantId, issueNumber: "ISS-BI-1", warehouseId: iw.warehouseId, issueType: "TECHNICIAN", technicianId: tech, issueDate: new Date("2026-12-11"), status: "POSTED", costTotal: new Prisma.Decimal(75) },
      { tenantId: iw.tenantId, issueNumber: "ISS-BI-2", warehouseId: iw.warehouseId, issueType: "WORK_ORDER", workOrderId: wo2.id, issueDate: new Date("2026-12-12"), status: "POSTED", costTotal: new Prisma.Decimal(125) },
      // outside the period: ignored
      { tenantId: iw.tenantId, issueNumber: "ISS-BI-3", warehouseId: iw.warehouseId, issueType: "TECHNICIAN", technicianId: tech, issueDate: new Date("2027-06-01"), status: "POSTED", costTotal: new Prisma.Decimal(999) },
      // draft: ignored (not posted)
      { tenantId: iw.tenantId, issueNumber: "ISS-BI-4", warehouseId: iw.warehouseId, issueType: "TECHNICIAN", technicianId: tech, issueDate: new Date("2026-12-12"), status: "DRAFT", costTotal: new Prisma.Decimal(999) },
    ] as never[],
  });

  // ---- finance fixtures ----
  const quote1 = await makeQuotation(app, iw);
  const quote2 = await makeQuotation(app, iw);
  const inv = await app.prisma.customerInvoice.create({
    data: {
      tenantId: iw.tenantId,
      invoiceNumber: "INV-BI-1",
      customerId: iw.customerId,
      propertyId: iw.propertyId,
      quotationId: quote1.id,
      quotationNumber: quote1.quotationNumber,
      revision: 1,
      exchangeRate: new Prisma.Decimal(1),
      status: "ISSUED",
      currency: "EGP",
      issueDate: new Date("2026-12-10"),
      dueDate: new Date("2026-12-24"),
      workOrderId: wo2.id,
      subtotal: new Prisma.Decimal(1000),
      taxTotal: new Prisma.Decimal(140),
      grandTotal: new Prisma.Decimal(1140),
      lines: {
        create: [
          { tenantId: iw.tenantId, lineType: "SERVICE", description: "Repair", quantity: new Prisma.Decimal(1), unitPrice: new Prisma.Decimal(1000), lineTotal: new Prisma.Decimal(1000), sortOrder: 1 },
          { tenantId: iw.tenantId, lineType: "SERVICE", description: "Info only", isInformational: true, quantity: new Prisma.Decimal(1), unitPrice: new Prisma.Decimal(999), lineTotal: new Prisma.Decimal(999), sortOrder: 2 },
        ],
      },
    } as never,
  });
  void inv;
  await app.prisma.customerInvoice.create({
    data: { tenantId: iw.tenantId, invoiceNumber: "INV-BI-2", customerId: iw.customerId, propertyId: iw.propertyId, quotationId: quote2.id, quotationNumber: quote2.quotationNumber, revision: 1, exchangeRate: new Prisma.Decimal(1), status: "DRAFT", currency: "EGP", subtotal: new Prisma.Decimal(500), taxTotal: new Prisma.Decimal(70), grandTotal: new Prisma.Decimal(570) } as never,
  });
  await app.prisma.customerReceipt.createMany({
    data: [
      { tenantId: iw.tenantId, receiptNumber: "RCP-BI-1", customerId: iw.customerId, collectedBy: "COMPANY", method: "CASH", status: "POSTED", amount: new Prisma.Decimal(300), currency: "EGP", exchangeRate: new Prisma.Decimal(1), receiptDate: new Date("2026-12-15") } as never,
      { tenantId: iw.tenantId, receiptNumber: "RCP-BI-2", customerId: iw.customerId, collectedBy: "COMPANY", method: "CASH", status: "DRAFT", amount: new Prisma.Decimal(999), currency: "EGP", exchangeRate: new Prisma.Decimal(1), receiptDate: new Date("2026-12-15") } as never,
    ],
  });
  await app.prisma.payment.createMany({
    data: [
      { tenantId: iw.tenantId, paymentNumber: "PAY-BI-1", payeeType: "SUPPLIER", supplierId: iw.supplierId, status: "POSTED", amount: new Prisma.Decimal(80), currency: "EGP", exchangeRate: new Prisma.Decimal(1), method: "CASH", paymentDate: new Date("2026-12-16") } as never,
      { tenantId: iw.tenantId, paymentNumber: "PAY-BI-2", payeeType: "SUPPLIER", supplierId: iw.supplierId, status: "DRAFT", amount: new Prisma.Decimal(999), currency: "EGP", exchangeRate: new Prisma.Decimal(1), method: "CASH", paymentDate: new Date("2026-12-16") } as never,
    ],
  });
  const day = (s: string) => new Date(s);
  const today = new Date();
  const shift = (d: number) => new Date(day(today.toISOString().slice(0, 10)).getTime() + d * 86400000);
  await app.prisma.customerOpenItem.createMany({
    data: [
      { tenantId: iw.tenantId, customerId: iw.customerId, originType: "INVOICE", originId: "x1", originNumber: "INV-BI-1", dueDate: shift(10), originalAmount: new Prisma.Decimal(500), openAmount: new Prisma.Decimal(500), currency: "EGP", status: "OPEN" }, // CURRENT
      { tenantId: iw.tenantId, customerId: iw.customerId, originType: "INVOICE", originId: "x2", originNumber: "INV-BI-2", dueDate: shift(-10), originalAmount: new Prisma.Decimal(200), openAmount: new Prisma.Decimal(200), currency: "EGP", status: "OPEN" }, // 1-30
      { tenantId: iw.tenantId, customerId: iw.customerId, originType: "INVOICE", originId: "x3", originNumber: "INV-BI-3", dueDate: shift(-50), originalAmount: new Prisma.Decimal(100), openAmount: new Prisma.Decimal(100), currency: "EGP", status: "OPEN" }, // 31-60
      { tenantId: iw.tenantId, customerId: iw.customerId, originType: "INVOICE", originId: "x4", originNumber: "INV-BI-4", dueDate: shift(-10), originalAmount: new Prisma.Decimal(999), openAmount: new Prisma.Decimal(0), currency: "EGP", status: "SETTLED" }, // excluded
    ] as never[],
  });
  await app.prisma.supplierOpenItem.createMany({
    data: [
      { tenantId: iw.tenantId, supplierId: iw.supplierId, originType: "SUPPLIER_BILL", originId: "y1", originNumber: "BILL-BI-1", dueDate: shift(-100), originalAmount: new Prisma.Decimal(400), openAmount: new Prisma.Decimal(400), currency: "EGP", status: "OPEN" }, // 90+
    ] as never[],
  });

  // ---- inventory fixtures ----
  const r = j(await app.inject({ method: "POST", url: "/api/inventory/receipts", headers: auth(iw.invToken), payload: { warehouseId: iw.warehouseId, receiptDate: "2026-12-05", lines: [{ itemId: iw.itemA.id, quantity: "10", unitCost: "100" }] } }));
  expect((await app.inject({ method: "POST", url: `/api/inventory/receipts/${r.id}/post`, headers: auth(iw.invToken), payload: {} })).statusCode).toBe(200);
  const issue = j(await app.inject({ method: "POST", url: "/api/inventory/issues", headers: auth(iw.invToken), payload: { warehouseId: iw.warehouseId, issueType: "TECHNICIAN", technicianId: tech, issueDate: "2026-12-13", lines: [{ itemId: iw.itemA.id, quantity: "8" }] } }));
  expect((await app.inject({ method: "POST", url: `/api/inventory/issues/${issue.id}/post`, headers: auth(iw.invToken), payload: {} })).statusCode).toBe(200);

  // ---- a BI_VIEWER-style user (bi.view only) ----
  const biRole = await app.prisma.role.create({ data: { tenantId: iw.tenantId, code: "BI_ONLY", name: "BI only" } });
  const perm = await app.prisma.permission.findUniqueOrThrow({ where: { code: "bi.view" } });
  await app.prisma.rolePermission.create({ data: { roleId: biRole.id, permissionId: perm.id } });
  const email = `${iw.world.tenantSlug}-bi@test.local`;
  await app.prisma.user.create({ data: { tenantId: iw.tenantId, email, passwordHash: await bcrypt.hash("BiWorld@123!", 10), fullName: "BI Viewer", roles: { create: [{ roleId: biRole.id }] } } });
  biToken = (await login(app, email, "BiWorld@123!")).accessToken;
});
afterAll(async () => { await app.close(); });

describe("operations dashboard", () => {
  it("aggregates jobs by status, priority, completions and SLA overdue", async () => {
    const d = j(await app.inject({ method: "GET", url: `/api/bi/operations?${qs}`, headers: auth(biToken) }));
    const byStatus = Object.fromEntries(d.jobsByStatus.map((r: { status: string; count: number }) => [r.status, r.count]));
    expect(byStatus).toEqual({ IN_PROGRESS: 1, COMPLETED: 1, SCHEDULED: 1 });
    const byPriority = Object.fromEntries(d.jobsByPriority.map((r: { priority: string; count: number }) => [r.priority, r.count]));
    expect(byPriority).toEqual({ HIGH: 1, NORMAL: 1, URGENT: 1 });
    expect(d.completedInPeriod).toBe(1);
    expect(d.overdue.count).toBe(1); // WO-BI-001 only
    expect(d.overdue.items[0].workOrderNumber).toBe("WO-BI-001");
    expect(d.overdue.items[0].daysOverdue).toBeGreaterThan(0);
    // priority filter narrows the aggregation
    const high = j(await app.inject({ method: "GET", url: `/api/bi/operations?${qs}&priority=HIGH`, headers: auth(biToken) }));
    expect(high.jobsByStatus).toEqual([{ status: "IN_PROGRESS", count: 1 }]);
  });
});

describe("finance dashboard", () => {
  it("computes revenue, cash and AR/AP ageing from posted data only", async () => {
    const d = j(await app.inject({ method: "GET", url: `/api/bi/finance?${qs}`, headers: auth(biToken) }));
    expect(d.revenue).toBe("1000.00"); // informational line + DRAFT invoice excluded
    expect(d.cashIn).toBe("300.00"); // draft receipt excluded
    expect(d.cashOut).toBe("80.00"); // draft payment excluded
    expect(d.arAgeing).toEqual({ CURRENT: "500.00", "1-30": "200.00", "31-60": "100.00", "61-90": "0.00", "90+": "0.00" });
    expect(d.arOpenTotal).toBe("800.00"); // settled item excluded
    expect(d.apAgeing["90+"]).toBe("400.00");
    expect(d.apOpenTotal).toBe("400.00");
  });
});

describe("inventory dashboard", () => {
  it("reports stock value, low stock and issue volume", async () => {
    const d = j(await app.inject({ method: "GET", url: `/api/bi/inventory?${qs}`, headers: auth(biToken) }));
    expect(d.stockValue).toBe("200.00"); // 10 @ 100 less 8 issued at avg 100
    expect(d.byWarehouse).toEqual([{ warehouse: "MAIN", value: "200.00" }]);
    expect(d.lowStock).toHaveLength(1); // item A: 2 left, reorder level 5
    expect(d.lowStock[0]).toMatchObject({ itemCode: "ITM-A", warehouse: "MAIN", quantity: "2" });
    expect(d.issueVolume.count).toBe(1);
    expect(d.issueVolume.value).toBe("800.00");
    expect(d.issueVolume.byDocumentType).toEqual([{ documentType: "STOCK_ISSUE", value: "800.00" }]);
  });
});

describe("technician dashboard", () => {
  it("aggregates jobs, hours, labour, parts cost and revenue per technician", async () => {
    const d = j(await app.inject({ method: "GET", url: `/api/bi/technicians?${qs}`, headers: auth(biToken) }));
    const row = d.items.find((i: { technicianId: string }) => i.technicianId === iw.technicianId);
    expect(row).toBeTruthy();
    expect(row.jobsCompleted).toBe(1);
    expect(row.hours).toBe("5.00");
    expect(row.labourCost).toBe("220.00");
    expect(row.partsCost).toBe("1000.00"); // 75 direct fixture + 800 real posted TECHNICIAN issue + 125 via the primary work order
    expect(row.revenue).toBe("1000.00");
    expect(d.totals.jobsCompleted).toBe(1);
    expect(d.totals.partsCost).toBe("1000.00");
  });
});

describe("CSV exports", () => {
  it("returns the same numbers as CSV attachments", async () => {
    const ops = await app.inject({ method: "GET", url: `/api/bi/operations/export?${qs}`, headers: auth(biToken) });
    expect(ops.statusCode).toBe(200);
    expect(ops.headers["content-type"]).toContain("text/csv");
    expect(ops.body).toContain("IN_PROGRESS,1");
    expect(ops.body).toContain("Completed in period,1");
    const fin = await app.inject({ method: "GET", url: `/api/bi/finance/export?${qs}`, headers: auth(biToken) });
    expect(fin.body).toContain("1000.00");
    expect(fin.body).toContain("AR 1-30,200.00");
    const inv = await app.inject({ method: "GET", url: `/api/bi/inventory/export?${qs}`, headers: auth(biToken) });
    expect(inv.body).toContain("200.00");
    expect(inv.body).toContain("ITM-A");
    const tech = await app.inject({ method: "GET", url: `/api/bi/technicians/export?${qs}`, headers: auth(biToken) });
    expect(tech.body).toContain("220.00");
    expect(tech.body).toContain("TOTAL");
  });
});

describe("RBAC and tenant isolation", () => {
  it("requires bi.view; other permissions do not grant access", async () => {
    // full inventory access but no bi.view -> 403
    expect((await app.inject({ method: "GET", url: `/api/bi/operations?${qs}`, headers: auth(iw.invToken) })).statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url: `/api/bi/finance?${qs}`, headers: auth(iw.invViewer) })).statusCode).toBe(403);
  });

  it("another tenant's BI viewer sees none of this tenant's data", async () => {
    const other = await createInventoryWorld(app);
    // a BI viewer inside the other tenant
    const otherRole = await app.prisma.role.create({ data: { tenantId: other.tenantId, code: "BI_ONLY", name: "BI only" } });
    const perm = await app.prisma.permission.findUniqueOrThrow({ where: { code: "bi.view" } });
    await app.prisma.rolePermission.create({ data: { roleId: otherRole.id, permissionId: perm.id } });
    const email = `${other.world.tenantSlug}-bi2@test.local`;
    await app.prisma.user.create({ data: { tenantId: other.tenantId, email, passwordHash: await bcrypt.hash("BiWorld@123!", 10), fullName: "Other BI Viewer", roles: { create: [{ roleId: otherRole.id }] } } });
    const otherBi = (await login(app, email, "BiWorld@123!")).accessToken;

    const otherFin = j(await app.inject({ method: "GET", url: `/api/bi/finance?${qs}`, headers: auth(otherBi) }));
    expect(otherFin.revenue).toBe("0.00");
    expect(otherFin.cashIn).toBe("0.00");
    expect(otherFin.arOpenTotal).toBe("0.00");
    const otherOps = j(await app.inject({ method: "GET", url: `/api/bi/operations?${qs}`, headers: auth(otherBi) }));
    expect(otherOps.jobsByStatus).toEqual([]);
    expect(otherOps.overdue.count).toBe(0);
    const otherTech = j(await app.inject({ method: "GET", url: `/api/bi/technicians?${qs}`, headers: auth(otherBi) }));
    expect(otherTech.totals.revenue).toBe("0.00");

    // our numbers are unchanged by the second world's existence
    const fin = j(await app.inject({ method: "GET", url: `/api/bi/finance?${qs}`, headers: auth(biToken) }));
    expect(fin.revenue).toBe("1000.00");
  });
});
