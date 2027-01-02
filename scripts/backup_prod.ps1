# Nightly online SQLite backup + integrity verification for Prod Docker container.
# Schedule via Windows Task Scheduler (e.g. daily at 03:00 AM):
#   Program:   powershell.exe
#   Arguments: -ExecutionPolicy Bypass -File "C:\CookbookApp\CookBook-App\scripts\backup_prod.ps1"

param(
    [string]$ProdDir = "C:\CookbookApp\CookBook-App",
    [int]$Keep = 30
)

$ErrorActionPreference = "Stop"
Push-Location $ProdDir
try {
    docker compose exec -T cookbook python backend/backup_db.py --keep $Keep
    if ($LASTEXITCODE -ne 0) {
        throw "Backup command exited with code $LASTEXITCODE"
    }
} finally {
    Pop-Location
}
