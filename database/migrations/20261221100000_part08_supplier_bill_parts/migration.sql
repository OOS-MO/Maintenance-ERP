-- AlterTable
ALTER TABLE "SupplierBillLine" ADD COLUMN     "itemId" TEXT,
ADD COLUMN     "quantity" DECIMAL(14,3),
ADD COLUMN     "unitCost" DECIMAL(18,4),
ADD COLUMN     "warehouseId" TEXT;

-- CreateIndex
CREATE INDEX "SupplierBillLine_tenantId_itemId_idx" ON "SupplierBillLine"("tenantId", "itemId");

