# Folio - Automated Test Suite Runner (Backend + Frontend)
$ErrorActionPreference = "Continue"

Write-Host "==========================================" -ForegroundColor Cyan
Write-Host "Running Folio Full Test Suite" -ForegroundColor Cyan
Write-Host "==========================================" -ForegroundColor Cyan

$RootPath = $PSScriptRoot
$BackendPath = Join-Path $RootPath "backend"
$FrontendPath = Join-Path $RootPath "frontend"
# 1. Backend Pytest Suite
Write-Host "`n[1/4] Running Backend Pytest Suite..." -ForegroundColor Yellow
if (-not (Get-Command uv -ErrorAction SilentlyContinue)) {
    throw "uv is not installed. Install via: winget install astral-sh.uv"
}

# The suite runs against the local Postgres (docker-compose.yml service "db").
& docker compose -f (Join-Path $RootPath "docker-compose.yml") up -d --wait db
if ($LASTEXITCODE -ne 0) { throw "Could not start the test database. Is Docker running?" }

Push-Location $BackendPath
try {
    & uv run pytest
    if ($LASTEXITCODE -ne 0) { throw "Backend Pytest tests failed." }
} finally {
    Pop-Location
}

# 2. Frontend Vitest Suite
Write-Host "`n[2/4] Running Frontend Vitest Suite..." -ForegroundColor Yellow
Push-Location $FrontendPath
try {
    & npm.cmd test
    if ($LASTEXITCODE -ne 0) { throw "Frontend Vitest tests failed." }
} finally {
    Pop-Location
}

# 3. Frontend Lint (accessibility and React rules, see frontend/.oxlintrc.json)
Write-Host "`n[3/4] Running Frontend Lint..." -ForegroundColor Yellow
Push-Location $FrontendPath
try {
    & npm.cmd run lint
    if ($LASTEXITCODE -ne 0) { throw "Frontend lint failed." }
} finally {
    Pop-Location
}

# 4. Frontend TypeScript & Production Build Verification
Write-Host "`n[4/4] Running Frontend Typecheck & Production Build..." -ForegroundColor Yellow
Push-Location $FrontendPath
try {
    & npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw "Frontend build failed." }
} finally {
    Pop-Location
}

Write-Host "`n==========================================" -ForegroundColor Green
Write-Host "All Folio Tests & Builds Passed!" -ForegroundColor Green
Write-Host "==========================================" -ForegroundColor Green
