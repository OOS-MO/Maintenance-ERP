# BACKUP & RESTORE — OOS Maintenance ERP

_Part 13 (Hardening). Scripts: `scripts/backup.ps1` and
`scripts/restore-test.ps1` (PowerShell, PostgreSQL client tools on PATH)._

## What needs backing up

| Asset | Location | Covered by `backup.ps1` |
|---|---|--- |
| All business + accounting data | PostgreSQL database (`DATABASE_URL`) | yes (`pg_dump --format=custom`) |
| Uploaded files (logos, payment proofs, ...) | `UPLOAD_DIR` (default `backend/uploads/`) | **no** — copy the directory separately |
| Environment / secrets (`.env`) | server filesystem | **no** — keep a copy in your secret manager (never in plain backups of the repo) |

## Backup

```powershell
# from the repo root (uses DATABASE_URL from the environment / .env)
.\scripts\backup.ps1

# explicit connection + retention
.\scripts\backup.ps1 -DatabaseUrl "postgresql://user:pass@dbhost:5432/oos_erp?schema=public" -KeepDays 14
```

- Custom-format dump (`pg_dump -Fc`) into `backups/oos_erp_<timestamp>.dump`,
  verified non-empty; backups older than `-KeepDays` (default 30) are pruned.
- Schedule daily via Task Scheduler / cron-on-PowerShell; the dump is a
  single file — copy it off-host (object storage, NAS) the usual way.

**Recommended cadence:** daily backup, weekly `restore-test.ps1` run.

## Restore test (why: an untested backup is not a backup)

```powershell
.\scripts\restore-test.ps1                       # latest backup in .\backups
.\scripts\restore-test.ps1 -BackupFile .\backups\oos_erp_20261218_120000.dump
.\scripts\restore-test.ps1 -KeepScratch         # keep the scratch DB for inspection
```

The script proves, end to end:

1. `pg_restore` into a **scratch database** (`oos_erp_restore_test`) —
   your production database is never touched;
2. `prisma migrate deploy` against the scratch database succeeds and
   finds nothing to do (the backup is at the latest schema);
3. the **seed runs idempotently** against the restored data — row counts
   of the key tables must be **identical before and after** (any drift is
   reported as a failure);
4. row counts of the key tables are printed for eyeballing;
5. the scratch database is dropped (`-KeepScratch` to keep it).

## Restoring for real (disaster recovery)

```powershell
# 1. restore the dump into a fresh database
psql "postgresql://<admin>@host/postgres" -c "CREATE DATABASE oos_erp;"
pg_restore --no-owner --no-privileges --dbname="postgresql://<user>@host/oos_erp?schema=public" .\backups\oos_erp_<stamp>.dump

# 2. point DATABASE_URL at it, start the app (no migrations or seed needed -
#    the dump already contains schema + data; the seed is idempotent if run)

# 3. restore the uploads directory from your file-level backup
```

## Notes & limitations

- Point-in-time recovery (WAL archiving) is out of scope here; with
  `pg_dump` alone the RPO equals your backup interval (recommend daily).
- The scripts are PowerShell (the primary development environment is
  Windows); the equivalent POSIX commands are trivially derivable from
  the `pg_dump` / `pg_restore` lines.
- `restore-test.ps1` restores with `--no-owner --no-privileges` — the
  production grants must be re-checked after a cross-user restore.
- Encrypted-at-rest backup storage (or `age`/`gpg` on the dump file) is
  the operator's responsibility; the dump contains all business data.
