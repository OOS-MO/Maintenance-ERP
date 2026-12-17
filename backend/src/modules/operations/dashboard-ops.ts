// ============================================================
// /api/dashboard/operations - Module I: Operational Dashboard
// (PART 03 §12). Real database data only - no hardcoded numbers.
// Permission: operations_dashboard.view (respects the user's
// permissions because every protected route already does).
// ============================================================
import type { FastifyInstance } from "fastify";
import type { WorkOrderStatus } from "@prisma/client";
import { localDayRange, getCompanyTimezone } from "./shared.js";

const ACTIVE_WO_STATUSES: WorkOrderStatus[] = [
  "DRAFT",
  "PENDING_APPROVAL",
  "APPROVED",
  "READY_FOR_ASSIGNMENT",
  "ASSIGNED",
  "SCHEDULED",
  "ACCEPTED_BY_TECHNICIAN",
  "IN_PROGRESS",
  "ON_HOLD",
  "PENDING_CUSTOMER",
  "PENDING_PARTS",
  "COMPLETED",
  "PENDING_VERIFICATION",
];

const OPS_AUDIT_MODULES = ["service_requests", "inspections", "work_orders", "assignments", "scheduling", "execution", "verification"];

export default async function operationsDashboardRoutes(app: FastifyInstance) {
  app.get("/operations", { preHandler: [app.requirePermission("operations_dashboard.view")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const now = new Date();
    const tz = await getCompanyTimezone(app, tenantId);
    const today = localDayRange(now, tz);

    const [
      newRequests,
      requestsUnderReview,
      pendingInspections,
      openWorkOrders,
      unassignedWorkOrders,
      jobsInProgress,
      jobsOnHold,
      pendingCustomer,
      pendingParts,
      overdueWorkOrders,
      completedToday,
      pendingVerification,
      verifiedJobs,
      scheduledTodaySlots,
      upcomingSlots,
      urgentRequests,
      overdueJobs,
      technicianWorkload,
      recentActivities,
    ] = await Promise.all([
      app.prisma.serviceRequest.count({ where: { tenantId, status: "NEW", deletedAt: null } }),
      app.prisma.serviceRequest.count({ where: { tenantId, status: "UNDER_REVIEW", deletedAt: null } }),
      app.prisma.serviceRequest.count({ where: { tenantId, status: "INSPECTION_REQUIRED", deletedAt: null } }),
      app.prisma.workOrder.count({ where: { tenantId, status: { in: ACTIVE_WO_STATUSES }, deletedAt: null } }),
      app.prisma.workOrder.count({ where: { tenantId, primaryTechnicianId: null, status: { in: ["DRAFT", "PENDING_APPROVAL", "APPROVED", "READY_FOR_ASSIGNMENT"] }, deletedAt: null } }),
      app.prisma.workOrder.count({ where: { tenantId, status: "IN_PROGRESS", deletedAt: null } }),
      app.prisma.workOrder.count({ where: { tenantId, status: "ON_HOLD", deletedAt: null } }),
      app.prisma.workOrder.count({ where: { tenantId, status: "PENDING_CUSTOMER", deletedAt: null } }),
      app.prisma.workOrder.count({ where: { tenantId, status: "PENDING_PARTS", deletedAt: null } }),
      app.prisma.workOrder.count({
        where: {
          tenantId,
          deletedAt: null,
          plannedCompletionDate: { lt: now },
          status: { in: ["READY_FOR_ASSIGNMENT", "ASSIGNED", "SCHEDULED", "ACCEPTED_BY_TECHNICIAN", "IN_PROGRESS", "ON_HOLD", "PENDING_CUSTOMER", "PENDING_PARTS"] },
        },
      }),
      app.prisma.workOrder.count({ where: { tenantId, deletedAt: null, actualCompletionDate: { gte: today.start, lt: today.end } } }),
      app.prisma.workOrder.count({ where: { tenantId, status: { in: ["COMPLETED", "PENDING_VERIFICATION"] }, deletedAt: null } }),
      app.prisma.workOrder.count({ where: { tenantId, status: { in: ["VERIFIED", "CLOSED"] }, deletedAt: null } }),
      app.prisma.workOrderSchedule.count({ where: { tenantId, supersededAt: null, scheduledStart: { lt: today.end }, scheduledEnd: { gt: today.start } } }),
      app.prisma.workOrderSchedule.findMany({
        where: { tenantId, supersededAt: null, scheduledEnd: { gt: now } },
        orderBy: { scheduledStart: "asc" },
        take: 10,
        include: {
          technician: { select: { id: true, code: true, fullName: true } },
          workOrder: { select: { id: true, workOrderNumber: true, status: true, priority: true, jobDescription: true, customer: { select: { firstName: true, lastName: true, companyName: true } }, property: { select: { id: true, name: true } } } },
        },
      }),
      app.prisma.serviceRequest.findMany({
        where: { tenantId, priority: { in: ["URGENT", "EMERGENCY"] }, status: { in: ["NEW", "UNDER_REVIEW", "AWAITING_CUSTOMER_INFORMATION", "INSPECTION_REQUIRED", "READY_FOR_OPERATIONAL_APPROVAL", "PENDING_COMMERCIAL_APPROVAL", "APPROVED_FOR_EXECUTION"] }, deletedAt: null },
        orderBy: [{ priority: "asc" }, { createdAt: "desc" }],
        take: 10,
        include: { customer: { select: { firstName: true, lastName: true, companyName: true } }, property: { select: { id: true, name: true } } },
      }),
      app.prisma.workOrder.findMany({
        where: {
          tenantId,
          deletedAt: null,
          plannedCompletionDate: { lt: now },
          status: { in: ["READY_FOR_ASSIGNMENT", "ASSIGNED", "SCHEDULED", "ACCEPTED_BY_TECHNICIAN", "IN_PROGRESS", "ON_HOLD", "PENDING_CUSTOMER", "PENDING_PARTS"] },
        },
        orderBy: { plannedCompletionDate: "asc" },
        take: 10,
        include: { customer: { select: { firstName: true, lastName: true, companyName: true } }, primaryTechnician: { select: { id: true, fullName: true } } },
      }),
      app.prisma.technician.findMany({
        where: { tenantId, status: "ACTIVE" },
        select: {
          id: true,
          code: true,
          fullName: true,
          assignments: {
            where: { status: { in: ["PENDING_ACCEPTANCE", "ACCEPTED"] }, workOrder: { status: { in: ACTIVE_WO_STATUSES }, deletedAt: null } },
            select: { id: true, workOrder: { select: { id: true, workOrderNumber: true, status: true, priority: true, plannedStartDate: true } } },
          },
        },
        orderBy: { fullName: "asc" },
      }),
      app.prisma.auditLog.findMany({
        where: { tenantId, module: { in: OPS_AUDIT_MODULES } },
        orderBy: { createdAt: "desc" },
        take: 12,
        include: { user: { select: { id: true, fullName: true } } },
      }),
    ]);

    return {
      timezone: tz,
      kpis: {
        newRequests,
        requestsUnderReview,
        pendingInspections,
        openWorkOrders,
        unassignedWorkOrders,
        scheduledToday: scheduledTodaySlots,
        jobsInProgress,
        jobsOnHold,
        pendingCustomer,
        pendingParts,
        overdueWorkOrders,
        completedToday,
        pendingVerification,
        verifiedJobs,
      },
      upcomingSchedule: upcomingSlots,
      urgentRequests,
      overdueJobs,
      technicianWorkload: technicianWorkload.map((t) => ({
        id: t.id,
        code: t.code,
        fullName: t.fullName,
        activeAssignments: t.assignments.length,
        workOrders: t.assignments.map((a) => a.workOrder),
      })),
      recentActivities,
    };
  });
}
