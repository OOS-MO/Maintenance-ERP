// ============================================================
// Test database lifecycle manager (deterministic - runs OUTSIDE of
// vitest, unlike the flaky vitest globalSetup approach).
//
//   node tests/db-manager.mjs with <command...>  -> ensure DB, run command, stop DB
//   node tests/db-manager.mjs ensure            -> ensure DB is migrated + seeded
//   node tests/db-manager.mjs stop              -> stop the test DB
//
// Why: vitest 3.2 runs globalSetup concurrently with test-file
// collection; heavy child processes (embedded PostgreSQL bootstrap)
// racing collection makes vitest report "No test files found"
// nondeterministically. Managing the database BEFORE vitest starts
// removes the race entirely.
//
// T1 (PART 04 §3): all CLI tools are resolved from
// backend/node_modules/.bin (NOT the repo root), with .cmd shims on
// Windows, and the embedded PostgreSQL is stopped cross-platform
// (POSIX: signal the detached process group; Windows: taskkill the
// process tree).
// ============================================================
import { exec, execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { promisify } = require("util");
const run = promisify(execFile);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const BACKEND = path.join(ROOT, "backend");
const STATE_FILE = path.join(ROOT, ".pgtest", "state.json");
// PG_TEST_PORT lets a developer move the embedded test database when the
// default port is held by a stale process (Windows zombies).
const PORT = Number(process.env.PG_TEST_PORT ?? 54330);
const TEST_URL = `postgresql://postgres:postgres@127.0.0.1:${PORT}/oos_erp_test?schema=public`;

const IS_WIN = process.platform === "win32";

/** T1: resolve a CLI tool from backend/node_modules/.bin (.cmd shim
 * on Windows). The repo root has no prisma/tsx binaries on a clean
 * checkout - resolving from the root broke `npm test` even on Linux. */
function backendBin(tool) {
  return path.join(BACKEND, "node_modules", ".bin", IS_WIN ? `${tool}.cmd` : tool);
}

/** execFile a tool; on Windows .cmd shims must run through cmd.exe.
 *  T1b (PART 06): pass the tool path as its own argv entry (Node quotes
 *  arguments containing spaces itself); never embed quotes - cmd.exe
 *  then receives \"...\" literally and fails on paths with spaces. */
async function runTool(tool, args, opts) {
  if (IS_WIN) {
    const line = [backendBin(tool), ...args].map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(" ");
    await new Promise((resolve, reject) => {
      exec(line, { cwd: opts.cwd, env: opts.env, windowsHide: true, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (err) {
          err.stdout = stdout;
          err.stderr = stderr;
          reject(err);
        } else resolve({ stdout, stderr });
      });
    });
  } else {
    await run(backendBin(tool), args, opts);
  }
}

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
    }, 1000);
  });
}

async function ensureServer() {
  if (await portOpen(PORT)) {
    console.log("[test-db] reusing running instance on port", PORT);
    return null;
  }
  const child = spawn(process.execPath, [path.join(HERE, "pg-bootstrap.mjs")], {
    detached: true,
    stdio: "ignore",
  });
  child.unref();
  const deadline = Date.now() + 120_000;
  while (!(await portOpen(PORT))) {
    if (Date.now() > deadline) {
      throw new Error("Test database did not become ready within 120s - see .pgtest/bootstrap.log");
    }
    await sleep(300);
  }
  // state file written only after bootstrap (which recreates .pgtest)
  mkdirSync(path.join(ROOT, ".pgtest"), { recursive: true });
  writeFileSync(STATE_FILE, JSON.stringify({ pid: child.pid, startedAt: new Date().toISOString() }));
  console.log("[test-db] embedded PostgreSQL started on port", PORT);
  return child.pid;
}

async function migrateAndSeed() {
  const env = {
    ...process.env,
    DATABASE_URL: TEST_URL,
    SEED_ADMIN_EMAIL: "admin@test.local",
    SEED_ADMIN_PASSWORD: "TestAdmin@123!",
  };
  await runTool("prisma", ["migrate", "deploy"], { cwd: BACKEND, env });
  // The documented seed entry point (database/seeds/seed.ts) re-exports
  // backend/src/seed.ts - running it here proves T2 works end-to-end.
  await runTool("tsx", ["../database/seeds/seed.ts"], { cwd: BACKEND, env });
  console.log("[test-db] migrations applied, database seeded");
}

/** T1: stop the embedded PostgreSQL cross-platform.
 *  - POSIX: signal the detached process group (pg-bootstrap traps
 *    SIGTERM and stops PostgreSQL cleanly).
 *  - Windows: taskkill the process tree (the test data dir is
 *    non-persistent, so a hard stop is safe). */
async function stopServer() {
  let pid;
  try {
    if (existsSync(STATE_FILE)) {
      pid = JSON.parse(readFileSync(STATE_FILE, "utf8")).pid;
    }
  } catch {
    pid = undefined;
  }
  if (pid) {
    try {
      if (IS_WIN) {
        await run("taskkill", ["/PID", String(pid), "/T", "/F"]);
      } else {
        process.kill(-pid, "SIGTERM");
      }
      console.log("[test-db] stopped instance (pid " + pid + ")");
      return;
    } catch {
      // fall through to the platform fallback
    }
  }
  if (IS_WIN) {
    // Best-effort Windows fallback: no POSIX pkill here.
    console.log("[test-db] stop: no recorded pid - nothing to stop");
  } else {
    const { execSync } = await import("node:child_process");
    try {
      execSync("pkill -f 'pg-bootstrap.mjs' 2>/dev/null; pkill -f 'pgtest/pg' 2>/dev/null; true", { stdio: "ignore" });
      console.log("[test-db] stopped (fallback pkill)");
    } catch {}
  }
}

const cmd = process.argv[2];

if (cmd === "ensure") {
  await ensureServer();
  await migrateAndSeed();
} else if (cmd === "stop") {
  await stopServer();
} else if (cmd === "with") {
  await ensureServer();
  await migrateAndSeed();
  const childArgs = process.argv.slice(3);
  const proc = spawn(childArgs[0], childArgs.slice(1), {
    cwd: BACKEND,
    stdio: "inherit",
    env: { ...process.env, DATABASE_URL: TEST_URL },
  });
  const code = await new Promise((resolve) => {
    proc.on("exit", resolve);
  });
  await stopServer();
  process.exit(code ?? 1);
} else {
  console.log("Usage: node tests/db-manager.mjs with <command...> | ensure | stop");
  process.exit(1);
}
