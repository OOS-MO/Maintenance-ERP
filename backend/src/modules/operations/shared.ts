// ============================================================
// Operations module - shared rules (PART 03)
//
// Central, server-enforced rule tables:
// - ServiceRequest status transition map (§4)
// - WorkOrder status transition map (§6)
// - Company-timezone day boundaries (§8)
// - Assignment eligibility validation (§7)
//
// "Frontend visibility alone is not authorization": every map entry
// names the exact permission the backend must enforce, and anything
// not in the map is rejected.
// ============================================================
import type { FastifyInstance } from "fastify";
import type { Prisma, PrismaClient } from "@prisma/client";
import { AppError } from "../../plugins/errors.js";
import { getLocalizationSettings } from "../../services/settings.js";
import { workScheduleSchema, type WorkSchedule } from "../technicians/shared.js";

// ------------------------- Timezone helpers -------------------------

/** [start, end) UTC instant range of the LOCAL calendar day containing
 * `at`, in the company's configured timezone (PART 03 §8). */
export function localDayRange(at: Date, timezone: string): { start: Date; end: Date } {
  const dateFmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = dateFmt.formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const y = get("year");
  const m = get("month");
  const d = get("day");
  // Determine the zone offset at that local date by probing its noon:
  // express local noon in UTC and measure the shift.
  const probe = new Date(Date.UTC(y, m - 1, d, 12));
  const utcFmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "UTC",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hour12: false,
  });
  const [datePart, timePart] = utcFmt.format(probe).split(", ");
  const [py, pm, pd] = datePart.split("-").map(Number);
  const ph = Number(timePart.split(":")[0]);
  const sameDay = py === y && pm === m && pd === d;
  const offsetHours = sameDay ? 12 - ph : ph - 12;
  const start = new Date(Date.UTC(y, m - 1, d) - offsetHours * 3_600_000);
  return { start, end: new Date(start.getTime() + 86_400_000) };
}

export async function getCompanyTimezone(app: FastifyInstance, tenantId: string): Promise<string> {
  return (await getLocalizationSettings(app, tenantId)).timezone;
}

// ------------------------- Request transition map -------------------------

export type RequestStatus =
  | "NEW"
  | "UNDER_REVIEW"
  | "AWAITING_CUSTOMER_INFORMATION"
  | "INSPECTION_REQUIRED"
  | "READY_FOR_OPERATIONAL_APPROVAL"
  | "PENDING_COMMERCIAL_APPROVAL"
  | "APPROVED_FOR_EXECUTION"
  | "CONVERTED_TO_WORK_ORDER"
  | "REJECTED"
  | "CANCELLED";

export interface RequestTransition {
  to: RequestStatus;
  /** Permission required for this specific transition */
  permission: string;
  /** Human action name recorded in the audit trail */
  action: string;
  /** A reason must accompany this transition */
  requiresReason?: boolean;
}

/** Allowed review-workflow transitions. Not in the map = rejected
 * (PART 03 §4: no arbitrary status moves). */
export const REQUEST_TRANSITIONS: Record<RequestStatus, RequestTransition[]> = {
  NEW: [
    { to: "UNDER_REVIEW", permission: "service_requests.review", action: "REQUEST_REVIEW_STARTED" },
    { to: "AWAITING_CUSTOMER_INFORMATION", permission: "service_requests.review", action: "REQUEST_AWAITING_INFO" },
    { to: "INSPECTION_REQUIRED", permission: "service_requests.review", action: "REQUEST_INSPECTION_REQUIRED" },
    { to: "PENDING_COMMERCIAL_APPROVAL", permission: "service_requests.review", action: "REQUEST_COMMERCIAL_HANDOFF" },
    { to: "REJECTED", permission: "service_requests.reject", action: "REQUEST_REJECTED", requiresReason: true },
    { to: "CANCELLED", permission: "service_requests.review", action: "REQUEST_CANCELLED", requiresReason: true },
  ],
  UNDER_REVIEW: [
    { to: "AWAITING_CUSTOMER_INFORMATION", permission: "service_requests.review", action: "REQUEST_AWAITING_INFO" },
    { to: "INSPECTION_REQUIRED", permission: "service_requests.review", action: "REQUEST_INSPECTION_REQUIRED" },
    { to: "READY_FOR_OPERATIONAL_APPROVAL", permission: "service_requests.review", action: "REQUEST_READY_FOR_APPROVAL" },
    { to: "PENDING_COMMERCIAL_APPROVAL", permission: "service_requests.review", action: "REQUEST_COMMERCIAL_HANDOFF" },
    { to: "REJECTED", permission: "service_requests.reject", action: "REQUEST_REJECTED", requiresReason: true },
    { to: "CANCELLED", permission: "service_requests.review", action: "REQUEST_CANCELLED", requiresReason: true },
  ],
  AWAITING_CUSTOMER_INFORMATION: [
    { to: "UNDER_REVIEW", permission: "service_requests.review", action: "REQUEST_REVIEW_RESUMED" },
    { to: "INSPECTION_REQUIRED", permission: "service_requests.review", action: "REQUEST_INSPECTION_REQUIRED" },
    { to: "READY_FOR_OPERATIONAL_APPROVAL", permission: "service_requests.review", action: "REQUEST_READY_FOR_APPROVAL" },
    { to: "CANCELLED", permission: "service_requests.review", action: "REQUEST_CANCELLED", requiresReason: true },
  ],
  INSPECTION_REQUIRED: [
    { to: "UNDER_REVIEW", permission: "service_requests.review", action: "REQUEST_REVIEW_RESUMED" },
    { to: "AWAITING_CUSTOMER_INFORMATION", permission: "service_requests.review", action: "REQUEST_AWAITING_INFO" },
    { to: "READY_FOR_OPERATIONAL_APPROVAL", permission: "service_requests.review", action: "REQUEST_READY_FOR_APPROVAL" },
    { to: "PENDING_COMMERCIAL_APPROVAL", permission: "service_requests.review", action: "REQUEST_COMMERCIAL_HANDOFF" },
    { to: "REJECTED", permission: "service_requests.reject", action: "REQUEST_REJECTED", requiresReason: true },
    { to: "CANCELLED", permission: "service_requests.review", action: "REQUEST_CANCELLED", requiresReason: true },
  ],
  READY_FOR_OPERATIONAL_APPROVAL: [
    { to: "APPROVED_FOR_EXECUTION", permission: "service_requests.review", action: "REQUEST_APPROVED_FOR_EXECUTION" },
    { to: "PENDING_COMMERCIAL_APPROVAL", permission: "service_requests.review", action: "REQUEST_COMMERCIAL_HANDOFF" },
    // The coordinator may still order an inspection before approving
    { to: "INSPECTION_REQUIRED", permission: "service_requests.review", action: "REQUEST_INSPECTION_REQUIRED" },
    { to: "REJECTED", permission: "service_requests.reject", action: "REQUEST_REJECTED", requiresReason: true },
    { to: "CANCELLED", permission: "service_requests.review", action: "REQUEST_CANCELLED", requiresReason: true },
  ],
  // Controlled handoff state: PART 03 could only return it to the
  // review desk or cancel it. PART 04 (§9) adds the two commercial
  // exits - both still map-driven and server-enforced:
  //  * APPROVED_FOR_EXECUTION - only when the linked quotation is
  //    CUSTOMER_APPROVED (checked by the quotation decision flow; the
  //    generic transition endpoint re-verifies it), or via an
  //    authorized zero-charge waiver (quotations.waive + reason)
  //  * UNDER_REVIEW - customer rejected / expired / cancelled
  //    quotation (reason required)
  PENDING_COMMERCIAL_APPROVAL: [
    { to: "APPROVED_FOR_EXECUTION", permission: "quotations.customer_decision.record", action: "REQUEST_COMMERCIALLY_APPROVED" },
    { to: "UNDER_REVIEW", permission: "service_requests.review", action: "REQUEST_REVIEW_RESUMED", requiresReason: true },
    { to: "CANCELLED", permission: "service_requests.review", action: "REQUEST_CANCELLED", requiresReason: true },
  ],
  APPROVED_FOR_EXECUTION: [
    // CONVERTED_TO_WORK_ORDER is set by the conversion endpoint only
    // (service_requests.convert) - never through the generic endpoint.
    { to: "CANCELLED", permission: "service_requests.review", action: "REQUEST_CANCELLED", requiresReason: true },
  ],
  CONVERTED_TO_WORK_ORDER: [],
  REJECTED: [],
  CANCELLED: [],
};

export function findRequestTransition(from: RequestStatus, to: RequestStatus): RequestTransition | null {
  return REQUEST_TRANSITIONS[from].find((t) => t.to === to) ?? null;
}

/** Inspection results that auto-drive the request (PART 03 §5). Only
 * applied while the request sits in a review-desk state; the map
 * records the target status for each result. NOT_SERVICEABLE
 * deliberately does NOT auto-reject: rejection belongs to an
 * authorized reviewer (documented rule). */
export const INSPECTION_RESULT_REQUEST_STATUS: Record<string, RequestStatus> = {
  NO_INSPECTION_REQUIRED: "READY_FOR_OPERATIONAL_APPROVAL",
  INSPECTION_COMPLETED: "READY_FOR_OPERATIONAL_APPROVAL",
  ADDITIONAL_INSPECTION_REQUIRED: "INSPECTION_REQUIRED",
  CUSTOMER_INFORMATION_REQUIRED: "AWAITING_CUSTOMER_INFORMATION",
  REQUIRES_COMMERCIAL_REVIEW: "PENDING_COMMERCIAL_APPROVAL",
};

// ------------------------- Work order transition map -------------------------

export type WorkOrderStatus =
  | "DRAFT"
  | "PENDING_APPROVAL"
  | "APPROVED"
  | "READY_FOR_ASSIGNMENT"
  | "ASSIGNED"
  | "SCHEDULED"
  | "ACCEPTED_BY_TECHNICIAN"
  | "IN_PROGRESS"
  | "ON_HOLD"
  | "PENDING_CUSTOMER"
  | "PENDING_PARTS"
  | "COMPLETED"
  | "PENDING_VERIFICATION"
  | "VERIFIED"
  | "CLOSED"
  | "CANCELLED";

export interface WorkOrderTransition {
  to: WorkOrderStatus;
  permission: string;
  action: string;
  requiresReason?: boolean;
}

/**
 * Controlled status transitions (PART 03 §6). Every transition is
 * backend-validated; moves driven by execution events / assignment /
 * scheduling endpoints are NOT listed here - those endpoints own
 * their transitions and set the status themselves.
 */
export const WORK_ORDER_TRANSITIONS: Record<WorkOrderStatus, WorkOrderTransition[]> = {
  DRAFT: [
    { to: "PENDING_APPROVAL", permission: "work_orders.update", action: "WO_SUBMITTED_FOR_APPROVAL" },
    { to: "CANCELLED", permission: "work_orders.cancel", action: "WO_CANCELLED", requiresReason: true },
  ],
  PENDING_APPROVAL: [
    { to: "APPROVED", permission: "work_orders.approve", action: "WO_APPROVED" },
    { to: "DRAFT", permission: "work_orders.update", action: "WO_RETURNED_TO_DRAFT" },
    { to: "CANCELLED", permission: "work_orders.cancel", action: "WO_CANCELLED", requiresReason: true },
  ],
  APPROVED: [
    { to: "READY_FOR_ASSIGNMENT", permission: "work_orders.update", action: "WO_READY_FOR_ASSIGNMENT" },
    { to: "CANCELLED", permission: "work_orders.cancel", action: "WO_CANCELLED", requiresReason: true },
  ],
  READY_FOR_ASSIGNMENT: [
    // ASSIGNED is set by the assignment endpoint (assignments.create)
    { to: "CANCELLED", permission: "work_orders.cancel", action: "WO_CANCELLED", requiresReason: true },
  ],
  ASSIGNED: [
    { to: "SCHEDULED", permission: "scheduling.create", action: "WO_SCHEDULED" },
    { to: "READY_FOR_ASSIGNMENT", permission: "assignments.update", action: "WO_ASSIGNMENT_RELEASED", requiresReason: true },
    { to: "PENDING_CUSTOMER", permission: "work_orders.update", action: "WO_PENDING_CUSTOMER", requiresReason: true },
    { to: "PENDING_PARTS", permission: "work_orders.update", action: "WO_PENDING_PARTS", requiresReason: true },
    { to: "CANCELLED", permission: "work_orders.cancel", action: "WO_CANCELLED", requiresReason: true },
  ],
  SCHEDULED: [
    { to: "READY_FOR_ASSIGNMENT", permission: "assignments.update", action: "WO_ASSIGNMENT_RELEASED", requiresReason: true },
    { to: "PENDING_CUSTOMER", permission: "work_orders.update", action: "WO_PENDING_CUSTOMER", requiresReason: true },
    { to: "PENDING_PARTS", permission: "work_orders.update", action: "WO_PENDING_PARTS", requiresReason: true },
    { to: "CANCELLED", permission: "work_orders.cancel", action: "WO_CANCELLED", requiresReason: true },
  ],
  ACCEPTED_BY_TECHNICIAN: [
    { to: "PENDING_CUSTOMER", permission: "work_orders.update", action: "WO_PENDING_CUSTOMER", requiresReason: true },
    { to: "PENDING_PARTS", permission: "work_orders.update", action: "WO_PENDING_PARTS", requiresReason: true },
    { to: "CANCELLED", permission: "work_orders.cancel", action: "WO_CANCELLED", requiresReason: true },
  ],
  IN_PROGRESS: [
    { to: "ON_HOLD", permission: "work_orders.update", action: "WO_ON_HOLD", requiresReason: true },
    { to: "PENDING_CUSTOMER", permission: "work_orders.update", action: "WO_PENDING_CUSTOMER", requiresReason: true },
    { to: "PENDING_PARTS", permission: "work_orders.update", action: "WO_PENDING_PARTS", requiresReason: true },
    { to: "CANCELLED", permission: "work_orders.cancel", action: "WO_CANCELLED", requiresReason: true },
  ],
  ON_HOLD: [
    { to: "IN_PROGRESS", permission: "work_orders.update", action: "WO_RESUMED" },
    { to: "PENDING_CUSTOMER", permission: "work_orders.update", action: "WO_PENDING_CUSTOMER", requiresReason: true },
    { to: "PENDING_PARTS", permission: "work_orders.update", action: "WO_PENDING_PARTS", requiresReason: true },
    { to: "CANCELLED", permission: "work_orders.cancel", action: "WO_CANCELLED", requiresReason: true },
  ],
  PENDING_CUSTOMER: [
    { to: "IN_PROGRESS", permission: "work_orders.update", action: "WO_RESUMED" },
    { to: "ON_HOLD", permission: "work_orders.update", action: "WO_ON_HOLD", requiresReason: true },
    { to: "CANCELLED", permission: "work_orders.cancel", action: "WO_CANCELLED", requiresReason: true },
  ],
  PENDING_PARTS: [
    { to: "IN_PROGRESS", permission: "work_orders.update", action: "WO_RESUMED" },
    { to: "ON_HOLD", permission: "work_orders.update", action: "WO_ON_HOLD", requiresReason: true },
    { to: "CANCELLED", permission: "work_orders.cancel", action: "WO_CANCELLED", requiresReason: true },
  ],
  COMPLETED: [
    { to: "PENDING_VERIFICATION", permission: "execution.update", action: "WO_SUBMITTED_FOR_VERIFICATION" },
    { to: "CANCELLED", permission: "work_orders.cancel", action: "WO_CANCELLED", requiresReason: true },
  ],
  PENDING_VERIFICATION: [
    { to: "CANCELLED", permission: "work_orders.cancel", action: "WO_CANCELLED", requiresReason: true },
  ],
  // VERIFIED -> CLOSED only with completion + verification on record
  VERIFIED: [{ to: "CLOSED", permission: "work_orders.close", action: "WO_CLOSED" }],
  CLOSED: [],
  CANCELLED: [],
};

export function findWorkOrderTransition(from: WorkOrderStatus, to: WorkOrderStatus): WorkOrderTransition | null {
  return WORK_ORDER_TRANSITIONS[from].find((t) => t.to === to) ?? null;
}

// ------------------------- Assignment eligibility (§7) -------------------------

export interface AssignmentViolation {
  code: string;
  message: string;
}

export interface EligibilityInput {
  technician: {
    id: string;
    code: string;
    fullName: string;
    status: string;
    technicianType: string;
    specializationId: string | null;
    workSchedule: unknown;
  };
  requiredSkillIds: string[];
  technicianSkillIds: string[];
  /** Planned work window (null = not planned yet: window checks skipped) */
  window: { start: Date; end: Date } | null;
  leaves: { startDate: Date; endDate: Date; status: string; leaveType: string }[];
  /** Active assignment rows on OTHER work orders for this technician */
  overlappingAssignments: { workOrderId: string; workOrderNumber: string; from: Date; to: Date }[];
}

/** Pure eligibility check - deterministic, testable, no DB access.
 * All PART 03 §7 checks: 1 active status, 2 skills, 3 availability,
 * 4 leave, 5 overlaps, 6 employment type is recorded (both types are
 * allowed to work; the type is NOT a violation by itself). */
export function checkAssignmentEligibility(input: EligibilityInput): AssignmentViolation[] {
  const violations: AssignmentViolation[] = [];
  const { technician, requiredSkillIds, technicianSkillIds, window, leaves, overlappingAssignments } = input;

  // 1. Technician must be active
  if (technician.status !== "ACTIVE") {
    violations.push({ code: "TECHNICIAN_NOT_ACTIVE", message: `Technician status is ${technician.status} (must be ACTIVE)` });
  }

  // 2. Required skills (only where skill data exists on the WO)
  const have = new Set([technician.specializationId, ...technicianSkillIds].filter((x): x is string => Boolean(x)));
  const missing = requiredSkillIds.filter((s) => !have.has(s));
  if (missing.length > 0) {
    violations.push({ code: "MISSING_SKILLS", message: `Technician is missing ${missing.length} required skill(s)` });
  }

  if (window) {
    // 3. Weekly work schedule availability for the planned start day
    const parsed = technician.workSchedule ? workScheduleSchema.safeParse(technician.workSchedule) : null;
    const schedule = parsed?.success ? (parsed.data as WorkSchedule) : null;
    if (schedule) {
      const weekday = window.start.getUTCDay();
      const iso = weekday === 0 ? 7 : weekday;
      const entry = schedule.find((e) => e.day === iso);
      if (!entry || !entry.active) {
        violations.push({ code: "OUTSIDE_WORK_SCHEDULE", message: "The planned start day is outside the technician's weekly schedule" });
      }
    }

    // 4. Approved/pending leave overlapping the planned window
    const onLeave = leaves.find((l) => l.startDate <= window.end && window.start <= l.endDate);
    if (onLeave) {
      violations.push({
        code: "TECHNICIAN_ON_LEAVE",
        message: `Technician has ${onLeave.status === "APPROVED" ? "approved" : "pending"} leave (${onLeave.leaveType}) overlapping the planned window`,
      });
    }

    // 5. Overlapping active assignments on other work orders
    if (overlappingAssignments.length > 0) {
      violations.push({
        code: "OVERLAPPING_ASSIGNMENT",
        message: `Technician already has ${overlappingAssignments.length} overlapping assignment(s): ${overlappingAssignments
          .map((o) => o.workOrderNumber)
          .join(", ")}`,
      });
    }
  }

  return violations;
}

/** Load everything the eligibility check needs. `tx` may be a
 * transaction client or the PrismaClient itself. */
export async function collectEligibilityInput(
  prisma: PrismaClient | Prisma.TransactionClient,
  tenantId: string,
  technicianId: string,
  requiredSkillIds: string[],
  window: { start: Date; end: Date } | null,
  excludeWorkOrderId?: string
): Promise<EligibilityInput> {
  const technician = await prisma.technician.findFirst({
    where: { id: technicianId, tenantId },
    include: { secondarySkills: { select: { skillId: true } } },
  });
  if (!technician) throw new AppError(404, "NOT_FOUND", "Technician not found");

  const leaves = window
    ? await prisma.technicianLeave.findMany({
        where: {
          tenantId,
          technicianId,
          status: { in: ["PENDING", "APPROVED"] },
          startDate: { lte: window.end },
          endDate: { gte: window.start },
        },
      })
    : [];

  let overlappingAssignments: EligibilityInput["overlappingAssignments"] = [];
  if (window) {
    const rows = await prisma.workOrderAssignment.findMany({
      where: {
        tenantId,
        technicianId,
        status: { in: ["PENDING_ACCEPTANCE", "ACCEPTED"] },
      },
      include: { workOrder: { select: { id: true, workOrderNumber: true, plannedStartDate: true, plannedCompletionDate: true, status: true } } },
    });
    const activeStatuses = new Set(["ASSIGNED", "SCHEDULED", "ACCEPTED_BY_TECHNICIAN", "IN_PROGRESS", "ON_HOLD", "PENDING_CUSTOMER", "PENDING_PARTS"]);
    overlappingAssignments = rows
      .filter((r) => r.workOrder.id !== excludeWorkOrderId && activeStatuses.has(r.workOrder.status))
      .filter((r) => {
        const aStart = r.workOrder.plannedStartDate;
        const aEnd = r.workOrder.plannedCompletionDate;
        if (!aStart || !aEnd) return true; // unplanned WOs count as potential conflicts
        return aStart <= window.end && window.start <= aEnd;
      })
      .map((r) => ({
        workOrderId: r.workOrder.id,
        workOrderNumber: r.workOrder.workOrderNumber,
        from: r.workOrder.plannedStartDate ?? r.assignedAt,
        to: r.workOrder.plannedCompletionDate ?? r.assignedAt,
      }));
  }

  return {
    technician: {
      id: technician.id,
      code: technician.code,
      fullName: technician.fullName,
      status: technician.status,
      technicianType: technician.technicianType,
      specializationId: technician.specializationId,
      workSchedule: technician.workSchedule,
    },
    requiredSkillIds,
    technicianSkillIds: technician.secondarySkills.map((s) => s.skillId),
    window,
    leaves,
    overlappingAssignments,
  };
}

/** Transaction-scoped advisory lock so two racing assignment requests
 * for the same technician cannot both pass the overlap check. */
export async function lockTechnician(tx: Prisma.TransactionClient, technicianId: string) {
  // pg_advisory_xact_lock returns void; select a scalar so Prisma can
  // deserialize the single-row result.
  await tx.$queryRaw`SELECT 1 AS ok FROM pg_advisory_xact_lock(hashtext(${technicianId}::text)::bigint)`;
}

// ------------------------- Shared fetch helpers -------------------------

export async function assertServiceRequest(prisma: PrismaClient | Prisma.TransactionClient, tenantId: string, id: string) {
  const request = await prisma.serviceRequest.findFirst({ where: { id, tenantId, deletedAt: null } });
  if (!request) throw new AppError(404, "NOT_FOUND", "Service request not found");
  return request;
}

export async function assertWorkOrder(prisma: PrismaClient | Prisma.TransactionClient, tenantId: string, id: string) {
  const wo = await prisma.workOrder.findFirst({ where: { id, tenantId, deletedAt: null } });
  if (!wo) throw new AppError(404, "NOT_FOUND", "Work order not found");
  return wo;
}

/** Validate that a property belongs to the given customer (PART 03 §13
 * rule 4 - validate customer/property relationships). */
export async function assertPropertyOfCustomer(prisma: PrismaClient | Prisma.TransactionClient, tenantId: string, propertyId: string, customerId: string) {
  const property = await prisma.property.findFirst({ where: { id: propertyId, tenantId } });
  if (!property) throw new AppError(404, "NOT_FOUND", "Property not found");
  if (property.customerId !== customerId) {
    throw new AppError(400, "PROPERTY_CUSTOMER_MISMATCH", "The selected property does not belong to the selected customer");
  }
  return property;
}
