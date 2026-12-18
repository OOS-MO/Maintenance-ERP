-- CreateTable
CREATE TABLE "StockLayer" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "remainingQty" DECIMAL(14,3) NOT NULL,
    "remainingValue" DECIMAL(14,2) NOT NULL,
    "unitCost" DECIMAL(18,6) NOT NULL DEFAULT 0,
    "layerDate" TIMESTAMP(3) NOT NULL,
    "documentType" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "lineId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StockLayer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StockLayer_tenantId_itemId_warehouseId_createdAt_idx" ON "StockLayer"("tenantId", "itemId", "warehouseId", "createdAt");

-- CreateIndex
CREATE INDEX "StockLayer_tenantId_documentType_documentId_lineId_idx" ON "StockLayer"("tenantId", "documentType", "documentId", "lineId");

-- AddForeignKey
ALTER TABLE "StockLayer" ADD CONSTRAINT "StockLayer_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

