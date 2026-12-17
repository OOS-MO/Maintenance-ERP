// ============================================================
// OOS Maintenance ERP - Development database manager (sandbox)
//
// Master Instructions mandate PostgreSQL. The sandbox has no root
// access, so a system PostgreSQL cannot be installed. This script
// starts a REAL PostgreSQL instance (official binaries, user space,
// no root required) via the embedded-postgres package.
//
//   node scripts/dev-db.mjs start   -> start (idempotent, persistent data dir .pgdata)
//   node scripts/dev-db.mjs stop    -> stop
//   node scripts/dev-db.mjs status  -> is the port answering?
//
// Production deployments use a standard PostgreSQL server - see
// INSTALLATION.md and DEPLOYMENT_GUIDE.md.
// ============================================================
import { execFileSync, execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA_DIR = path.join(ROOT, ".pgdata", "pg");
const LOG_FILE = path.join(ROOT, ".logs", "postgres.log");
const PID_FILE = path.join(DATA_DIR, "postmaster.pid");
const PORT = 54329;
const USER = "postgres";
const PASSWORD = "postgres";
const DB_NAME = "oos_erp";

function portOpen(port, host = "127.0.0.1") {
  try {
    execFileSync(
      process.execPath,
      ["-e", `const n=require('net');const s=n.connect(${port},'${host}',()=>{s.end();process.exit(0)});s.on('error',()=>process.exit(1));setTimeout(()=>process.exit(1),1500);`],
      { stdio: "ignore", timeout: 2000 }
    );
    return true;
  } catch {
    return false;
  }
}

async function start() {
  mkdirSync(path.dirname(LOG_FILE), { recursive: true });

  if (portOpen(PORT)) {
    console.log(`[dev-db] PostgreSQL already answering on 127.0.0.1:${PORT} - nothing to do.`);
    return;
  }

  const { default: EmbeddedPostgres } = await import("embedded-postgres");
  mkdirSync(DATA_DIR, { recursive: true });
  const pg = new EmbeddedPostgres({
    databaseDir: DATA_DIR,
    user: USER,
    password: PASSWORD,
    port: PORT,
    persistent: true,
    // T5 (PART 04 §3, dev parity with tests/pg-bootstrap.mjs): a UTF-8
    // cluster independent of the OS locale (Arabic text on Windows).
    initdbFlags: ["--encoding=UTF8", "--locale=C"],
  });

  console.log("[dev-db] Starting embedded PostgreSQL…");
  // Only run initdb for a FRESH data directory; an existing cluster
  // (e.g. after an unclean shutdown) is started directly and recovers
  // from its WAL automatically.
  const fresh = !existsSync(path.join(DATA_DIR, "PG_VERSION"));
  if (fresh) {
    await pg.initialise();
  }
  await pg.start();
  if (fresh) {
    await pg.createDatabase(DB_NAME).catch((e) => {
      if (!String(e?.message || e).includes("already exists")) throw e;
    });
  }
  console.log(`[dev-db] PostgreSQL ready on 127.0.0.1:${PORT}, database: ${DB_NAME}`);
  console.log(`[dev-db] DATABASE_URL = postgresql://${USER}:${PASSWORD}@127.0.0.1:${PORT}/${DB_NAME}?schema=public`);

  // Keep a marker with the pid so `stop` can kill it even if this
  // script's process ends (embedded-postgres spawns detached).
  writeFileSync(path.join(DATA_DIR, "dev-db.json"), JSON.stringify({ port: PORT, startedAt: new Date().toISOString() }));

  // Detect the postgres server pid from the data dir and record it.
  try {
    const pidFileContent = readFileSync(PID_FILE, "utf8").trim();
    const pid = pidFileContent.split("\n")[0];
    writeFileSync(path.join(DATA_DIR, "dev-db.pid"), pid);
  } catch {
    // pid file not present (yet); stopping still works via pgctl or pkill
  }

  // Log current status
  execSync(`echo "[dev-db] running (data dir: ${DATA_DIR})" >> "${LOG_FILE}"`);
  // Do NOT await pg.stop() - leave the server running for the dev session.
  // Detach so node can exit while postgres keeps running.
  process.exit(0);
}

function stop() {
  if (!portOpen(PORT)) {
    console.log("[dev-db] PostgreSQL is not running.");
    return;
  }
  try {
    const pid = readFileSync(path.join(DATA_DIR, "dev-db.pid"), "utf8").trim();
    process.kill(Number(pid), "SIGTERM");
    console.log(`[dev-db] Sent SIGTERM to postgres (pid ${pid}).`);
  } catch {
    execSync("pkill -u $(whoami) -f 'postgres.*pgdata' || true", { stdio: "inherit" });
    console.log("[dev-db] Attempted graceful pkill of embedded postgres.");
  }
}

const cmd = process.argv[2] || "status";
if (cmd === "start") {
  start();
} else if (cmd === "stop") {
  stop();
} else {
  console.log(portOpen(PORT) ? `[dev-db] PostgreSQL is RUNNING on 127.0.0.1:${PORT}` : "[dev-db] PostgreSQL is STOPPED");
  console.log(`Usage: node scripts/dev-db.mjs start|stop|status`);
}
