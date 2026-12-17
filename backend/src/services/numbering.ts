// Document numbering service (Master Instructions §7: Document Numbering).
//
// Allocation is a single atomic UPDATE ... RETURNING so concurrent
// callers can never receive the same number. Optional periodic reset
// (YEARLY / MONTHLY) restarts the counter when the period changes.
//
// T7 (PART 04 §3): the period is computed in the company's configured
// timezone (`localization.timezone`, default Africa/Cairo), not in UTC.
// A YEARLY sequence allocated at 2026-01-01 00:30 Cairo (22:30 UTC on
// 2025-12-31) must already reset. The timezone is read lazily - only for
// YEARLY/MONTHLY sequences - so NEVER sequences never touch settings.
// If localization settings are missing entirely (e.g. an isolated test
// tenant), the documented fallback is UTC.
import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import { AppError } from "../plugins/errors.js";
import { getLocalizationSettings } from "./settings.js";

/** Period label for a reset policy at a given instant in `timezone`.
 * Pure function (unit-tested): NEVER -> constant, YEARLY -> "2026",
 * MONTHLY -> "2026-01". */
export function resetPeriod(
  policy: "NEVER" | "YEARLY" | "MONTHLY",
  date = new Date(),
  timezone = "UTC"
): string {
  if (policy === "NEVER") return "NEVER"; // constant -> never differs -> no reset
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    ...(policy === "MONTHLY" ? { month: "2-digit" } : {}),
  });
  const parts = fmt.formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const y = get("year");
  if (policy === "YEARLY") return y;
  return `${y}-${get("month")}`;
}

/** Resolve the company timezone for numbering, with the documented
 * UTC fallback when localization settings are not configured. */
async function numberingTimezone(app: FastifyInstance, tenantId: string): Promise<string> {
  try {
    return (await getLocalizationSettings(app, tenantId)).timezone;
  } catch {
    return "UTC";
  }
}

export async function allocateDocumentNumber(
  app: FastifyInstance,
  tenantId: string,
  docType: string,
  date = new Date(),
  tx?: Prisma.TransactionClient
): Promise<string> {
  // PART 05: optional transaction client - journal numbers are allocated
  // INSIDE the posting transaction (same atomicity guarantee as PART 04).
  const db = tx ?? app.prisma;
  const seq = await db.documentSequence.findUnique({
    where: { tenantId_docType: { tenantId, docType } },
  });
  if (!seq) throw new AppError(404, "SEQUENCE_NOT_FOUND", `No document sequence configured for ${docType}`);

  let period = "NEVER";
  if (seq.resetPolicy !== "NEVER") {
    period = resetPeriod(seq.resetPolicy, date, await numberingTimezone(app, tenantId));
  }
  const rows = await db.$queryRaw<{ prefix: string; padding: number; allocated: number }[]>`
    UPDATE "DocumentSequence" SET
      "nextNumber" = (
        CASE
          WHEN "resetPolicy" <> 'NEVER' AND ("lastResetPeriod" IS NULL OR "lastResetPeriod" <> ${period})
          THEN 1
          ELSE "nextNumber"
        END
      ) + 1,
      "lastResetPeriod" = ${period},
      "updatedAt" = now()
    WHERE "tenantId" = ${tenantId} AND "docType" = ${docType}
    RETURNING "prefix", "padding", ("nextNumber" - 1) AS "allocated"`;

  const row = rows[0];
  if (!row) throw new AppError(404, "SEQUENCE_NOT_FOUND", `No document sequence configured for ${docType}`);
  return `${row.prefix}-${String(row.allocated).padStart(row.padding, "0")}`;
}
