# ============================================================
# OOS Maintenance ERP - backup restore test (PART 13)
#
# Proves a backup actually restores:
#   1. pg_restore the dump (latest in .\backups, or -BackupFile)
#      into a scratch database (-ScratchDb, default oos_erp_restore_test)
#   2. prisma migrate deploy against the scratch database (must be a
#      no-op - a restored backup is already at the latest schema)
#   3. run the seed against the scratch database (must change NOTHING -
#      the seed is idempotent) and compare row counts before/after
#   4. print the row counts of the key tables
#   5. drop the scratch database (keep it with -KeepScratch)
#
#   .\scripts\restore-test.ps1
#   .\scripts\restore-test.ps1 -BackupFile .\backups\oos_erp_20261218_120000.dump
#
# Requirements: pg_dump client tools on PATH, Node.js 20+ in ./backend.
# ============================================================
param(
    [string]$DatabaseUrl = $env:DATABASE_URL,
    [string]$BackupFile = "",
    [string]$BackupDir = (Join-Path $PSScriptRoot "..\backups"),
    [string]$ScratchDb = "oos_erp_restore_test",
    [switch]$KeepScratch
)

$ErrorActionPreference = "Stop"

if (-not $DatabaseUrl) {
    Write-Error "No database URL: pass -DatabaseUrl or set the DATABASE_URL environment variable."
    exit 1
}

# --- locate client tools ------------------------------------------------
$pgRestore = Get-Command pg_restore -ErrorAction SilentlyContinue
$psql = Get-Command psql -ErrorAction SilentlyContinue
if (-not $pgRestore -or -not $psql) {
    $bin = "C:\Program Files\PostgreSQL\*\bin"
    $tools = Get-Item $bin -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | Select-Object -First 1
    if (-not $tools) { Write-Error "pg_restore / psql not found on PATH. Install PostgreSQL client tools."; exit 1 }
    if (-not $pgRestore) { $pgRestore = Join-Path $tools.FullName "pg_restore.exe" }
    if (-not $psql) { $psql = Join-Path $tools.FullName "psql.exe" }
} else { $pgRestore = $pgRestore.Source; $psql = $psql.Source }

# --- resolve the backup file -------------------------------------------
if (-not $BackupFile) {
    $latest = Get-ChildItem $BackupDir -Filter "oos_erp_*.dump" -ErrorAction SilentlyContinue |
        Where-Object { $_.Length -gt 0 } | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if (-not $latest) { Write-Error "No backup found in $BackupDir - run .\scripts\backup.ps1 first."; exit 1 }
    $BackupFile = $latest.FullName
}
if (-not (Test-Path $BackupFile)) { Write-Error "Backup file not found: $BackupFile"; exit 1 }
Write-Host "[restore-test] backup: $BackupFile ($([math]::Round((Get-Item $BackupFile).Length / 1MB, 2)) MB)"

# --- scratch database URL ----------------------------------------------
# admin URL: same server, connected to the "postgres" maintenance database
# scratch URL: same server + params, database swapped to -ScratchDb
$baseUrl = $DatabaseUrl.Split("?")[0].TrimEnd("/")
$queryPart = if ($DatabaseUrl.Contains("?")) { "?" + ($DatabaseUrl -split "\?", 2)[1] } else { "?schema=public" }
$adminUrl = $baseUrl -replace "/[^/]+$", "/postgres"
$scratchUrl = ($baseUrl -replace "/[^/]+$", "/$ScratchDb") + $queryPart
Write-Host "[restore-test] scratch url: $scratchUrl"

function Invoke-Psql([string]$Sql) {
    & $psql $scratchUrl -v ON_ERROR_STOP=1 -t -A -c $Sql
    if ($LASTEXITCODE -ne 0) { Write-Error "psql failed: $Sql"; exit 1 }
}

# --- recreate the scratch database --------------------------------------
Write-Host "[restore-test] dropping scratch database if it exists ..."
& $psql $adminUrl -v ON_ERROR_STOP=0 -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '$ScratchDb' AND pid <> pg_backend_pid();" | Out-Null
& $psql $adminUrl -v ON_ERROR_STOP=0 -c "DROP DATABASE IF EXISTS $ScratchDb WITH (FORCE);" | Out-Null
& $psql $adminUrl -v ON_ERROR_STOP=1 -c "CREATE DATABASE $ScratchDb;"
if ($LASTEXITCODE -ne 0) { Write-Error "Could not create the scratch database $ScratchDb"; exit 1 }

# --- restore ------------------------------------------------------------
Write-Host "[restore-test] restoring ..."
& $pgRestore --no-owner --no-privileges --dbname=$scratchUrl "$BackupFile"
if ($LASTEXITCODE -ne 0) { Write-Error "pg_restore failed with exit code $LASTEXITCODE"; exit 1 }
Write-Host "[restore-test] restore OK"

# --- schema check (migrate deploy must be a no-op) -----------------------
Write-Host "[restore-test] prisma migrate deploy against the scratch database (expect: all applied) ..."
Push-Location (Join-Path $PSScriptRoot "..\backend")
$env:DATABASE_URL = $scratchUrl
node node_modules/prisma/build/index.js migrate deploy
if ($LASTEXITCODE -ne 0) { Write-Error "prisma migrate deploy failed - the backup is not at the expected schema."; Pop-Location; exit 1 }
Pop-Location

# --- row counts before / after the idempotency check --------------------
$tables = @(
    "Tenant", "User", "Role", "Permission", "RolePermission", "Setting",
    "DocumentSequence", "Account", "PostingRule", "JournalEntry",
    "CustomerInvoice", "CustomerReceipt", "Payment", "SupplierBill",
    "StockReceipt", "StockIssue", "StockTransfer", "StockCount",
    "WorkOrder", "WorkOrderLabour", "Notification", "NotificationTemplate"
)
$union = ($tables | ForEach-Object { "SELECT '$_' AS t, COUNT(*)::text AS c FROM `"$_`"" }) -join " UNION ALL "

function Get-Counts { Invoke-Psql $union }

Write-Host "[restore-test] row counts (before seed):"
$before = Get-Counts
$before | ForEach-Object { Write-Host "  $_" }

Write-Host "[restore-test] running the seed against the scratch database (must change nothing) ..."
Push-Location (Join-Path $PSScriptRoot "..\backend")
node node_modules/tsx/dist/cli.mjs ../database/seeds/seed.ts
if ($LASTEXITCODE -ne 0) { Write-Error "The seed failed against the restored backup."; Pop-Location; exit 1 }
Pop-Location

$after = Get-Counts
$diff = Compare-Object $before $after
if ($diff) {
    Write-Warning "[restore-test] THE SEED CHANGED ROW COUNTS - the seed is not idempotent against this backup:"
    $diff | ForEach-Object { Write-Warning "  $($_.InputObject)" }
    exit 1
}
Write-Host "[restore-test] seed idempotency OK (row counts unchanged)"
Write-Host "[restore-test] row counts (final):"
$after | ForEach-Object { Write-Host "  $_" }

# --- cleanup -------------------------------------------------------------
if ($KeepScratch) {
    Write-Host "[restore-test] keeping the scratch database $ScratchDb"
} else {
    & $psql $adminUrl -v ON_ERROR_STOP=1 -c "DROP DATABASE $ScratchDb WITH (FORCE);"
    Write-Host "[restore-test] scratch database dropped"
}
Write-Host "[restore-test] OK - the backup restores cleanly."
