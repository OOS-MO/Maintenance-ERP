// ============================================================
// PART 08 - Work-order costing: labour CRUD + validation, parts cost
// from posted stock issues, totals and margin, revenue from issued
// invoice lines, report date-range filters + CSV, RBAC, cross-tenant.
// ============================================================
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import bcrypt from "bcryptjs";
import { makeApp, auth, login } from "./helpers.js";
import { d2 } from "./finance-helpers.js";
import { createInventoryWorld, type InventoryWorld } from "./inventory-helpers.js";
import { invalidatePermissionsFor } from "../src/plugins/auth.js";

let app: FastifyInstance;
let iw: InventoryWorld;
let opsFull: string; // work_orders.view + update
let opsViewer: string; // work_orders.view only
const j = (r: { json: () => unknown }): any => r.json();

async function mkUser(label: string, codes: string[]): Promise<string> {
  const role = await app.prisma.role.create({ data: { tenantId: iw.tenantId, code: `COSTING_${label}`, name: `Costing ${label}` } });
  const perms = await app.prisma.permission.findMany({ where: { code: { in: codes } } });
  await app.prisma.rolePermission.createMany({ data: perms.map((p) => ({ roleId: role.id, permissionId: p.id })) });
  const email = `${iw.world.tenantSlug}-costing-${label}@test.local`;
  await app.prisma.user.create({ data: { tenantId: iw.tenantId, email, passwordHash: await bcrypt.hash("Costing@123!", 10), fullName: `Costing ${label}`, roles: { create: [{ roleId: role.id }] } } });
  return (await login(app, email, "Costing@123!")).accessToken;
}

let woSeq = 0;
async function mkWorkOrder(status = "IN_PROGRESS") {
  woSeq++;
  return app.prisma.workOrder.create({
    data: {
      tenantId: iw.tenantId,
      workOrderNumber: `WO-CST-${String(woSeq).padStart(3, "0")}`,
      customerId: iw.customerId,
      propertyId: iw.propertyId,
      categoryId: iw.categoryId,
      workOrderType: "CORRECTIVE_MAINTENANCE",
      jobDescription: "Pump repair",
      priority: "NORMAL",
      status: status as never,
    },
  });
}

let woCrud: { id: string };
let woCost: { id: string };
let woOutside: { id: string };
let postedIssueId: string;

beforeAll(async () => {
  app = await makeApp();
  iw = await createInventoryWorld(app);
  opsFull = await mkUser("full", ["work_orders.view", "work_orders.update"]);
  opsViewer = await mkUser("viewer", ["work_orders.view"]);
  invalidatePermissionsFor();
  woCrud = await mkWorkOrder();
  woCost = await mkWorkOrder();
  woOutside = await mkWorkOrder();
});
afterAll(async () => { await app.close(); });

describe("labour CRUD and validation", () => {
  it("requires an explicit hourly rate while labour.defaultHourlyRate is 0 (seeded default)", async () => {
    const noRate = await app.inject({ method: "POST", url: `/api/work-orders/${woCrud.id}/labour`, headers: auth(opsFull), payload: { technicianId: iw.technicianId, date: "2026-12-22", hours: "2" } });
    expect(noRate.statusCode).toBe(400);
    expect(j(noRate).error.code).toBe("HOURLY_RATE_REQUIRED");
    const zeroRate = await app.inject({ method: "POST", url: `/api/work-orders/${woCrud.id}/labour`, headers: auth(opsFull), payload: { technicianId: iw.technicianId, date: "2026-12-22", hours: "2", hourlyRate: "0" } });
    expect(zeroRate.statusCode).toBe(400);
    expect(j(zeroRate).error.code).toBe("HOURLY_RATE_REQUIRED");
  });

  it("uses the labour.defaultHourlyRate setting when no rate is supplied", async () => {
    const put = await app.inject({ method: "PUT", url: "/api/settings/labour", headers: auth(iw.invToken), payload: { defaultHourlyRate: "75.00" } });
    expect(put.statusCode).toBe(200);
    expect(j(put).defaultHourlyRate).toBe("75.00");
    const created = await app.inject({ method: "POST", url: `/api/work-orders/${woCrud.id}/labour`, headers: auth(opsFull), payload: { technicianId: iw.technicianId, date: "2026-12-22", hours: "2", notes: "Pump disassembly" } });
    expect(created.statusCode).toBe(201);
    const row = j(created);
    expect(row.hourlyRate).toBe("75");
    expect(d2(row.amount)).toBe("150.00");
    expect(row.workOrderId).toBe(woCrud.id);
  });

  it("validates hours, technician, work order and rejects invalid references", async () => {
    const zeroHours = await app.inject({ method: "POST", url: `/api/work-orders/${woCrud.id}/labour`, headers: auth(opsFull), payload: { technicianId: iw.technicianId, date: "2026-12-22", hours: "0", hourlyRate: "50" } });
    expect(zeroHours.statusCode).toBe(400);
    expect(j(zeroHours).error.code).toBe("INVALID_HOURS");
    const badTech = await app.inject({ method: "POST", url: `/api/work-orders/${woCrud.id}/labour`, headers: auth(opsFull), payload: { technicianId: "nope", date: "2026-12-22", hours: "1", hourlyRate: "50" } });
    expect(badTech.statusCode).toBe(400);
    expect(j(badTech).error.code).toBe("INVALID_REFERENCE");
    const inactiveTech = await app.prisma.technician.update({ where: { id: iw.technicianId }, data: { status: "INACTIVE" } });
    const inactive = await app.inject({ method: "POST", url: `/api/work-orders/${woCrud.id}/labour`, headers: auth(opsFull), payload: { technicianId: inactiveTech.id, date: "2026-12-22", hours: "1", hourlyRate: "50" } });
    expect(inactive.statusCode).toBe(409);
    expect(j(inactive).error.code).toBe("TECHNICIAN_INACTIVE");
    await app.prisma.technician.update({ where: { id: iw.technicianId }, data: { status: "ACTIVE" } });
    const unknownWo = await app.inject({ method: "POST", url: "/api/work-orders/nope/labour", headers: auth(opsFull), payload: { technicianId: iw.technicianId, date: "2026-12-22", hours: "1", hourlyRate: "50" } });
    expect(unknownWo.statusCode).toBe(404);
    const cancelled = await mkWorkOrder("CANCELLED");
    const cancelledWo = await app.inject({ method: "POST", url: `/api/work-orders/${cancelled.id}/labour`, headers: auth(opsFull), payload: { technicianId: iw.technicianId, date: "2026-12-22", hours: "1", hourlyRate: "50" } });
    expect(cancelledWo.statusCode).toBe(409);
    expect(j(cancelledWo).error.code).toBe("INVALID_STATE");
  });

  it("updates, lists and deletes entries (amount recomputed)", async () => {
    const list0 = j(await app.inject({ method: "GET", url: `/api/work-orders/${woCrud.id}/labour`, headers: auth(opsViewer) }));
    expect(list0.total).toBe(1);
    expect(list0.items[0].technician.fullName).toBeTruthy();
    const entryId = list0.items[0].id;
    const patched = await app.inject({ method: "PATCH", url: `/api/work-orders/${woCrud.id}/labour/${entryId}`, headers: auth(opsFull), payload: { hours: "3.5", hourlyRate: "40.50" } });
    expect(patched.statusCode).toBe(200);
    expect(d2(j(patched).amount)).toBe("141.75"); // 3.5 x 40.50, rounded 2dp
    const badEntry = await app.inject({ method: "PATCH", url: `/api/work-orders/${woCost.id}/labour/${entryId}`, headers: auth(opsFull), payload: { hours: "1" } });
    expect(badEntry.statusCode).toBe(404); // entry of another work order
    const del = await app.inject({ method: "DELETE", url: `/api/work-orders/${woCrud.id}/labour/${entryId}`, headers: auth(opsFull), payload: {} });
    expect(del.statusCode).toBe(200);
    expect(j(await app.inject({ method: "GET", url: `/api/work-orders/${woCrud.id}/labour`, headers: auth(opsFull) })).total).toBe(0);
  });
});

describe("work-order cost summary", () => {
  it("counts parts from POSTED stock issues only, labour from entries, revenue from ISSUED invoices", async () => {
    // stock in 10 @ 50, then issue 4 to the work order (cost 200)
    const rec = await app.inject({ method: "POST", url: "/api/inventory/receipts", headers: auth(iw.invToken), payload: { warehouseId: iw.warehouseId, receiptDate: "2026-12-12", lines: [{ itemId: iw.itemA.id, quantity: "10", unitCost: "50" }] } });
    expect(rec.statusCode).toBe(201);
    expect((await app.inject({ method: "POST", url: `/api/inventory/receipts/${j(rec).id}/post`, headers: auth(iw.invToken), payload: {} })).statusCode).toBe(200);
    const issue = await app.inject({
      method: "POST",
      url: "/api/inventory/issues",
      headers: auth(iw.invToken),
      payload: { warehouseId: iw.warehouseId, issueType: "WORK_ORDER", workOrderId: woCost.id, issueDate: "2026-12-13", lines: [{ itemId: iw.itemA.id, quantity: "4" }] },
    });
    expect(issue.statusCode).toBe(201);
    postedIssueId = j(issue).id;
    expect((await app.inject({ method: "POST", url: `/api/inventory/issues/${postedIssueId}/post`, headers: auth(iw.invToken), payload: {} })).statusCode).toBe(200);
    // a DRAFT issue must not count
    const draft = await app.inject({
      method: "POST",
      url: "/api/inventory/issues",
      headers: auth(iw.invToken),
      payload: { warehouseId: iw.warehouseId, issueType: "WORK_ORDER", workOrderId: woCost.id, issueDate: "2026-12-13", lines: [{ itemId: iw.itemA.id, quantity: "2" }] },
    });
    expect(draft.statusCode).toBe(201);
    // labour: 2h @ 75 (from the setting) = 150
    const labour = await app.inject({ method: "POST", url: `/api/work-orders/${woCost.id}/labour`, headers: auth(opsFull), payload: { technicianId: iw.technicianId, date: "2026-12-14", hours: "2" } });
    expect(labour.statusCode).toBe(201);
    const cost = j(await app.inject({ method: "GET", url: `/api/work-orders/${woCost.id}/cost`, headers: auth(opsViewer) }));
    expect(d2(cost.partsCost)).toBe("200.00");
    expect(d2(cost.labourCost)).toBe("150.00");
    expect(d2(cost.totalCost)).toBe("350.00");
    expect(cost.revenue).toBeNull();
    expect(cost.margin).toBeNull();
    expect(cost.partsIssues).toHaveLength(1);
  });

  it("computes revenue and margin from issued invoice lines (informational lines excluded)", async () => {
    // a DRAFT invoice must not count as revenue
    await app.prisma.customerInvoice.create({
      data: { tenantId: iw.tenantId, invoiceNumber: "INV-DRAFT", quotationId: "q-draft", quotationNumber: "Q-DRAFT", revision: 1, workOrderId: woCost.id, customerId: iw.customerId, propertyId: iw.propertyId, currency: "EGP", exchangeRate: 1, subtotal: 500, taxTotal: 0, grandTotal: 500, status: "DRAFT" as never, lines: { create: [{ tenantId: iw.tenantId, lineType: "SERVICE" as never, description: "Draft line", lineTotal: 500 }] } },
    });
    let cost = j(await app.inject({ method: "GET", url: `/api/work-orders/${woCost.id}/cost`, headers: auth(opsViewer) }));
    expect(cost.revenue).toBeNull();
    // an issued invoice counts (informational line excluded)
    await app.prisma.customerInvoice.create({
      data: {
        tenantId: iw.tenantId, invoiceNumber: "INV-ISSUED", quotationId: "q-issued", quotationNumber: "Q-ISSUED", revision: 1, workOrderId: woCost.id,
        customerId: iw.customerId, propertyId: iw.propertyId, currency: "EGP", exchangeRate: 1, subtotal: 1000, taxTotal: 140, grandTotal: 1140,
        status: "ISSUED" as never, issueDate: new Date("2026-12-15"),
        lines: { create: [
          { tenantId: iw.tenantId, lineType: "SERVICE" as never, description: "Repair", lineTotal: 1000 },
          { tenantId: iw.tenantId, lineType: "OTHER" as never, description: "Reference only", lineTotal: 777, isInformational: true },
        ] },
      },
    });
    cost = j(await app.inject({ method: "GET", url: `/api/work-orders/${woCost.id}/cost`, headers: auth(opsViewer) }));
    expect(d2(cost.revenue)).toBe("1000.00"); // net line total, VAT excluded
    expect(d2(cost.margin)).toBe("650.00"); // 1000 - (200 parts + 150 labour)
    expect(cost.invoices).toHaveLength(1);
  });

  it("drops the parts cost when the issue is reversed (non-reversed issues only)", async () => {
    const rev = await app.inject({ method: "POST", url: `/api/inventory/issues/${postedIssueId}/reverse`, headers: auth(iw.invToken), payload: { reason: "parts returned to store" } });
    expect(rev.statusCode).toBe(200);
    const cost = j(await app.inject({ method: "GET", url: `/api/work-orders/${woCost.id}/cost`, headers: auth(opsViewer) }));
    expect(d2(cost.partsCost)).toBe("0.00");
    expect(d2(cost.totalCost)).toBe("150.00");
    expect(d2(cost.margin)).toBe("850.00");
  });
});

describe("work-order costing report", () => {
  it("filters by the activity date range and totals per work order", async () => {
    // activity outside the period (2026-12-25) on a third work order
    const outside = await app.inject({ method: "POST", url: `/api/work-orders/${woOutside.id}/labour`, headers: auth(opsFull), payload: { technicianId: iw.technicianId, date: "2026-12-25", hours: "8", hourlyRate: "30" } });
    expect(outside.statusCode).toBe(201);
    const range = "from=2026-12-10&to=2026-12-20";
    const rep = j(await app.inject({ method: "GET", url: `/api/reports/work-order-costing?${range}`, headers: auth(opsViewer) }));
    expect(rep.items.map((i: any) => i.workOrderId)).toEqual([woCost.id]); // woCrud labour deleted, woOutside dated 12-25
    const row = rep.items[0];
    expect(d2(row.partsCost)).toBe("0.00");
    expect(d2(row.labourCost)).toBe("150.00");
    expect(d2(row.totalCost)).toBe("150.00");
    expect(d2(row.revenue)).toBe("1000.00");
    expect(d2(row.margin)).toBe("850.00");
    expect(d2(rep.totals.partsCost)).toBe("0.00");
    expect(d2(rep.totals.labourCost)).toBe("150.00");
    expect(d2(rep.totals.revenue)).toBe("1000.00");
    // a wider range includes the outside work order (labour 8h x 30 = 240)
    const wide = j(await app.inject({ method: "GET", url: "/api/reports/work-order-costing?from=2026-12-01&to=2026-12-31", headers: auth(opsViewer) }));
    expect(wide.items).toHaveLength(2);
    const outsideRow = wide.items.find((i: any) => i.workOrderId === woOutside.id);
    expect(d2(outsideRow.labourCost)).toBe("240.00");
    expect(outsideRow.revenue).toBeNull();
    expect(outsideRow.margin).toBeNull();
    // range validation
    const bad = await app.inject({ method: "GET", url: "/api/reports/work-order-costing?from=2026-12-20&to=2026-12-10", headers: auth(opsViewer) });
    expect(bad.statusCode).toBe(400);
    expect(j(bad).error.code).toBe("INVALID_RANGE");
  });

  it("exports CSV (header + rows + total)", async () => {
    const csv = await app.inject({ method: "GET", url: "/api/reports/work-order-costing?from=2026-12-01&to=2026-12-31&format=csv", headers: auth(opsViewer) });
    expect(csv.statusCode).toBe(200);
    expect(csv.headers["content-type"]).toContain("text/csv");
    const lines = String(csv.body).trim().split("\n");
    expect(lines[0]).toBe("Work order,Status,Customer,Property,Parts cost,Labour cost,Total cost,Revenue,Margin");
    expect(lines.some((l) => l.includes(",240,"))).toBe(true);
    expect(lines[lines.length - 1]).toContain("TOTAL");
  });
});

describe("RBAC and tenant isolation", () => {
  it("view-only users cannot write labour; unauthenticated users and other tenants are rejected", async () => {
    const body = { technicianId: iw.technicianId, date: "2026-12-18", hours: "1", hourlyRate: "50" };
    expect((await app.inject({ method: "GET", url: `/api/work-orders/${woCrud.id}/labour`, headers: auth(opsViewer) })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: `/api/work-orders/${woCrud.id}/labour`, headers: auth(opsViewer), payload: body })).statusCode).toBe(403);
    // users without work_orders.view cannot read cost or the report
    expect((await app.inject({ method: "GET", url: `/api/work-orders/${woCrud.id}/cost`, headers: auth(iw.invViewer) })).statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url: "/api/reports/work-order-costing?from=2026-12-01&to=2026-12-31", headers: auth(iw.invViewer) })).statusCode).toBe(403);
    // cross-tenant: another world sees neither the work order nor the report rows
    const other = await createInventoryWorld(app);
    const otherFull = await mkOtherFull(other);
    const ownList = await app.inject({ method: "GET", url: `/api/work-orders/${woCost.id}/labour`, headers: auth(otherFull) });
    expect(ownList.statusCode).toBe(404); // other tenant's work order is invisible
    expect((await app.inject({ method: "GET", url: `/api/work-orders/${woCost.id}/cost`, headers: auth(otherFull) })).statusCode).toBe(404);
    const labourId = (await app.prisma.workOrderLabour.findFirstOrThrow({ where: { tenantId: iw.tenantId, workOrderId: woCost.id } })).id;
    expect((await app.inject({ method: "PATCH", url: `/api/work-orders/${woCost.id}/labour/${labourId}`, headers: auth(otherFull), payload: { hours: "9" } })).statusCode).toBe(404);
    const otherReport = j(await app.inject({ method: "GET", url: "/api/reports/work-order-costing?from=2026-12-01&to=2026-12-31", headers: auth(otherFull) }));
    expect(otherReport.items).toHaveLength(0);
  });
});

async function mkOtherFull(other: InventoryWorld): Promise<string> {
  const role = await app.prisma.role.create({ data: { tenantId: other.tenantId, code: "COSTING_OTHER_FULL", name: "Costing other full" } });
  const perms = await app.prisma.permission.findMany({ where: { code: { in: ["work_orders.view", "work_orders.update"] } } });
  await app.prisma.rolePermission.createMany({ data: perms.map((p) => ({ roleId: role.id, permissionId: p.id })) });
  const email = `${other.world.tenantSlug}-costing-other@test.local`;
  await app.prisma.user.create({ data: { tenantId: other.tenantId, email, passwordHash: await bcrypt.hash("Costing@123!", 10), fullName: "Costing Other", roles: { create: [{ roleId: role.id }] } } });
  return (await login(app, email, "Costing@123!")).accessToken;
}
