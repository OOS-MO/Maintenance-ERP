// Prisma CLI configuration for the OOS Maintenance ERP monorepo.
// Schema lives in database/schema/, migrations in database/migrations/
// (as mandated by the delivery structure in Master Instructions §13).
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { defineConfig } from "prisma/config";

// Load the repo-root .env following standard precedence:
// - a valid DATABASE_URL from the environment always wins (production,
//   CI, test runs that spawn this CLI with an explicit URL);
// - the .env file is the fallback;
// - sandbox-injected non-postgres defaults (e.g. file: URLs) are
//   discarded - this project requires PostgreSQL.
const configDir = path.dirname(fileURLToPath(import.meta.url));
const parsed = dotenv.config({ path: path.resolve(configDir, "../.env") });
if (!(process.env.DATABASE_URL ?? "").startsWith("postgres") && parsed.parsed?.DATABASE_URL) {
  process.env.DATABASE_URL = parsed.parsed.DATABASE_URL;
}

export default defineConfig({
  schema: path.resolve(configDir, "../database/schema/schema.prisma"),
  migrations: {
    path: path.resolve(configDir, "../database/migrations"),
  },
});
