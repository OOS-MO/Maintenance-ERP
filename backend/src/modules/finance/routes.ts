// ============================================================
// PART 06 - Finance routes index (/api/finance/*)
// ============================================================
import type { FastifyInstance } from "fastify";
import invoiceRoutes from "./invoices.js";
import receiptRoutes from "./receipts.js";
import paymentRoutes from "./payments.js";
import billRoutes from "./bills.js";
import adjustmentRoutes from "./adjustments.js";
import financeReportRoutes from "./reports.js";

export default async function financeRoutes(app: FastifyInstance) {
  await app.register(invoiceRoutes, { prefix: "" });
  await app.register(receiptRoutes, { prefix: "" });
  await app.register(paymentRoutes, { prefix: "" });
  await app.register(billRoutes, { prefix: "" });
  await app.register(adjustmentRoutes, { prefix: "" });
  await app.register(financeReportRoutes, { prefix: "" });
}
