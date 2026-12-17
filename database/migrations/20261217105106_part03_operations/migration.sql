-- CreateEnum
CREATE TYPE "AttachmentCategory" AS ENUM ('GENERAL', 'PHOTO', 'DOCUMENT', 'BEFORE', 'DURING', 'AFTER', 'REPORT');

-- CreateEnum
CREATE TYPE "RequestSource" AS ENUM ('PHONE', 'WHATSAPP', 'FACEBOOK', 'EMAIL', 'WEBSITE', 'WALK_IN', 'OTHER');

-- CreateEnum
CREATE TYPE "RequestPriority" AS ENUM ('LOW', 'NORMAL', 'HIGH', 'URGENT', 'EMERGENCY');

-- CreateEnum
CREATE TYPE "ServiceRequestStatus" AS ENUM ('NEW', 'UNDER_REVIEW', 'AWAITING_CUSTOMER_INFORMATION', 'INSPECTION_REQUIRED', 'READY_FOR_OPERATIONAL_APPROVAL', 'PENDING_COMMERCIAL_APPROVAL', 'APPROVED_FOR_EXECUTION', 'CONVERTED_TO_WORK_ORDER', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "InspectionType" AS ENUM ('INITIAL', 'FOLLOW_UP', 'VERIFICATION', 'OTHER');

-- CreateEnum
CREATE TYPE "InspectionResult" AS ENUM ('NO_INSPECTION_REQUIRED', 'INSPECTION_COMPLETED', 'ADDITIONAL_INSPECTION_REQUIRED', 'CUSTOMER_INFORMATION_REQUIRED', 'REQUIRES_COMMERCIAL_REVIEW', 'NOT_SERVICEABLE');

-- CreateEnum
CREATE TYPE "WorkOrderType" AS ENUM ('INSPECTION', 'CORRECTIVE_MAINTENANCE', 'PREVENTIVE_MAINTENANCE', 'EMERGENCY', 'FOLLOW_UP');

-- CreateEnum
CREATE TYPE "WorkOrderStatus" AS ENUM ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'READY_FOR_ASSIGNMENT', 'ASSIGNED', 'SCHEDULED', 'ACCEPTED_BY_TECHNICIAN', 'IN_PROGRESS', 'ON_HOLD', 'PENDING_CUSTOMER', 'PENDING_PARTS', 'COMPLETED', 'PENDING_VERIFICATION', 'VERIFIED', 'CLOSED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "AssignmentStatus" AS ENUM ('PENDING_ACCEPTANCE', 'ACCEPTED', 'DECLINED', 'REASSIGNED', 'ENDED');

-- CreateEnum
CREATE TYPE "ExecutionEventType" AS ENUM ('TECHNICIAN_ACCEPTED', 'TECHNICIAN_ARRIVED', 'WORK_STARTED', 'WORK_PAUSED', 'WORK_RESUMED', 'WORK_COMPLETED', 'CUSTOMER_NOT_AVAILABLE', 'ADDITIONAL_WORK_REQUIRED', 'CORRECTION');

-- CreateEnum
CREATE TYPE "CompletionStatus" AS ENUM ('SUBMITTED', 'REJECTED');

-- CreateEnum
CREATE TYPE "VerificationDecision" AS ENUM ('VERIFIED', 'REJECTED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AttachmentEntityType" ADD VALUE 'SERVICE_REQUEST';
ALTER TYPE "AttachmentEntityType" ADD VALUE 'INSPECTION';
ALTER TYPE "AttachmentEntityType" ADD VALUE 'WORK_ORDER';
ALTER TYPE "AttachmentEntityType" ADD VALUE 'EXECUTION';
ALTER TYPE "AttachmentEntityType" ADD VALUE 'COMPLETION';

-- AlterTable
ALTER TABLE "Attachment" ADD COLUMN     "category" "AttachmentCategory" NOT NULL DEFAULT 'GENERAL';

-- CreateTable
CREATE TABLE "ServiceRequest" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "requestNumber" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "unit" TEXT,
    "contactPerson" TEXT,
    "contactPhone" TEXT,
    "requestDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "preferredVisitDate" TIMESTAMP(3),
    "source" "RequestSource" NOT NULL,
    "categoryId" TEXT NOT NULL,
    "serviceId" TEXT,
    "serviceDescription" TEXT,
    "priority" "RequestPriority" NOT NULL DEFAULT 'NORMAL',
    "reportedProblem" TEXT,
    "internalNotes" TEXT,
    "coordinatorId" TEXT,
    "status" "ServiceRequestStatus" NOT NULL DEFAULT 'NEW',
    "statusReason" TEXT,
    "rejectionReason" TEXT,
    "cancellationReason" TEXT,
    "createdBy" TEXT,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "ServiceRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Inspection" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "inspectionNumber" TEXT NOT NULL,
    "serviceRequestId" TEXT NOT NULL,
    "inspectorId" TEXT NOT NULL,
    "inspectionDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "inspectionType" "InspectionType" NOT NULL,
    "problemDescription" TEXT,
    "observedConditions" TEXT,
    "suspectedCause" TEXT,
    "recommendedAction" TEXT,
    "requiredCategoryId" TEXT,
    "requiredDurationMinutes" INTEGER,
    "requiredMaterials" TEXT,
    "customerRemarks" TEXT,
    "internalRemarks" TEXT,
    "result" "InspectionResult",
    "createdBy" TEXT,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Inspection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InspectionSkill" (
    "inspectionId" TEXT NOT NULL,
    "skillId" TEXT NOT NULL,

    CONSTRAINT "InspectionSkill_pkey" PRIMARY KEY ("inspectionId","skillId")
);

-- CreateTable
CREATE TABLE "WorkOrder" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "workOrderNumber" TEXT NOT NULL,
    "serviceRequestId" TEXT,
    "conversionReason" TEXT,
    "customerId" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "unit" TEXT,
    "categoryId" TEXT NOT NULL,
    "serviceId" TEXT,
    "workOrderType" "WorkOrderType" NOT NULL,
    "jobDescription" TEXT NOT NULL,
    "jobScope" TEXT,
    "priority" "RequestPriority" NOT NULL DEFAULT 'NORMAL',
    "plannedStartDate" TIMESTAMP(3),
    "plannedCompletionDate" TIMESTAMP(3),
    "actualStartDate" TIMESTAMP(3),
    "actualCompletionDate" TIMESTAMP(3),
    "primaryTechnicianId" TEXT,
    "coordinatorId" TEXT,
    "safetyInstructions" TEXT,
    "customerAccessInstructions" TEXT,
    "internalNotes" TEXT,
    "status" "WorkOrderStatus" NOT NULL DEFAULT 'DRAFT',
    "approvalReference" TEXT,
    "approvedBy" TEXT,
    "approvalDate" TIMESTAMP(3),
    "cancellationReason" TEXT,
    "createdBy" TEXT,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "WorkOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkOrderSkill" (
    "workOrderId" TEXT NOT NULL,
    "skillId" TEXT NOT NULL,

    CONSTRAINT "WorkOrderSkill_pkey" PRIMARY KEY ("workOrderId","skillId")
);

-- CreateTable
CREATE TABLE "WorkOrderAssignment" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "workOrderId" TEXT NOT NULL,
    "technicianId" TEXT NOT NULL,
    "isPrimary" BOOLEAN NOT NULL DEFAULT true,
    "assignedBy" TEXT,
    "assignedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expectedDurationMinutes" INTEGER,
    "notes" TEXT,
    "status" "AssignmentStatus" NOT NULL DEFAULT 'PENDING_ACCEPTANCE',
    "acceptedAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "overrideReason" TEXT,

    CONSTRAINT "WorkOrderAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkOrderSchedule" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "workOrderId" TEXT NOT NULL,
    "technicianId" TEXT NOT NULL,
    "scheduledStart" TIMESTAMP(3) NOT NULL,
    "scheduledEnd" TIMESTAMP(3) NOT NULL,
    "notes" TEXT,
    "overrideReason" TEXT,
    "rescheduleReason" TEXT,
    "supersededAt" TIMESTAMP(3),
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkOrderSchedule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkExecution" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "workOrderId" TEXT NOT NULL,
    "technicianId" TEXT,
    "actualArrivalAt" TIMESTAMP(3),
    "actualStartAt" TIMESTAMP(3),
    "actualEndAt" TIMESTAMP(3),
    "workPerformed" TEXT,
    "findings" TEXT,
    "workNotes" TEXT,
    "additionalRecommendations" TEXT,
    "completionPercentage" INTEGER NOT NULL DEFAULT 0,
    "customerAvailabilityIssues" TEXT,
    "delayReason" TEXT,
    "onHoldReason" TEXT,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkExecution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExecutionEvent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "workOrderId" TEXT NOT NULL,
    "eventType" "ExecutionEventType" NOT NULL,
    "technicianId" TEXT,
    "userId" TEXT,
    "notes" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "correctsEventId" TEXT,
    "correctionReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExecutionEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkCompletion" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "workOrderId" TEXT NOT NULL,
    "workPerformed" TEXT,
    "partsReplaced" TEXT,
    "outstandingIssues" TEXT,
    "recommendations" TEXT,
    "testResults" TEXT,
    "technicianComments" TEXT,
    "customerComments" TEXT,
    "checklist" JSONB,
    "completionTimestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submittedBy" TEXT,
    "status" "CompletionStatus" NOT NULL DEFAULT 'SUBMITTED',
    "rejectionReason" TEXT,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkCompletion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkVerification" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "workOrderId" TEXT NOT NULL,
    "decision" "VerificationDecision" NOT NULL,
    "observations" TEXT,
    "correctiveActions" TEXT,
    "reason" TEXT,
    "verifiedBy" TEXT,
    "verifiedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkVerification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CompletionChecklistItem" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" TEXT,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CompletionChecklistItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ServiceRequest_tenantId_status_idx" ON "ServiceRequest"("tenantId", "status");

-- CreateIndex
CREATE INDEX "ServiceRequest_tenantId_priority_idx" ON "ServiceRequest"("tenantId", "priority");

-- CreateIndex
CREATE INDEX "ServiceRequest_customerId_idx" ON "ServiceRequest"("customerId");

-- CreateIndex
CREATE INDEX "ServiceRequest_propertyId_idx" ON "ServiceRequest"("propertyId");

-- CreateIndex
CREATE INDEX "ServiceRequest_coordinatorId_idx" ON "ServiceRequest"("coordinatorId");

-- CreateIndex
CREATE INDEX "ServiceRequest_tenantId_requestDate_idx" ON "ServiceRequest"("tenantId", "requestDate");

-- CreateIndex
CREATE INDEX "ServiceRequest_tenantId_preferredVisitDate_idx" ON "ServiceRequest"("tenantId", "preferredVisitDate");

-- CreateIndex
CREATE UNIQUE INDEX "ServiceRequest_tenantId_requestNumber_key" ON "ServiceRequest"("tenantId", "requestNumber");

-- CreateIndex
CREATE INDEX "Inspection_tenantId_serviceRequestId_idx" ON "Inspection"("tenantId", "serviceRequestId");

-- CreateIndex
CREATE INDEX "Inspection_tenantId_inspectionDate_idx" ON "Inspection"("tenantId", "inspectionDate");

-- CreateIndex
CREATE INDEX "Inspection_inspectorId_idx" ON "Inspection"("inspectorId");

-- CreateIndex
CREATE UNIQUE INDEX "Inspection_tenantId_inspectionNumber_key" ON "Inspection"("tenantId", "inspectionNumber");

-- CreateIndex
CREATE INDEX "WorkOrder_tenantId_status_idx" ON "WorkOrder"("tenantId", "status");

-- CreateIndex
CREATE INDEX "WorkOrder_tenantId_priority_idx" ON "WorkOrder"("tenantId", "priority");

-- CreateIndex
CREATE INDEX "WorkOrder_customerId_idx" ON "WorkOrder"("customerId");

-- CreateIndex
CREATE INDEX "WorkOrder_propertyId_idx" ON "WorkOrder"("propertyId");

-- CreateIndex
CREATE INDEX "WorkOrder_serviceRequestId_idx" ON "WorkOrder"("serviceRequestId");

-- CreateIndex
CREATE INDEX "WorkOrder_tenantId_plannedStartDate_idx" ON "WorkOrder"("tenantId", "plannedStartDate");

-- CreateIndex
CREATE INDEX "WorkOrder_tenantId_plannedCompletionDate_idx" ON "WorkOrder"("tenantId", "plannedCompletionDate");

-- CreateIndex
CREATE INDEX "WorkOrder_tenantId_actualStartDate_idx" ON "WorkOrder"("tenantId", "actualStartDate");

-- CreateIndex
CREATE INDEX "WorkOrder_tenantId_actualCompletionDate_idx" ON "WorkOrder"("tenantId", "actualCompletionDate");

-- CreateIndex
CREATE INDEX "WorkOrder_primaryTechnicianId_idx" ON "WorkOrder"("primaryTechnicianId");

-- CreateIndex
CREATE INDEX "WorkOrder_coordinatorId_idx" ON "WorkOrder"("coordinatorId");

-- CreateIndex
CREATE UNIQUE INDEX "WorkOrder_tenantId_workOrderNumber_key" ON "WorkOrder"("tenantId", "workOrderNumber");

-- CreateIndex
CREATE INDEX "WorkOrderAssignment_tenantId_workOrderId_idx" ON "WorkOrderAssignment"("tenantId", "workOrderId");

-- CreateIndex
CREATE INDEX "WorkOrderAssignment_tenantId_technicianId_status_idx" ON "WorkOrderAssignment"("tenantId", "technicianId", "status");

-- CreateIndex
CREATE INDEX "WorkOrderAssignment_tenantId_assignedAt_idx" ON "WorkOrderAssignment"("tenantId", "assignedAt");

-- CreateIndex
CREATE INDEX "WorkOrderSchedule_tenantId_technicianId_supersededAt_idx" ON "WorkOrderSchedule"("tenantId", "technicianId", "supersededAt");

-- CreateIndex
CREATE INDEX "WorkOrderSchedule_tenantId_workOrderId_idx" ON "WorkOrderSchedule"("tenantId", "workOrderId");

-- CreateIndex
CREATE INDEX "WorkOrderSchedule_tenantId_scheduledStart_idx" ON "WorkOrderSchedule"("tenantId", "scheduledStart");

-- CreateIndex
CREATE INDEX "WorkOrderSchedule_workOrderId_supersededAt_idx" ON "WorkOrderSchedule"("workOrderId", "supersededAt");

-- CreateIndex
CREATE UNIQUE INDEX "WorkExecution_workOrderId_key" ON "WorkExecution"("workOrderId");

-- CreateIndex
CREATE INDEX "WorkExecution_tenantId_workOrderId_idx" ON "WorkExecution"("tenantId", "workOrderId");

-- CreateIndex
CREATE INDEX "WorkExecution_technicianId_idx" ON "WorkExecution"("technicianId");

-- CreateIndex
CREATE INDEX "ExecutionEvent_tenantId_workOrderId_idx" ON "ExecutionEvent"("tenantId", "workOrderId");

-- CreateIndex
CREATE INDEX "ExecutionEvent_tenantId_occurredAt_idx" ON "ExecutionEvent"("tenantId", "occurredAt");

-- CreateIndex
CREATE INDEX "ExecutionEvent_technicianId_idx" ON "ExecutionEvent"("technicianId");

-- CreateIndex
CREATE UNIQUE INDEX "WorkCompletion_workOrderId_key" ON "WorkCompletion"("workOrderId");

-- CreateIndex
CREATE INDEX "WorkCompletion_tenantId_workOrderId_idx" ON "WorkCompletion"("tenantId", "workOrderId");

-- CreateIndex
CREATE INDEX "WorkVerification_tenantId_workOrderId_idx" ON "WorkVerification"("tenantId", "workOrderId");

-- CreateIndex
CREATE INDEX "CompletionChecklistItem_tenantId_categoryId_isActive_idx" ON "CompletionChecklistItem"("tenantId", "categoryId", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "CompletionChecklistItem_tenantId_categoryId_label_key" ON "CompletionChecklistItem"("tenantId", "categoryId", "label");

-- AddForeignKey
ALTER TABLE "ServiceRequest" ADD CONSTRAINT "ServiceRequest_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceRequest" ADD CONSTRAINT "ServiceRequest_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceRequest" ADD CONSTRAINT "ServiceRequest_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceRequest" ADD CONSTRAINT "ServiceRequest_coordinatorId_fkey" FOREIGN KEY ("coordinatorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceRequest" ADD CONSTRAINT "ServiceRequest_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "ServiceCategory"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceRequest" ADD CONSTRAINT "ServiceRequest_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "Service"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Inspection" ADD CONSTRAINT "Inspection_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Inspection" ADD CONSTRAINT "Inspection_serviceRequestId_fkey" FOREIGN KEY ("serviceRequestId") REFERENCES "ServiceRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Inspection" ADD CONSTRAINT "Inspection_inspectorId_fkey" FOREIGN KEY ("inspectorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Inspection" ADD CONSTRAINT "Inspection_requiredCategoryId_fkey" FOREIGN KEY ("requiredCategoryId") REFERENCES "ServiceCategory"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InspectionSkill" ADD CONSTRAINT "InspectionSkill_inspectionId_fkey" FOREIGN KEY ("inspectionId") REFERENCES "Inspection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InspectionSkill" ADD CONSTRAINT "InspectionSkill_skillId_fkey" FOREIGN KEY ("skillId") REFERENCES "Skill"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkOrder" ADD CONSTRAINT "WorkOrder_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkOrder" ADD CONSTRAINT "WorkOrder_serviceRequestId_fkey" FOREIGN KEY ("serviceRequestId") REFERENCES "ServiceRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkOrder" ADD CONSTRAINT "WorkOrder_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkOrder" ADD CONSTRAINT "WorkOrder_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkOrder" ADD CONSTRAINT "WorkOrder_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "ServiceCategory"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkOrder" ADD CONSTRAINT "WorkOrder_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "Service"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkOrder" ADD CONSTRAINT "WorkOrder_primaryTechnicianId_fkey" FOREIGN KEY ("primaryTechnicianId") REFERENCES "Technician"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkOrder" ADD CONSTRAINT "WorkOrder_coordinatorId_fkey" FOREIGN KEY ("coordinatorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkOrder" ADD CONSTRAINT "WorkOrder_approvedBy_fkey" FOREIGN KEY ("approvedBy") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkOrderSkill" ADD CONSTRAINT "WorkOrderSkill_workOrderId_fkey" FOREIGN KEY ("workOrderId") REFERENCES "WorkOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkOrderSkill" ADD CONSTRAINT "WorkOrderSkill_skillId_fkey" FOREIGN KEY ("skillId") REFERENCES "Skill"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkOrderAssignment" ADD CONSTRAINT "WorkOrderAssignment_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkOrderAssignment" ADD CONSTRAINT "WorkOrderAssignment_workOrderId_fkey" FOREIGN KEY ("workOrderId") REFERENCES "WorkOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkOrderAssignment" ADD CONSTRAINT "WorkOrderAssignment_technicianId_fkey" FOREIGN KEY ("technicianId") REFERENCES "Technician"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkOrderSchedule" ADD CONSTRAINT "WorkOrderSchedule_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkOrderSchedule" ADD CONSTRAINT "WorkOrderSchedule_workOrderId_fkey" FOREIGN KEY ("workOrderId") REFERENCES "WorkOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkOrderSchedule" ADD CONSTRAINT "WorkOrderSchedule_technicianId_fkey" FOREIGN KEY ("technicianId") REFERENCES "Technician"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkExecution" ADD CONSTRAINT "WorkExecution_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkExecution" ADD CONSTRAINT "WorkExecution_workOrderId_fkey" FOREIGN KEY ("workOrderId") REFERENCES "WorkOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkExecution" ADD CONSTRAINT "WorkExecution_technicianId_fkey" FOREIGN KEY ("technicianId") REFERENCES "Technician"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExecutionEvent" ADD CONSTRAINT "ExecutionEvent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExecutionEvent" ADD CONSTRAINT "ExecutionEvent_workOrderId_fkey" FOREIGN KEY ("workOrderId") REFERENCES "WorkOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExecutionEvent" ADD CONSTRAINT "ExecutionEvent_technicianId_fkey" FOREIGN KEY ("technicianId") REFERENCES "Technician"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExecutionEvent" ADD CONSTRAINT "ExecutionEvent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExecutionEvent" ADD CONSTRAINT "ExecutionEvent_correctsEventId_fkey" FOREIGN KEY ("correctsEventId") REFERENCES "ExecutionEvent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkCompletion" ADD CONSTRAINT "WorkCompletion_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkCompletion" ADD CONSTRAINT "WorkCompletion_workOrderId_fkey" FOREIGN KEY ("workOrderId") REFERENCES "WorkOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkVerification" ADD CONSTRAINT "WorkVerification_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkVerification" ADD CONSTRAINT "WorkVerification_workOrderId_fkey" FOREIGN KEY ("workOrderId") REFERENCES "WorkOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompletionChecklistItem" ADD CONSTRAINT "CompletionChecklistItem_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompletionChecklistItem" ADD CONSTRAINT "CompletionChecklistItem_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "ServiceCategory"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
