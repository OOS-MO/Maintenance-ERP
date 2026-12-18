-- CreateTable
CREATE TABLE "WorkOrderLabour" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "workOrderId" TEXT NOT NULL,
    "technicianId" TEXT NOT NULL,
    "workDate" TIMESTAMP(3) NOT NULL,
    "hours" DECIMAL(8,2) NOT NULL,
    "hourlyRate" DECIMAL(18,4) NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "notes" TEXT,
    "createdBy" TEXT,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkOrderLabour_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WorkOrderLabour_tenantId_workOrderId_idx" ON "WorkOrderLabour"("tenantId", "workOrderId");

-- CreateIndex
CREATE INDEX "WorkOrderLabour_tenantId_workDate_idx" ON "WorkOrderLabour"("tenantId", "workDate");

-- CreateIndex
CREATE INDEX "WorkOrderLabour_tenantId_technicianId_idx" ON "WorkOrderLabour"("tenantId", "technicianId");

-- AddForeignKey
ALTER TABLE "WorkOrderLabour" ADD CONSTRAINT "WorkOrderLabour_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

