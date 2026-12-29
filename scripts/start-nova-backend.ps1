<#
.SYNOPSIS
    Starts the Nova AI FastAPI backend using the verified Python 3.12.13 interpreter
    and locked recovery site-packages without invoking blocked uv venv trampoline stubs.
.PARAMETER Port
    TCP port to bind on 127.0.0.1 (default: 8000).
.PARAMETER Reload
    Enable Uvicorn auto-reload for development.
#>
[CmdletBinding()]
param(
    [int]$Port = 8000,
    [switch]$Reload
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$BackendDir = Join-Path $RepoRoot 'apps\backend'
$EnvFile = Join-Path $BackendDir '.env'

if (-not (Test-Path $BackendDir)) {
    Write-Error "Backend directory not found: $BackendDir"
    exit 1
}

if (-not (Test-Path $EnvFile)) {
    Write-Warning "Backend .env file not found at $EnvFile. Startup may fail if JWT_SECRET_KEY is missing."
}

# Check whether port is already occupied to avoid duplicate backend processes
$ExistingListener = Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
if ($ExistingListener) {
    $PidList = ($ExistingListener | Select-Object -ExpandProperty OwningProcess -Unique) -join ', '
    Write-Output "Nova AI backend port 127.0.0.1:$Port is already in use (PID: $PidList). Not launching a duplicate process."
    exit 0
}

# Select verified Python 3.12 interpreter (prefers Astral base interpreter allowed by Application Control)
$PythonCandidates = @(
    $env:NOVA_PYTHON_EXE,
    (Join-Path $env:APPDATA 'uv\python\cpython-3.12.13-windows-x86_64-none\python.exe'),
    (Join-Path $env:APPDATA 'uv\python\cpython-3.12-windows-x86_64-none\python.exe')
) | Where-Object { $_ -and (Test-Path $_) }

$PythonExe = $null
foreach ($Candidate in $PythonCandidates) {
    try {
        $null = & $Candidate --version 2>$null
        if ($LASTEXITCODE -eq 0) {
            $PythonExe = $Candidate
            break
        }
    } catch {
        # Blocked by OS policy or inaccessible; continue to next candidate
    }
}

if (-not $PythonExe) {
    Write-Error "No accessible Python 3.12 interpreter found. Checked NOVA_PYTHON_EXE and Astral uv Python 3.12 installs."
    exit 1
}

# Resolve site-packages directory (prefers .venv-recovery, falls back to .venv if missing)
$RecoverySitePackages = Join-Path $BackendDir '.venv-recovery\Lib\site-packages'
$DefaultSitePackages = Join-Path $BackendDir '.venv\Lib\site-packages'
if (Test-Path $RecoverySitePackages) {
    $SitePackages = $RecoverySitePackages
} elseif (Test-Path $DefaultSitePackages) {
    $SitePackages = $DefaultSitePackages
} else {
    Write-Error "No backend site-packages found at .venv-recovery or .venv. Restore using uv sync --locked --no-dev --python <python3.12>."
    exit 1
}

$env:PYTHONPATH = "$BackendDir;$SitePackages"

# Verify required dependencies before launching (never silently installs or upgrades)
Write-Output "Using Python: $PythonExe"
Write-Output "Using packages: $SitePackages"
try {
    & $PythonExe -c "import fastapi, uvicorn, sqlalchemy, aiosqlite, httpx, jose, passlib, app.main" 2>$null
    if ($LASTEXITCODE -ne 0) {
        throw "Dependency import check returned exit code $LASTEXITCODE"
    }
} catch {
    Write-Error "Backend dependency verification failed: $($_.Exception.Message). Run uv sync --locked --no-dev with UV_PROJECT_ENVIRONMENT=$BackendDir\.venv-recovery."
    exit 1
}

$UvicornArgs = @('-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', "$Port")
if ($Reload) {
    $UvicornArgs += '--reload'
}

Write-Output "Starting Nova AI backend on http://127.0.0.1:$Port ..."
Push-Location $BackendDir
try {
    & $PythonExe @UvicornArgs
} finally {
    Pop-Location
}
