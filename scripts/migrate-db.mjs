// Migration generator for PART 08 (same procedure as PART 07):
//  1. start a clean embedded PostgreSQL on a scratch port
//  2. apply ALL existing migrations (prisma migrate deploy)
//  3. prisma migrate diff --from-url <clean db> --to-schema-datamodel <schema> --script
// Output goes to stdout; the caller writes it to the new migration folder.
import { rmSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA_DIR = path.join(ROOT, ".pgmigrate", "pg");
const PORT = Number(process.env.PG_MIGRATE_PORT ?? 54332);
const DB = "oos_migrate_base";

const { default: EmbeddedPostgres } = await import("embedded-postgres");
try { rmSync(path.join(ROOT, ".pgmigrate"), { recursive: true, force: true }); } catch {}
mkdirSync(DATA_DIR, { recursive: true });
const pg = new EmbeddedPostgres({
  databaseDir: DATA_DIR,
  user: "postgres",
  password: "postgres",
  port: PORT,
  persistent: false,
  initdbFlags: ["--encoding=UTF8", "--locale=C"],
});
await pg.initialise();
await pg.start();
try { await pg.createDatabase(DB); } catch (e) { if (!String(e).includes("already exists")) throw e; }
console.log(`READY postgresql://postgres:postgres@127.0.0.1:${PORT}/${DB}?schema=public`);
// keep alive until killed
setInterval(() => {}, 1 << 30);
