// ============================================================
// List-query helper: pagination + whitelisted sorting for every
// PART 02 master-data list endpoint (search / filter / pagination /
// sorting requirements, PART 02 §11).
// ============================================================
import { z } from "zod";

export const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  sortBy: z.string().trim().max(40).optional(),
  sortDir: z.enum(["asc", "desc"]).default("asc"),
});

export type ListQuery = z.infer<typeof listQuerySchema>;

/**
 * Build a Prisma orderBy from a whitelisted column map.
 * Usage: buildOrderBy(list, { createdAt: "createdAt", code: "code" })
 */
export function buildOrderBy<T extends string>(
  q: { sortBy?: string; sortDir: "asc" | "desc" },
  columns: Record<T, string>
): Record<string, "asc" | "desc"> {
  const key = (q.sortBy && columns[q.sortBy as T]) || "createdAt";
  return { [key]: q.sortDir };
}

/** Skip/take for the parsed query. */
export function pageWindow(q: ListQuery) {
  return { skip: (q.page - 1) * q.limit, take: q.limit };
}

/**
 * Parse a JSON body against a zod schema. ZodErrors propagate to the
 * centralized error handler, which converts them to 400 VALIDATION_ERROR
 * with field-level details (same contract as PART 01 routes).
 */
export function parseBody<S extends z.ZodTypeAny>(schema: S, body: unknown): z.infer<S> {
  return schema.parse(body);
}
