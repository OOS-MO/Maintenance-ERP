// Document numbering service (Master Instructions §7: Document Numbering).
//
// Allocation is a single atomic UPDATE ... RETURNING so concurrent
// callers can never receive the same number. Optional periodic reset
// (YEARLY / MONTHLY) restarts the counter when the period changes.
import type { FastifyInstance } from "fastify";
import { AppError } from "../plugins/errors.js";

export function resetPeriod(policy: "NEVER" | "YEARLY" | "MONTHLY", date = new Date()): string {
  const y = date.getUTCFullYear();
  if (policy === "YEARLY") return String(y);
  if (policy === "MONTHLY") return `${y}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
  return "NEVER"; // constant -> never differs -> no reset
}

export async function allocateDocumentNumber(
  app: FastifyInstance,
  tenantId: string,
  docType: string,
  date = new Date()
): Promise<string> {
  const seq = await app.prisma.documentSequence.findUnique({
    where: { tenantId_docType: { tenantId, docType } },
  });
  if (!seq) throw new AppError(404, "SEQUENCE_NOT_FOUND", `No document sequence configured for ${docType}`);

  const period = resetPeriod(seq.resetPolicy, date);
  const rows = await app.prisma.$queryRaw<{ prefix: string; padding: number; allocated: number }[]>`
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
