# ============================================================
# OOS Maintenance ERP - database backup (PART 13)
#
# Dumps the application database with pg_dump (custom format) into
# ./backups (or -BackupDir), verifies the dump is not empty and prunes
# backups older than -KeepDays.
#
#   .\scripts\backup.ps1                        # uses $env:DATABASE_URL
#   .\scripts\backup.ps1 -DatabaseUrl "postgresql://user:pass@host:5432/oos_erp?schema=public"
#   .\scripts\backup.ps1 -KeepDays 14
#
# Requirements: PostgreSQL client tools (pg_dump) on PATH.
# The uploaded-files directory (UPLOAD_DIR) is NOT part of the
# database - see docs/BACKUP_RESTORE.md for the file-level copy.
# ============================================================
param(
    [string]$DatabaseUrl = $env:DATABASE_URL,
    [string]$BackupDir = (Join-Path $PSScriptRoot "..\backups"),
    [int]$KeepDays = 30
)

$ErrorActionPreference = "Stop"

if (-not $DatabaseUrl) {
    Write-Error "No database URL: pass -DatabaseUrl or set the DATABASE_URL environment variable (e.g. from .env)."
    exit 1
}

# --- locate pg_dump -----------------------------------------------------
$pgDump = Get-Command pg_dump -ErrorAction SilentlyContinue
if (-not $pgDump) {
    # common Windows install locations
    $candidates = @(
        "C:\Program Files\PostgreSQL\*\bin\pg_dump.exe"
    ) | ForEach-Object { Get-Item $_ -ErrorAction SilentlyContinue } | Sort-Object FullName -Descending
    if ($candidates) { $pgDump = $candidates[0].FullName } else {
        Write-Error "pg_dump not found on PATH. Install PostgreSQL client tools (https://www.postgresql.org/download/)."
        exit 1
    }
} else { $pgDump = $pgDump.Source }

# --- run the dump -------------------------------------------------------
if (-not (Test-Path $BackupDir)) { New-Item -ItemType Directory -Path $BackupDir | Out-Null }
$stamp = Get-Date -Format "yyyyMMdd_HHmmss"
$file = Join-Path $BackupDir "oos_erp_$stamp.dump"

Write-Host "[backup] dumping to $file ..."
& $pgDump --format=custom --file="$file" $DatabaseUrl
if ($LASTEXITCODE -ne 0) { Write-Error "pg_dump failed with exit code $LASTEXITCODE"; exit 1 }

$size = (Get-Item $file).Length
if ($size -lt 1024) { Write-Error "pg_dump produced a suspiciously small file ($size bytes) - treating this as a failure."; exit 1 }
Write-Host "[backup] done: $file ($([math]::Round($size / 1MB, 2)) MB)"

# --- prune old backups --------------------------------------------------
$cutoff = (Get-Date).AddDays(-$KeepDays)
Get-ChildItem $BackupDir -Filter "oos_erp_*.dump" |
    Where-Object { $_.LastWriteTime -lt $cutoff } |
    ForEach-Object {
        Write-Host "[backup] pruning old backup $($_.Name)"
        Remove-Item $_.FullName
    }

Write-Host "[backup] OK. Verify the restore at least weekly: .\scripts\restore-test.ps1"
