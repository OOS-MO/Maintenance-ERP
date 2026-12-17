-- CreateEnum
CREATE TYPE "ServicePriceType" AS ENUM ('FIXED', 'RANGE', 'ON_INSPECTION', 'NOT_PRICED');

-- CreateEnum
CREATE TYPE "ServicePriceStatus" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "PricingRuleType" AS ENUM ('PRIORITY_SURCHARGE', 'TIME_WINDOW_SURCHARGE', 'CATEGORY_MULTIPLIER', 'CUSTOMER_SURCHARGE');

-- CreateEnum
CREATE TYPE "PricingRuleStatus" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "PricingAdjustmentType" AS ENUM ('PERCENT', 'FIXED');

-- CreateEnum
CREATE TYPE "PricingAppliesTo" AS ENUM ('SERVICE_TOTAL', 'PARTS', 'LINE');

-- CreateEnum
CREATE TYPE "PricingStacking" AS ENUM ('SUM', 'MAX');

-- CreateEnum
CREATE TYPE "InspectionFeeStatus" AS ENUM ('PENDING', 'COLLECTED', 'DEDUCTED', 'WAIVED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "FeeCollector" AS ENUM ('COMPANY', 'TECHNICIAN');

-- CreateEnum
CREATE TYPE "QuotationStatus" AS ENUM ('DRAFT', 'PENDING_INTERNAL_APPROVAL', 'READY_TO_SEND', 'SENT', 'CUSTOMER_APPROVED', 'CUSTOMER_REJECTED', 'EXPIRED', 'CANCELLED', 'SUPERSEDED', 'CONVERTED_TO_WORK_ORDER');

-- CreateEnum
CREATE TYPE "QuotationLineType" AS ENUM ('SERVICE', 'LABOR', 'PART', 'INSPECTION_FEE', 'SURCHARGE', 'DISCOUNT', 'OTHER');

-- CreateEnum
CREATE TYPE "DecisionChannel" AS ENUM ('PHONE', 'WHATSAPP', 'EMAIL', 'SMS', 'IN_PERSON', 'OTHER');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AttachmentCategory" ADD VALUE 'CUSTOMER_APPROVAL';
ALTER TYPE "AttachmentCategory" ADD VALUE 'SUPPLIER_INVOICE';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AttachmentEntityType" ADD VALUE 'QUOTATION';
ALTER TYPE "AttachmentEntityType" ADD VALUE 'QUOTATION_DECISION';
ALTER TYPE "AttachmentEntityType" ADD VALUE 'INSPECTION_FEE';
ALTER TYPE "AttachmentEntityType" ADD VALUE 'PRICE_LIST';

-- AlterTable
ALTER TABLE "WorkOrder" ADD COLUMN     "executedWithoutApproval" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "executedWithoutApprovalReason" TEXT,
ADD COLUMN     "quotationId" TEXT,
ADD COLUMN     "supplementalRequired" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "ServicePrice" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "serviceId" TEXT NOT NULL,
    "priceType" "ServicePriceType" NOT NULL,
    "basePrice" DECIMAL(14,2),
    "minPrice" DECIMAL(14,2),
    "maxPrice" DECIMAL(14,2),
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "warrantyDays" INTEGER,
    "includesVat" BOOLEAN NOT NULL DEFAULT false,
    "notes" TEXT,
    "status" "ServicePriceStatus" NOT NULL DEFAULT 'ACTIVE',
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveTo" TIMESTAMP(3),
    "createdBy" TEXT,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ServicePrice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PricingRule" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "nameAr" TEXT,
    "type" "PricingRuleType" NOT NULL,
    "condition" JSONB,
    "adjustmentType" "PricingAdjustmentType" NOT NULL DEFAULT 'PERCENT',
    "value" DECIMAL(14,2) NOT NULL,
    "appliesTo" "PricingAppliesTo" NOT NULL DEFAULT 'SERVICE_TOTAL',
    "stacking" "PricingStacking" NOT NULL DEFAULT 'SUM',
    "capPercent" DECIMAL(5,2),
    "status" "PricingRuleStatus" NOT NULL DEFAULT 'ACTIVE',
    "effectiveFrom" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "effectiveTo" TIMESTAMP(3),
    "createdBy" TEXT,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PricingRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InspectionFee" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "feeNumber" TEXT NOT NULL,
    "serviceRequestId" TEXT,
    "inspectionId" TEXT,
    "workOrderId" TEXT,
    "customerId" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "serviceId" TEXT,
    "amount" DECIMAL(14,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "status" "InspectionFeeStatus" NOT NULL DEFAULT 'PENDING',
    "collectedBy" "FeeCollector",
    "technicianId" TEXT,
    "collectionReference" TEXT,
    "collectedAt" TIMESTAMP(3),
    "deductedInQuotationId" TEXT,
    "waivedReason" TEXT,
    "waivedBy" TEXT,
    "notes" TEXT,
    "createdBy" TEXT,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InspectionFee_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Quotation" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "quotationNumber" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "supersedesId" TEXT,
    "serviceRequestId" TEXT,
    "inspectionFeeId" TEXT,
    "customerId" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "unit" TEXT,
    "categoryId" TEXT NOT NULL,
    "serviceId" TEXT,
    "workOrderId" TEXT,
    "addendumOfWorkOrderId" TEXT,
    "priority" "RequestPriority" NOT NULL DEFAULT 'NORMAL',
    "scheduledFor" TIMESTAMP(3),
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "exchangeRate" DECIMAL(18,8),
    "grandTotalBase" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "status" "QuotationStatus" NOT NULL DEFAULT 'DRAFT',
    "validUntil" TIMESTAMP(3) NOT NULL,
    "sentAt" TIMESTAMP(3),
    "decisionChannel" "DecisionChannel",
    "decisionContactName" TEXT,
    "decisionReason" TEXT,
    "decisionEvidenceFileId" TEXT,
    "decisionRecordedBy" TEXT,
    "customerDecisionAt" TIMESTAMP(3),
    "notesInternal" TEXT,
    "notesCustomer" TEXT,
    "terms" TEXT,
    "warrantyDays" INTEGER,
    "subtotal" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "surchargeTotal" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "partsTotal" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "inspectionFeeTotal" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "discountTotal" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "taxTotal" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "grandTotal" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "internalApprovalRequired" BOOLEAN NOT NULL DEFAULT false,
    "internalApprovedBy" TEXT,
    "internalApprovedAt" TIMESTAMP(3),
    "createdBy" TEXT,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "Quotation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QuotationLine" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "quotationId" TEXT NOT NULL,
    "lineType" "QuotationLineType" NOT NULL,
    "serviceId" TEXT,
    "inventoryItemId" TEXT,
    "inspectionFeeId" TEXT,
    "description" TEXT NOT NULL,
    "quantity" DECIMAL(12,3) NOT NULL DEFAULT 1,
    "unitPrice" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "lineTotal" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "priceSnapshot" JSONB,
    "supplierId" TEXT,
    "supplierInvoiceFileId" TEXT,
    "internalCost" DECIMAL(14,2),
    "taxRate" DECIMAL(5,2),
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "QuotationLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QuotationEvent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "quotationId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "userId" TEXT,
    "notes" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "QuotationEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ServicePrice_tenantId_serviceId_status_idx" ON "ServicePrice"("tenantId", "serviceId", "status");

-- CreateIndex
CREATE INDEX "ServicePrice_tenantId_status_idx" ON "ServicePrice"("tenantId", "status");

-- CreateIndex
CREATE INDEX "ServicePrice_serviceId_idx" ON "ServicePrice"("serviceId");

-- CreateIndex
CREATE INDEX "PricingRule_tenantId_status_idx" ON "PricingRule"("tenantId", "status");

-- CreateIndex
CREATE INDEX "PricingRule_tenantId_type_idx" ON "PricingRule"("tenantId", "type");

-- CreateIndex
CREATE UNIQUE INDEX "PricingRule_tenantId_code_key" ON "PricingRule"("tenantId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "InspectionFee_deductedInQuotationId_key" ON "InspectionFee"("deductedInQuotationId");

-- CreateIndex
CREATE INDEX "InspectionFee_tenantId_status_idx" ON "InspectionFee"("tenantId", "status");

-- CreateIndex
CREATE INDEX "InspectionFee_tenantId_customerId_idx" ON "InspectionFee"("tenantId", "customerId");

-- CreateIndex
CREATE INDEX "InspectionFee_tenantId_serviceRequestId_idx" ON "InspectionFee"("tenantId", "serviceRequestId");

-- CreateIndex
CREATE INDEX "InspectionFee_tenantId_workOrderId_idx" ON "InspectionFee"("tenantId", "workOrderId");

-- CreateIndex
CREATE INDEX "InspectionFee_tenantId_categoryId_idx" ON "InspectionFee"("tenantId", "categoryId");

-- CreateIndex
CREATE INDEX "InspectionFee_inspectionId_idx" ON "InspectionFee"("inspectionId");

-- CreateIndex
CREATE INDEX "InspectionFee_technicianId_idx" ON "InspectionFee"("technicianId");

-- CreateIndex
CREATE INDEX "InspectionFee_deductedInQuotationId_idx" ON "InspectionFee"("deductedInQuotationId");

-- CreateIndex
CREATE UNIQUE INDEX "InspectionFee_tenantId_feeNumber_key" ON "InspectionFee"("tenantId", "feeNumber");

-- CreateIndex
CREATE UNIQUE INDEX "Quotation_inspectionFeeId_key" ON "Quotation"("inspectionFeeId");

-- CreateIndex
CREATE INDEX "Quotation_tenantId_status_idx" ON "Quotation"("tenantId", "status");

-- CreateIndex
CREATE INDEX "Quotation_tenantId_customerId_idx" ON "Quotation"("tenantId", "customerId");

-- CreateIndex
CREATE INDEX "Quotation_tenantId_serviceRequestId_idx" ON "Quotation"("tenantId", "serviceRequestId");

-- CreateIndex
CREATE INDEX "Quotation_tenantId_workOrderId_idx" ON "Quotation"("tenantId", "workOrderId");

-- CreateIndex
CREATE INDEX "Quotation_tenantId_validUntil_idx" ON "Quotation"("tenantId", "validUntil");

-- CreateIndex
CREATE INDEX "Quotation_tenantId_categoryId_idx" ON "Quotation"("tenantId", "categoryId");

-- CreateIndex
CREATE INDEX "Quotation_tenantId_createdAt_idx" ON "Quotation"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "Quotation_workOrderId_idx" ON "Quotation"("workOrderId");

-- CreateIndex
CREATE INDEX "Quotation_addendumOfWorkOrderId_idx" ON "Quotation"("addendumOfWorkOrderId");

-- CreateIndex
CREATE INDEX "Quotation_supersedesId_idx" ON "Quotation"("supersedesId");

-- CreateIndex
CREATE INDEX "Quotation_tenantId_quotationNumber_idx" ON "Quotation"("tenantId", "quotationNumber");

-- CreateIndex
CREATE UNIQUE INDEX "Quotation_tenantId_quotationNumber_revision_key" ON "Quotation"("tenantId", "quotationNumber", "revision");

-- CreateIndex
CREATE INDEX "QuotationLine_tenantId_quotationId_idx" ON "QuotationLine"("tenantId", "quotationId");

-- CreateIndex
CREATE INDEX "QuotationLine_quotationId_sortOrder_idx" ON "QuotationLine"("quotationId", "sortOrder");

-- CreateIndex
CREATE INDEX "QuotationLine_serviceId_idx" ON "QuotationLine"("serviceId");

-- CreateIndex
CREATE INDEX "QuotationLine_inventoryItemId_idx" ON "QuotationLine"("inventoryItemId");

-- CreateIndex
CREATE INDEX "QuotationLine_inspectionFeeId_idx" ON "QuotationLine"("inspectionFeeId");

-- CreateIndex
CREATE INDEX "QuotationEvent_tenantId_quotationId_idx" ON "QuotationEvent"("tenantId", "quotationId");

-- CreateIndex
CREATE INDEX "QuotationEvent_tenantId_createdAt_idx" ON "QuotationEvent"("tenantId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "WorkOrder_quotationId_key" ON "WorkOrder"("quotationId");

-- CreateIndex
CREATE INDEX "WorkOrder_quotationId_idx" ON "WorkOrder"("quotationId");

-- CreateIndex
CREATE INDEX "WorkOrder_executedWithoutApproval_idx" ON "WorkOrder"("executedWithoutApproval");

-- AddForeignKey
ALTER TABLE "WorkOrder" ADD CONSTRAINT "WorkOrder_quotationId_fkey" FOREIGN KEY ("quotationId") REFERENCES "Quotation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServicePrice" ADD CONSTRAINT "ServicePrice_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServicePrice" ADD CONSTRAINT "ServicePrice_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "Service"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PricingRule" ADD CONSTRAINT "PricingRule_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InspectionFee" ADD CONSTRAINT "InspectionFee_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InspectionFee" ADD CONSTRAINT "InspectionFee_serviceRequestId_fkey" FOREIGN KEY ("serviceRequestId") REFERENCES "ServiceRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InspectionFee" ADD CONSTRAINT "InspectionFee_inspectionId_fkey" FOREIGN KEY ("inspectionId") REFERENCES "Inspection"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InspectionFee" ADD CONSTRAINT "InspectionFee_workOrderId_fkey" FOREIGN KEY ("workOrderId") REFERENCES "WorkOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InspectionFee" ADD CONSTRAINT "InspectionFee_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InspectionFee" ADD CONSTRAINT "InspectionFee_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InspectionFee" ADD CONSTRAINT "InspectionFee_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "ServiceCategory"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InspectionFee" ADD CONSTRAINT "InspectionFee_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "Service"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InspectionFee" ADD CONSTRAINT "InspectionFee_technicianId_fkey" FOREIGN KEY ("technicianId") REFERENCES "Technician"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InspectionFee" ADD CONSTRAINT "InspectionFee_deductedInQuotationId_fkey" FOREIGN KEY ("deductedInQuotationId") REFERENCES "Quotation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quotation" ADD CONSTRAINT "Quotation_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quotation" ADD CONSTRAINT "Quotation_supersedesId_fkey" FOREIGN KEY ("supersedesId") REFERENCES "Quotation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quotation" ADD CONSTRAINT "Quotation_serviceRequestId_fkey" FOREIGN KEY ("serviceRequestId") REFERENCES "ServiceRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quotation" ADD CONSTRAINT "Quotation_inspectionFeeId_fkey" FOREIGN KEY ("inspectionFeeId") REFERENCES "InspectionFee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quotation" ADD CONSTRAINT "Quotation_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quotation" ADD CONSTRAINT "Quotation_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quotation" ADD CONSTRAINT "Quotation_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "ServiceCategory"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quotation" ADD CONSTRAINT "Quotation_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "Service"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quotation" ADD CONSTRAINT "Quotation_workOrderId_fkey" FOREIGN KEY ("workOrderId") REFERENCES "WorkOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quotation" ADD CONSTRAINT "Quotation_addendumOfWorkOrderId_fkey" FOREIGN KEY ("addendumOfWorkOrderId") REFERENCES "WorkOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quotation" ADD CONSTRAINT "Quotation_decisionEvidenceFileId_fkey" FOREIGN KEY ("decisionEvidenceFileId") REFERENCES "StoredFile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quotation" ADD CONSTRAINT "Quotation_decisionRecordedBy_fkey" FOREIGN KEY ("decisionRecordedBy") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quotation" ADD CONSTRAINT "Quotation_internalApprovedBy_fkey" FOREIGN KEY ("internalApprovedBy") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuotationLine" ADD CONSTRAINT "QuotationLine_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuotationLine" ADD CONSTRAINT "QuotationLine_quotationId_fkey" FOREIGN KEY ("quotationId") REFERENCES "Quotation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuotationLine" ADD CONSTRAINT "QuotationLine_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "Service"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuotationLine" ADD CONSTRAINT "QuotationLine_inventoryItemId_fkey" FOREIGN KEY ("inventoryItemId") REFERENCES "InventoryItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuotationLine" ADD CONSTRAINT "QuotationLine_inspectionFeeId_fkey" FOREIGN KEY ("inspectionFeeId") REFERENCES "InspectionFee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuotationLine" ADD CONSTRAINT "QuotationLine_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuotationLine" ADD CONSTRAINT "QuotationLine_supplierInvoiceFileId_fkey" FOREIGN KEY ("supplierInvoiceFileId") REFERENCES "StoredFile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuotationEvent" ADD CONSTRAINT "QuotationEvent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuotationEvent" ADD CONSTRAINT "QuotationEvent_quotationId_fkey" FOREIGN KEY ("quotationId") REFERENCES "Quotation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuotationEvent" ADD CONSTRAINT "QuotationEvent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ============================================================
-- PART 04 - hand-written defense-in-depth constraints (documented in
-- PART04_PRE_IMPLEMENTATION_REVIEW.md §4 and INSPECTION_FEES.md):
-- "one active fee per inspection" at the DATABASE level: at most one
-- PENDING/COLLECTED fee row per inspection. (The service layer also
-- enforces this under a transaction-scoped advisory lock.)
-- ============================================================
CREATE UNIQUE INDEX "InspectionFee_one_active_per_inspection"
  ON "InspectionFee"("inspectionId")
  WHERE "inspectionId" IS NOT NULL AND "status" IN ('PENDING', 'COLLECTED');
