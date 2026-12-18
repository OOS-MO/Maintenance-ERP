// Detached test-database bootstrap. Started (detached) by the vitest
// global setup; owns an isolated embedded PostgreSQL for the test run
// on port 54330 (override with PG_TEST_PORT) and stops it on SIGTERM.
// Kept as plain .mjs on purpose: it runs under plain node, detached,
// with its output going to .pgtest/bootstrap.log (NEVER to the test
// runner's stdio - see TEST_REPORT.md for the vitest quirk).
import { rmSync, mkdirSync, appendFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const BASE_DIR = path.join(ROOT, ".pgtest");
let DATA_DIR = path.join(BASE_DIR, "pg");
const LOG = path.join(BASE_DIR, "bootstrap.log");
const PORT = Number(process.env.PG_TEST_PORT ?? 54330);
const DB = "oos_erp_test";

const log = (msg) => {
  try {
    appendFileSync(LOG, `${new Date().toISOString()} ${msg}\n`);
  } catch {}
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function portOpen(port, host = "127.0.0.1") {
  const net = await import("node:net");
  return new Promise((resolve) => {
    const s = net.connect(port, host, () => {
      s.end();
      resolve(true);
    });
    s.on("error", () => resolve(false));
    setTimeout(() => {
      s.destroy();
      resolve(false);
    }, 1500);
  });
}

let stopping = false;
async function main() {
  if (await portOpen(PORT)) {
    log("port already open - reusing existing instance");
  } else {
    // Windows: a killed instance can leave the old data dir locked by a
    // zombie process. Try a clean slate; if it cannot be removed, fall
    // back to a fresh, uniquely named data dir.
    try {
      rmSync(BASE_DIR, { recursive: true, force: true });
    } catch {
      DATA_DIR = path.join(BASE_DIR, `pg-${Date.now()}`);
      log(`old data dir locked - using ${DATA_DIR}`);
    }
    mkdirSync(BASE_DIR, { recursive: true });
    mkdirSync(DATA_DIR, { recursive: true });

    const { default: EmbeddedPostgres } = await import("embedded-postgres");
    const pg = new EmbeddedPostgres({
      databaseDir: DATA_DIR,
      user: "postgres",
      password: "postgres",
      port: PORT,
      persistent: false,
      // T5 (PART 04 §3): a UTF-8 database independent of the OS locale
      // (Arabic text must never fail on a Windows test run).
      initdbFlags: ["--encoding=UTF8", "--locale=C"],
    });
    await pg.initialise();
    await pg.start();
    try {
      await pg.createDatabase(DB);
    } catch (e) {
      if (!String(e).includes("already exists")) throw e;
    }
    log("embedded PostgreSQL started");

    const stop = async () => {
      if (stopping) return;
      stopping = true;
      try {
        await pg.stop();
      } catch {}
      log("stopped");
      process.exit(0);
    };
    process.on("SIGTERM", stop);
    process.on("SIGINT", stop);

    // keep alive
    log("bootstrap ready");
    setInterval(() => {}, 1 << 30);
  }
}

main().catch((e) => {
  log(`FATAL: ${e?.stack || e}`);
  process.exit(1);
});
