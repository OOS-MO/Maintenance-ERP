// ============================================================
// PART 06 - Module A: Customer invoices
//
//  GET    /api/finance/invoices                 list (status/customer/date)
//  GET    /api/finance/invoices/:id             detail (lines, links)
//  GET    /api/finance/invoices/:id/print       sanitized print view (no internal cost)
//  GET    /api/finance/invoices/by-quotation/:id invoice for a quotation (or null)
//  POST   /api/finance/invoices                 create DRAFT from an approved quotation
//  PATCH  /api/finance/invoices/:id             edit DRAFT (due date, notes, override total)
//  POST   /api/finance/invoices/:id/approve     approve (four-eyes) when required
//  POST   /api/finance/invoices/:id/issue       ISSUED -> posts AR (PART 05 engine)
//  POST   /api/finance/invoices/:id/void        void (no receipts) -> reversal
// Rules (docs/INVOICES.md, docs/FINANCE_RULES.md):
//  * totals come from the quotation snapshot; overrides need the
//    invoices.override_amount permission + a reason
//  * one invoice per quotation (revision) - DB unique
//  * posted documents are immutable; corrections = credit note / void
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../../plugins/errors.js";
import { writeAudit, requestMeta } from "../../services/audit.js";
import { listQuerySchema, buildOrderBy, pageWindow, parseBody } from "../../services/list-query.js";
import { getFinanceSettings, getModuleSettings } from "../../services/settings.js";
import { allocateDocumentNumber } from "../../services/numbering.js";
import { D, roundMoney } from "../commercial/money.js";
import { lockTenantKey } from "../commercial/shared.js";
import { ZCURRENCY, ZDATE, ZMONEY, addDays, lockTenantKey as lockKey, money, notFound, postFinance, rateFor, requireReason, requireState, reverseFinance, toWire } from "./common.js";
import { notifyEvent } from "../notifications/queue.js";

const createSchema = z.object({
  quotationId: z.string().min(1),
  workOrderId: z.string().min(1).optional(),
  dueDate: ZDATE.optional(),
  notes: z.string().trim().max(2000).optional(),
  internalNotes: z.string().trim().max(2000).optional(),
});
const patchSchema = z.object({
  dueDate: ZDATE.nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
  internalNotes: z.string().trim().max(2000).nullable().optional(),
  /** override the quotation snapshot total (invoices.override_amount + reason) */
  totalOverride: ZMONEY.optional(),
  overrideReason: z.string().trim().max(500).optional(),
});
const issueSchema = z.object({ issueDate: ZDATE.optional(), overrideReason: z.string().trim().max(500).optional() });
const voidSchema = z.object({ reason: z.string().trim().min(3).max(500) });
const rejectSchema = z.object({ reason: z.string().trim().max(500).optional() });

/** Quotation line type -> invoice line type */
const LINE_MAP: Record<string, "SERVICE" | "LABOR" | "PART" | "SURCHARGE" | "DISCOUNT" | "INSPECTION_FEE_DEDUCTION" | "OTHER"> = {
  SERVICE: "SERVICE",
  LABOR: "LABOR",
  PART: "PART",
  SURCHARGE: "SURCHARGE",
  DISCOUNT: "DISCOUNT",
  INSPECTION_FEE: "INSPECTION_FEE_DEDUCTION",
  OTHER: "OTHER",
};

async function loadInvoice(app: FastifyInstance, tenantId: string, id: string) {
  const inv = await app.prisma.customerInvoice.findFirst({
    where: { id, tenantId },
    include: { lines: { orderBy: { sortOrder: "asc" } } },
  });
  if (!inv) notFound("Invoice");
  return inv!;
}

export default async function invoiceRoutes(app: FastifyInstance) {
  const view = { preHandler: [app.requirePermission("invoices.view")] };

  app.get("/invoices", view, async (req) => {
    const q = listQuerySchema
      .extend({ status: z.string().optional(), customerId: z.string().optional(), from: ZDATE.optional(), to: ZDATE.optional(), overdue: z.enum(["true", "false"]).optional() })
      .parse(req.query);
    const tenantId = req.user!.tenantId;
    const where = {
      tenantId,
      ...(q.status ? { status: { in: q.status.split(",") as unknown as never[] } } : {}),
      ...(q.customerId ? { customerId: q.customerId } : {}),
      ...(q.from || q.to ? { issueDate: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) } } : {}),
      ...(q.overdue === "true" ? { balance: { gt: 0 }, dueDate: { lt: new Date() }, status: { in: ["ISSUED", "PARTIALLY_PAID"] } as unknown as never[] } : {}),
    };
    const [total, items] = await Promise.all([
      app.prisma.customerInvoice.count({ where: where as never }),
      app.prisma.customerInvoice.findMany({ where: where as never, orderBy: buildOrderBy(q, { issueDate: "issueDate", invoiceNumber: "invoiceNumber", createdAt: "createdAt", dueDate: "dueDate" }), ...pageWindow(q), include: { lines: false } }),
    ]);
    return { total, page: q.page, limit: q.limit, items: toWire(items) };
  });

  app.get<{ Params: { id: string } }>("/invoices/:id", view, async (req) => {
    const inv = await loadInvoice(app, req.user!.tenantId, req.params.id);
    const [customer, property, quotation, wo, receipts, creditNotes] = await Promise.all([
      app.prisma.customer.findFirst({ where: { id: inv.customerId, tenantId: req.user!.tenantId } }),
      app.prisma.property.findFirst({ where: { id: inv.propertyId, tenantId: req.user!.tenantId } }),
      app.prisma.quotation.findFirst({ where: { id: inv.quotationId, tenantId: req.user!.tenantId }, select: { id: true, quotationNumber: true, revision: true, status: true } }),
      inv.workOrderId ? app.prisma.workOrder.findFirst({ where: { id: inv.workOrderId, tenantId: req.user!.tenantId }, select: { id: true, workOrderNumber: true, status: true } }) : null,
      app.prisma.receiptAllocation.findMany({ where: { tenantId: req.user!.tenantId, invoiceId: inv.id }, include: { receipt: { select: { id: true, receiptNumber: true, status: true, collectedBy: true, receiptDate: true, method: true } } } }),
      app.prisma.creditNote.findMany({ where: { tenantId: req.user!.tenantId, invoiceId: inv.id } }),
    ]);
    return toWire({ ...inv, customer, property, quotation, workOrder: wo, receipts, creditNotes });
  });

  app.get<{ Params: { id: string } }>("/invoices/:id/print", { preHandler: [app.requirePermission("invoices.print")] }, async (req) => {
    const inv = await loadInvoice(app, req.user!.tenantId, req.params.id);
    if (inv.status === "DRAFT") throw new AppError(409, "NOT_ISSUED", "Draft invoices cannot be printed - issue the invoice first");
    const [customer, property, company, branding] = await Promise.all([
      app.prisma.customer.findFirst({ where: { id: inv.customerId, tenantId: req.user!.tenantId } }),
      app.prisma.property.findFirst({ where: { id: inv.propertyId, tenantId: req.user!.tenantId } }),
      getModuleSettings(app, req.user!.tenantId, "company"),
      getModuleSettings(app, req.user!.tenantId, "branding"),
    ]);
    // sanitized: never internal notes, never internal cost
    return toWire({
      invoice: { ...inv, internalNotes: undefined },
      lines: inv.lines.map((l) => ({ lineNo: l.sortOrder, description: l.description, quantity: l.quantity, unitPrice: l.unitPrice, lineTotal: l.lineTotal, taxRate: l.taxRate, lineType: l.lineType, isInformational: l.isInformational })),
      customer: customer ? { name: [customer.firstName, customer.lastName].filter(Boolean).join(" ") || customer.companyName || customer.code, code: customer.code, phone: customer.primaryPhone, email: customer.email, address: customer.address } : null,
      property: property ? { code: property.code, name: property.name, address: property.address } : null,
      company: { name: company.companyName ?? "", legalName: company.legalName ?? "", taxNumber: company.taxNumber ?? "", phone: company.phone ?? "", email: company.email ?? "", address: company.address ?? "" },
      branding: { primaryColor: branding.primaryColor ?? "#1d4ed8" },
    });
  });

  app.get<{ Params: { quotationId: string } }>("/invoices/by-quotation/:quotationId", view, async (req) => {
    const inv = await app.prisma.customerInvoice.findFirst({ where: { tenantId: req.user!.tenantId, quotationId: req.params.quotationId } });
    return inv ? toWire(inv) : null;
  });

  // ---------------- Create from an approved quotation ----------------
  app.post("/invoices", { preHandler: [app.requirePermission("invoices.create")] }, async (req, reply) => {
    const body = parseBody(createSchema, req.body);
    const tenantId = req.user!.tenantId;
    const settings = await getFinanceSettings(app, tenantId);

    const created = await app.prisma.$transaction(async (tx) => {
      await lockTenantKey(tx, `invoice-create:${tenantId}:${body.quotationId}`);
      const q = await tx.quotation.findFirst({ where: { id: body.quotationId, tenantId, deletedAt: null }, include: { lines: { orderBy: { sortOrder: "asc" } } } });
      if (!q) notFound("Quotation");
      requireState(q!.status, ["CUSTOMER_APPROVED", "CONVERTED_TO_WORK_ORDER"], "Quotation");
      // F1: invoice only for a VERIFIED work order (when one exists)
      const converted = await tx.workOrder.findFirst({ where: { tenantId, quotationId: q!.id, deletedAt: null }, select: { id: true } });
      const woId = body.workOrderId ?? converted?.id ?? q!.workOrderId ?? null;
      let wo = null;
      if (woId) {
        wo = await tx.workOrder.findFirst({ where: { id: woId, tenantId, deletedAt: null } });
        if (!wo) notFound("Work order");
        requireState(wo!.status, ["VERIFIED", "CLOSED"], `Work order ${wo!.workOrderNumber}`);
      } else if (q!.status !== "CUSTOMER_APPROVED") {
        throw new AppError(409, "WORK_ORDER_NOT_VERIFIED", "The quotation has no verified work order yet - verify the work before invoicing");
      }
      const existing = await tx.customerInvoice.findFirst({ where: { tenantId, quotationId: q!.id } });
      if (existing) throw new AppError(409, "INVOICE_EXISTS", `Invoice ${existing.invoiceNumber} already exists for this quotation revision (one invoice per revision)`);

      const invoiceNumber = await allocateDocumentNumber(app, tenantId, "INVOICE", new Date(), tx);
      const lines = q!.lines.map((l, i) => {
        const lineType = LINE_MAP[l.lineType] ?? "OTHER";
        const informational = lineType === "INSPECTION_FEE_DEDUCTION";
        const taxRate = l.taxRate === null ? null : new D(l.taxRate);
        const lineTotal = new D(l.lineTotal);
        const taxAmount = taxRate && !informational ? roundMoney(lineTotal.times(taxRate).div(100)) : new D(0);
        return {
          tenantId,
          lineType,
          description: l.description,
          quantity: new D(l.quantity),
          unitPrice: new D(l.unitPrice),
          lineTotal: informational ? new D(0) : lineTotal,
          taxRate,
          taxAmount,
          discountAmount: lineType === "DISCOUNT" ? lineTotal : new D(0),
          isInformational: informational,
          sortOrder: l.sortOrder || i + 1,
          inspectionFeeId: l.inspectionFeeId,
        };
      });
      const approvalRequired = settings.invoices.requireApproval;
      const inv = await tx.customerInvoice.create({
        data: {
          tenantId,
          invoiceNumber,
          status: "DRAFT",
          quotationId: q!.id,
          quotationNumber: q!.quotationNumber,
          revision: q!.revision,
          workOrderId: wo?.id ?? null,
          customerId: q!.customerId,
          propertyId: q!.propertyId,
          categoryId: q!.categoryId,
          currency: q!.currency,
          exchangeRate: q!.exchangeRate ?? new D(1),
          dueDate: body.dueDate ?? null,
          subtotal: q!.subtotal,
          surchargeTotal: q!.surchargeTotal,
          partsTotal: q!.partsTotal,
          discountTotal: q!.discountTotal,
          taxTotal: q!.taxTotal,
          inspectionFeeDeduction: q!.inspectionFeeTotal,
          grandTotal: q!.grandTotal,
          balance: new D(0),
          notes: body.notes ?? q!.notesCustomer ?? null,
          internalNotes: body.internalNotes ?? null,
          approvalRequired,
          createdBy: req.user!.id,
          updatedBy: req.user!.id,
          lines: { create: lines as never },
        },
        include: { lines: true },
      });
      return inv;
    });

    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: "INVOICE_CREATED", entityType: "CustomerInvoice", entityId: created.id, after: { invoiceNumber: created.invoiceNumber, quotationNumber: created.quotationNumber, revision: created.revision, grandTotal: created.grandTotal.toString() }, ...requestMeta(req) });
    reply.status(201);
    return toWire(created);
  });

  // ---------------- Update DRAFT ----------------
  app.patch<{ Params: { id: string } }>("/invoices/:id", { preHandler: [app.requirePermission("invoices.update")] }, async (req) => {
    const body = parseBody(patchSchema, req.body);
    const tenantId = req.user!.tenantId;
    const inv = await app.prisma.customerInvoice.findFirst({ where: { id: req.params.id, tenantId } });
    if (!inv) notFound("Invoice");
    requireState(inv!.status, ["DRAFT"], "Invoice");
    let override = false;
    const data: Record<string, unknown> = { updatedBy: req.user!.id };
    if (body.dueDate !== undefined) data.dueDate = body.dueDate;
    if (body.notes !== undefined) data.notes = body.notes;
    if (body.internalNotes !== undefined) data.internalNotes = body.internalNotes;
    if (body.totalOverride !== undefined) {
      if (!req.user!.permissions.has("invoices.override_amount")) throw new AppError(403, "FORBIDDEN", "Missing permission: invoices.override_amount");
      const reason = requireReason(body.overrideReason, "OVERRIDE_REASON_REQUIRED");
      const t = new D(body.totalOverride);
      if (!t.equals(inv!.grandTotal)) {
        override = true;
        data.grandTotal = t;
        data.internalNotes = `${inv!.internalNotes ? inv!.internalNotes + "\n" : ""}Amount overridden from ${inv!.grandTotal} to ${t}: ${reason}`;
      }
    }
    const updated = await app.prisma.customerInvoice.update({ where: { id: inv!.id }, data: data as never });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: override ? "INVOICE_AMOUNT_OVERRIDDEN" : "INVOICE_UPDATED", entityType: "CustomerInvoice", entityId: inv!.id, before: { grandTotal: inv!.grandTotal.toString(), dueDate: inv!.dueDate }, after: { grandTotal: updated.grandTotal.toString(), dueDate: updated.dueDate }, ...requestMeta(req) });
    return toWire(updated);
  });

  // ---------------- Approve (four-eyes) ----------------
  app.post<{ Params: { id: string } }>("/invoices/:id/approve", { preHandler: [app.requirePermission("invoices.approve")] }, async (req) => {
    const body = parseBody(z.object({ reason: z.string().trim().max(500).optional() }).optional(), req.body ?? {});
    const tenantId = req.user!.tenantId;
    const inv = await app.prisma.customerInvoice.findFirst({ where: { id: req.params.id, tenantId } });
    if (!inv) notFound("Invoice");
    requireState(inv!.status, ["DRAFT", "PENDING_APPROVAL"], "Invoice");
    if (inv!.createdBy === req.user!.id) throw new AppError(409, "FOUR_EYES_VIOLATION", "The creator cannot approve the document they created");
    const updated = await app.prisma.customerInvoice.update({ where: { id: inv!.id }, data: { approvedBy: req.user!.id, approvedAt: new Date(), updatedBy: req.user!.id } });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: "INVOICE_APPROVED", entityType: "CustomerInvoice", entityId: inv!.id, after: { reason: body?.reason ?? null }, ...requestMeta(req) });
    return toWire(updated);
  });

  // ---------------- Issue (posts AR) ----------------
  app.post<{ Params: { id: string } }>("/invoices/:id/issue", { preHandler: [app.requirePermission("invoices.issue")] }, async (req) => {
    const body = parseBody(issueSchema, req.body ?? {});
    const tenantId = req.user!.tenantId;
    const settings = await getFinanceSettings(app, tenantId);
    const result = await app.prisma.$transaction(async (tx) => {
      await lockTenantKey(tx, `invoice:${tenantId}:${req.params.id}`);
      const inv = await tx.customerInvoice.findFirst({ where: { id: req.params.id, tenantId }, include: { lines: true } });
      if (!inv) notFound("Invoice");
      requireState(inv!.status, ["DRAFT", "PENDING_APPROVAL"], "Invoice");
      if (inv!.approvalRequired && !inv!.approvedBy) throw new AppError(409, "APPROVAL_REQUIRED", "This invoice must be approved by another user before issue");
      const issueDate = body.issueDate ?? new Date();
      const dueDate = inv!.dueDate ?? addDays(issueDate, settings.invoices.defaultDueDays);
      const total = new D(inv!.grandTotal);
      if (total.lessThan(0)) throw new AppError(409, "NEGATIVE_TOTAL", "Invoice total is negative - correct the quotation first");
      if (total.isZero()) {
        // zero-charge invoice (waived / fully deducted): no AR, no posting
        const zero = await tx.customerInvoice.update({ where: { id: inv!.id }, data: { status: "PAID", issueDate, dueDate, issuedBy: req.user!.id, issuedAt: new Date(), updatedBy: req.user!.id } });
        return { invoice: zero, posted: null, zeroCharge: true };
      }
      const tax = new D(inv!.taxTotal);
      const rate = await rateFor(tx, tenantId, inv!.currency, issueDate);
      const posted = await postFinance(app, tx, {
        tenantId,
        userId: req.user!.id,
        sourceType: "INVOICE",
        sourceId: inv!.id,
        sourceNumber: inv!.invoiceNumber,
        description: `Invoice ${inv!.invoiceNumber} issued (quotation ${inv!.quotationNumber} rev ${inv!.revision})`,
        entryDate: issueDate,
        currency: inv!.currency,
        rate,
        eventType: "CUSTOMER_INVOICE",
        amounts: { AR: total, REVENUE: total.minus(tax), VAT: tax },
        dims: { customerId: inv!.customerId, propertyId: inv!.propertyId, serviceCategoryId: inv!.categoryId, quotationId: inv!.quotationId },
        idempotencyKey: `CUSTOMER_INVOICE:CustomerInvoice:${inv!.id}:ISSUE`,
        overrideReason: body.overrideReason ?? null,
      });
      await tx.customerOpenItem.upsert({
        where: { tenantId_originType_originId: { tenantId, originType: "CUSTOMER_INVOICE", originId: inv!.id } },
        update: {},
        create: { tenantId, customerId: inv!.customerId, originType: "CUSTOMER_INVOICE", originId: inv!.id, originNumber: inv!.invoiceNumber, dueDate, originalAmount: total, openAmount: total, currency: inv!.currency, status: "OPEN", journalEntryId: posted.entryId },
      });
      const updated = await tx.customerInvoice.update({ where: { id: inv!.id }, data: { status: "ISSUED", issueDate, dueDate, issuedBy: req.user!.id, issuedAt: new Date(), journalEntryId: posted.entryId, balance: total, exchangeRate: rate, updatedBy: req.user!.id } });
      return { invoice: updated, posted, zeroCharge: false };
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: result.zeroCharge ? "INVOICE_ISSUED_ZERO" : "INVOICE_ISSUED", entityType: "CustomerInvoice", entityId: result.invoice.id, after: { invoiceNumber: result.invoice.invoiceNumber, total: result.invoice.grandTotal.toString(), journal: result.posted?.entryNumber ?? null }, ...requestMeta(req) });
    // PART 12: best-effort customer notification (never blocks the issue)
    if (!result.zeroCharge) {
      const customer = await app.prisma.customer.findFirst({ where: { id: result.invoice.customerId, tenantId } });
      await notifyEvent(app, tenantId, {
        code: "INVOICE_ISSUED",
        recipient: { email: customer?.email ?? null },
        payload: {
          invoiceNumber: result.invoice.invoiceNumber,
          customerName: customer?.companyName ?? [customer?.firstName, customer?.lastName].filter(Boolean).join(" "),
          total: result.invoice.grandTotal.toString(),
          currency: result.invoice.currency,
          issueDate: result.invoice.issueDate?.toISOString().slice(0, 10),
          dueDate: result.invoice.dueDate?.toISOString().slice(0, 10),
        },
        sourceType: "INVOICE",
        sourceId: result.invoice.id,
        userId: req.user!.id,
      });
    }
    return toWire({ ...result.invoice, zeroCharge: result.zeroCharge, journalEntryNumber: result.posted?.entryNumber ?? null });
  });

  // ---------------- Void ----------------
  app.post<{ Params: { id: string } }>("/invoices/:id/void", { preHandler: [app.requirePermission("invoices.void")] }, async (req) => {
    const body = parseBody(voidSchema, req.body);
    const tenantId = req.user!.tenantId;
    const updated = await app.prisma.$transaction(async (tx) => {
      await lockTenantKey(tx, `invoice:${tenantId}:${req.params.id}`);
      const inv = await tx.customerInvoice.findFirst({ where: { id: req.params.id, tenantId } });
      if (!inv) notFound("Invoice");
      requireState(inv!.status, ["DRAFT", "PENDING_APPROVAL", "ISSUED", "PARTIALLY_PAID", "PAID", "CREDITED"], "Invoice");
      if (new D(inv!.amountPaid).greaterThan(0) || new D(inv!.creditedTotal).greaterThan(0)) {
        throw new AppError(409, "INVOICE_HAS_ACTIVITY", "An invoice with receipts or credit notes cannot be voided - issue a credit note instead");
      }
      if (inv!.status === "ISSUED") {
        if (inv!.journalEntryId) {
          await reverseFinance(app, tx, { tenantId, userId: req.user!.id, originalId: inv!.journalEntryId, reason: `Invoice ${inv!.invoiceNumber} voided: ${body.reason}`, description: `Reversal of invoice ${inv!.invoiceNumber}` });
        }
        await tx.customerOpenItem.updateMany({ where: { tenantId, originType: "CUSTOMER_INVOICE", originId: inv!.id, status: "OPEN" }, data: { status: "CANCELLED", openAmount: new D(0) } });
      }
      return tx.customerInvoice.update({ where: { id: inv!.id }, data: { status: "VOID", voidedBy: req.user!.id, voidedAt: new Date(), voidReason: body.reason, balance: new D(0), updatedBy: req.user!.id } });
    });
    await writeAudit(app, { tenantId, userId: req.user!.id, module: "finance", action: "INVOICE_VOIDED", entityType: "CustomerInvoice", entityId: updated.id, after: { invoiceNumber: updated.invoiceNumber, reason: body.reason }, ...requestMeta(req) });
    return toWire(updated);
  });
}

export { loadInvoice, lockKey, money, ZCURRENCY, requireState };
