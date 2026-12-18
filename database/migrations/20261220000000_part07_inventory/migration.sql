-- CreateEnum
CREATE TYPE "StockDocStatus" AS ENUM ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'POSTED', 'REVERSED');

-- CreateEnum
CREATE TYPE "StockIssueType" AS ENUM ('WORK_ORDER', 'TECHNICIAN', 'INTERNAL_USE', 'WRITE_OFF');

-- CreateEnum
CREATE TYPE "StockMovementType" AS ENUM ('RECEIPT', 'ISSUE', 'RECEIPT_REVERSAL', 'ISSUE_REVERSAL');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "JournalSourceType" ADD VALUE 'STOCK_RECEIPT';
ALTER TYPE "JournalSourceType" ADD VALUE 'STOCK_ISSUE';

-- CreateTable
CREATE TABLE "StockReceipt" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "receiptNumber" TEXT NOT NULL,
    "status" "StockDocStatus" NOT NULL DEFAULT 'DRAFT',
    "warehouseId" TEXT NOT NULL,
    "supplierId" TEXT,
    "supplierReference" TEXT,
    "creditAccountCode" TEXT,
    "receiptDate" TIMESTAMP(3) NOT NULL,
    "dueDate" TIMESTAMP(3),
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "exchangeRate" DECIMAL(18,8) NOT NULL DEFAULT 1,
    "subtotal" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "taxTotal" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "total" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "amountPaid" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "balance" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "approvalRequired" BOOLEAN NOT NULL DEFAULT false,
    "approvalThreshold" DECIMAL(14,2),
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "postedBy" TEXT,
    "postedAt" TIMESTAMP(3),
    "journalEntryId" TEXT,
    "reversedBy" TEXT,
    "reversedAt" TIMESTAMP(3),
    "reversalReason" TEXT,
    "reversalEntryId" TEXT,
    "notes" TEXT,
    "createdBy" TEXT,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StockReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StockReceiptLine" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "receiptId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "quantity" DECIMAL(14,3) NOT NULL,
    "unitCost" DECIMAL(18,4) NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "taxRate" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "taxAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "StockReceiptLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StockIssue" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "issueNumber" TEXT NOT NULL,
    "status" "StockDocStatus" NOT NULL DEFAULT 'DRAFT',
    "warehouseId" TEXT NOT NULL,
    "issueType" "StockIssueType" NOT NULL,
    "workOrderId" TEXT,
    "technicianId" TEXT,
    "expenseAccountCode" TEXT,
    "reason" TEXT,
    "issueDate" TIMESTAMP(3) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "exchangeRate" DECIMAL(18,8) NOT NULL DEFAULT 1,
    "costTotal" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "approvalRequired" BOOLEAN NOT NULL DEFAULT false,
    "approvalThreshold" DECIMAL(14,2),
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "postedBy" TEXT,
    "postedAt" TIMESTAMP(3),
    "journalEntryId" TEXT,
    "reversedBy" TEXT,
    "reversedAt" TIMESTAMP(3),
    "reversalReason" TEXT,
    "reversalEntryId" TEXT,
    "notes" TEXT,
    "createdBy" TEXT,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StockIssue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StockIssueLine" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "issueId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "quantity" DECIMAL(14,3) NOT NULL,
    "unitCost" DECIMAL(18,6) NOT NULL DEFAULT 0,
    "costAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "StockIssueLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StockBalance" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "quantity" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "value" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "avgCost" DECIMAL(18,6) NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StockBalance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InventoryMovement" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "movementType" "StockMovementType" NOT NULL,
    "documentType" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "documentNumber" TEXT NOT NULL,
    "lineId" TEXT NOT NULL,
    "quantity" DECIMAL(14,3) NOT NULL,
    "unitCost" DECIMAL(18,6) NOT NULL,
    "value" DECIMAL(14,2) NOT NULL,
    "balanceQty" DECIMAL(14,3) NOT NULL,
    "balanceValue" DECIMAL(14,2) NOT NULL,
    "movementDate" TIMESTAMP(3) NOT NULL,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InventoryMovement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "StockReceipt_journalEntryId_key" ON "StockReceipt"("journalEntryId");

-- CreateIndex
CREATE INDEX "StockReceipt_tenantId_status_idx" ON "StockReceipt"("tenantId", "status");

-- CreateIndex
CREATE INDEX "StockReceipt_tenantId_supplierId_idx" ON "StockReceipt"("tenantId", "supplierId");

-- CreateIndex
CREATE INDEX "StockReceipt_tenantId_warehouseId_idx" ON "StockReceipt"("tenantId", "warehouseId");

-- CreateIndex
CREATE UNIQUE INDEX "StockReceipt_tenantId_receiptNumber_key" ON "StockReceipt"("tenantId", "receiptNumber");

-- CreateIndex
CREATE UNIQUE INDEX "StockReceipt_tenantId_supplierId_supplierReference_key" ON "StockReceipt"("tenantId", "supplierId", "supplierReference");

-- CreateIndex
CREATE INDEX "StockReceiptLine_tenantId_receiptId_idx" ON "StockReceiptLine"("tenantId", "receiptId");

-- CreateIndex
CREATE INDEX "StockReceiptLine_tenantId_itemId_idx" ON "StockReceiptLine"("tenantId", "itemId");

-- CreateIndex
CREATE UNIQUE INDEX "StockIssue_journalEntryId_key" ON "StockIssue"("journalEntryId");

-- CreateIndex
CREATE INDEX "StockIssue_tenantId_status_idx" ON "StockIssue"("tenantId", "status");

-- CreateIndex
CREATE INDEX "StockIssue_tenantId_warehouseId_idx" ON "StockIssue"("tenantId", "warehouseId");

-- CreateIndex
CREATE INDEX "StockIssue_tenantId_workOrderId_idx" ON "StockIssue"("tenantId", "workOrderId");

-- CreateIndex
CREATE INDEX "StockIssue_tenantId_technicianId_idx" ON "StockIssue"("tenantId", "technicianId");

-- CreateIndex
CREATE UNIQUE INDEX "StockIssue_tenantId_issueNumber_key" ON "StockIssue"("tenantId", "issueNumber");

-- CreateIndex
CREATE INDEX "StockIssueLine_tenantId_issueId_idx" ON "StockIssueLine"("tenantId", "issueId");

-- CreateIndex
CREATE INDEX "StockIssueLine_tenantId_itemId_idx" ON "StockIssueLine"("tenantId", "itemId");

-- CreateIndex
CREATE INDEX "StockBalance_tenantId_warehouseId_idx" ON "StockBalance"("tenantId", "warehouseId");

-- CreateIndex
CREATE UNIQUE INDEX "StockBalance_tenantId_itemId_warehouseId_key" ON "StockBalance"("tenantId", "itemId", "warehouseId");

-- CreateIndex
CREATE INDEX "InventoryMovement_tenantId_itemId_movementDate_idx" ON "InventoryMovement"("tenantId", "itemId", "movementDate");

-- CreateIndex
CREATE INDEX "InventoryMovement_tenantId_warehouseId_movementDate_idx" ON "InventoryMovement"("tenantId", "warehouseId", "movementDate");

-- CreateIndex
CREATE INDEX "InventoryMovement_tenantId_documentType_documentId_idx" ON "InventoryMovement"("tenantId", "documentType", "documentId");

-- AddForeignKey
ALTER TABLE "StockReceipt" ADD CONSTRAINT "StockReceipt_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockReceiptLine" ADD CONSTRAINT "StockReceiptLine_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "StockReceipt"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockReceiptLine" ADD CONSTRAINT "StockReceiptLine_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockIssue" ADD CONSTRAINT "StockIssue_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockIssueLine" ADD CONSTRAINT "StockIssueLine_issueId_fkey" FOREIGN KEY ("issueId") REFERENCES "StockIssue"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockIssueLine" ADD CONSTRAINT "StockIssueLine_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockBalance" ADD CONSTRAINT "StockBalance_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryMovement" ADD CONSTRAINT "InventoryMovement_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

