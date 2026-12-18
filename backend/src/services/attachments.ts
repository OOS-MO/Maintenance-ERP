// ============================================================
// Attachment service (PART 02 + PART 03): links uploaded files to
// master-data and operational entities through the polymorphic
// Attachment table.
//
// Trade-off documented in PART02_PRE_IMPLEMENTATION_REVIEW.md §4:
// a single polymorphic table instead of near-identical per-entity
// tables. Entity existence + tenant ownership are validated here;
// the FK to StoredFile keeps file integrity. PART 03 adds the
// `category` column (before/during/after photos, reports...).
// ============================================================
import type { FastifyInstance } from "fastify";
import { AppError } from "../plugins/errors.js";

export const ATTACHABLE: Record<
  string,
  {
    /** Prisma delegate used to verify entity existence + tenant */
    model:
      | "customer"
      | "property"
      | "technician"
      | "serviceRequest"
      | "inspection"
      | "workOrder"
      | "workExecution"
      | "workCompletion"
      // PART 04 - commercial entities
      | "quotation"
      | "inspectionFee"
      | "service"
      // PART 06 - finance entities
      | "customerInvoice"
      | "customerReceipt"
      | "payment"
      | "supplierBill"
      | "expense"
      | "creditNote"
      | "refund";
    readPermission: string;
    writePermission: string;
    auditModule: string;
    auditEntityType: string;
  }
> = {
  CUSTOMER: { model: "customer", readPermission: "customers.read", writePermission: "customers.update", auditModule: "customers", auditEntityType: "Customer" },
  PROPERTY: { model: "property", readPermission: "properties.read", writePermission: "properties.update", auditModule: "properties", auditEntityType: "Property" },
  TECHNICIAN: { model: "technician", readPermission: "technicians.read", writePermission: "technicians.update", auditModule: "technicians", auditEntityType: "Technician" },
  // PART 03 - operational entities (PART 03 §11)
  SERVICE_REQUEST: { model: "serviceRequest", readPermission: "service_requests.view", writePermission: "service_requests.update", auditModule: "service_requests", auditEntityType: "ServiceRequest" },
  INSPECTION: { model: "inspection", readPermission: "inspections.view", writePermission: "inspections.update", auditModule: "inspections", auditEntityType: "Inspection" },
  WORK_ORDER: { model: "workOrder", readPermission: "work_orders.view", writePermission: "work_orders.update", auditModule: "work_orders", auditEntityType: "WorkOrder" },
  EXECUTION: { model: "workExecution", readPermission: "execution.view", writePermission: "execution.update", auditModule: "execution", auditEntityType: "WorkExecution" },
  COMPLETION: { model: "workCompletion", readPermission: "work_orders.view", writePermission: "execution.complete", auditModule: "execution", auditEntityType: "WorkCompletion" },
  // PART 04 - commercial entities (§8)
  QUOTATION: { model: "quotation", readPermission: "quotations.view", writePermission: "quotations.update", auditModule: "quotations", auditEntityType: "Quotation" },
  QUOTATION_DECISION: { model: "quotation", readPermission: "quotations.view", writePermission: "quotations.customer_decision.record", auditModule: "quotations", auditEntityType: "QuotationDecision" },
  INSPECTION_FEE: { model: "inspectionFee", readPermission: "inspection_fees.view", writePermission: "inspection_fees.record_collection", auditModule: "inspection_fees", auditEntityType: "InspectionFee" },
  PRICE_LIST: { model: "service", readPermission: "pricing.view", writePermission: "pricing.manage", auditModule: "pricing", auditEntityType: "ServicePriceList" },
  // PART 06 - finance entities (attach while DRAFT/OPEN only, enforced by the finance modules)
  INVOICE: { model: "customerInvoice", readPermission: "invoices.view", writePermission: "invoices.update", auditModule: "finance", auditEntityType: "CustomerInvoice" },
  RECEIPT: { model: "customerReceipt", readPermission: "receipts.view", writePermission: "receipts.create", auditModule: "finance", auditEntityType: "CustomerReceipt" },
  PAYMENT: { model: "payment", readPermission: "payments.view", writePermission: "payments.create", auditModule: "finance", auditEntityType: "Payment" },
  SUPPLIER_BILL: { model: "supplierBill", readPermission: "supplier_bills.view", writePermission: "supplier_bills.update", auditModule: "finance", auditEntityType: "SupplierBill" },
  EXPENSE: { model: "expense", readPermission: "expenses.view", writePermission: "expenses.update", auditModule: "finance", auditEntityType: "Expense" },
  CREDIT_NOTE: { model: "creditNote", readPermission: "credit_notes.create", writePermission: "credit_notes.create", auditModule: "finance", auditEntityType: "CreditNote" },
  REFUND: { model: "refund", readPermission: "refunds.create", writePermission: "refunds.create", auditModule: "finance", auditEntityType: "Refund" },
};

export type AttachableKey = keyof typeof ATTACHABLE;

export function attachableOf(entityType: string): (typeof ATTACHABLE)[AttachableKey] {
  const conf = ATTACHABLE[entityType];
  if (!conf) throw new AppError(400, "UNKNOWN_ENTITY_TYPE", `Attachments are not supported for entity type ${entityType}`);
  return conf;
}

/** Verify the entity exists within the caller's tenant; returns the row. */
export async function assertEntityExists(app: FastifyInstance, conf: (typeof ATTACHABLE)[AttachableKey], tenantId: string, entityId: string) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const row = await (app.prisma[conf.model] as any).findFirst({ where: { id: entityId, tenantId } });
  if (!row) throw new AppError(404, "NOT_FOUND", "The linked entity does not exist in this tenant");
  return row;
}

export async function assertFileInTenant(app: FastifyInstance, tenantId: string, fileId: string) {
  const file = await app.prisma.storedFile.findFirst({ where: { id: fileId, tenantId } });
  if (!file) throw new AppError(404, "NOT_FOUND", "File not found");
  return file;
}
