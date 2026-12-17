// ============================================================
// Environment configuration (validated with Zod).
// The project requires PostgreSQL; any non-postgres DATABASE_URL
// (e.g. sandbox-injected defaults) is discarded in favour of the
// repository .env file.
// ============================================================
import path from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { z } from "zod";

const configDir = path.dirname(fileURLToPath(import.meta.url));

// If the ambient DATABASE_URL is not a PostgreSQL URL, prefer the repo .env.
if (!(process.env.DATABASE_URL ?? "").startsWith("postgres")) {
  const envPath = path.resolve(configDir, "../../../.env");
  try {
    const parsed = dotenv.parse(readFileSync(envPath));
    if (parsed.DATABASE_URL) process.env.DATABASE_URL = parsed.DATABASE_URL;
    for (const [k, v] of Object.entries(parsed)) {
      if (k !== "DATABASE_URL" && !(k in process.env)) process.env[k] = v;
    }
  } catch {
    // no .env file - rely on ambient environment (production)
  }
}

const envSchema = z.object({
  DATABASE_URL: z.string().refine((s) => s.startsWith("postgres"), "DATABASE_URL must be a postgresql:// URL"),
  PORT: z.coerce.number().int().default(4000),
  HOST: z.string().default("127.0.0.1"),
  CORS_ORIGINS: z.string().default(""),
  JWT_ACCESS_SECRET: z.string().min(16, "JWT_ACCESS_SECRET must be at least 16 characters"),
  JWT_REFRESH_TTL_DAYS: z.coerce.number().default(7),
  UPLOAD_DIR: z.string().default("./uploads"),
  MAX_UPLOAD_MB: z.coerce.number().default(2),
  LOG_LEVEL: z.string().default("info"),
  NODE_ENV: z.string().default("development"),
  // NOTE: SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD are seed-time-only
  // variables consumed by database/seeds/seed.ts. They are deliberately
  // NOT part of the application environment: no insecure default exists
  // here anymore (PART 02 pre-implementation review, issue C).
  DISABLE_RATE_LIMIT: z.string().optional(),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error("Invalid environment configuration:");
  for (const issue of parsed.error.issues) console.error(`  - ${issue.path.join(".")}: ${issue.message}`);
  process.exit(1);
}

export const env = {
  ...parsed.data,
  rateLimitDisabled: parsed.data.DISABLE_RATE_LIMIT === "true",
  isProduction: parsed.data.NODE_ENV === "production",
  uploadDirAbs: path.resolve(process.cwd(), parsed.data.UPLOAD_DIR),
};
