param(
    [string]$DbUrl = $env:SUPABASE_DB_URL
)

$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($DbUrl)) {
    # Default local Supabase CLI PostgreSQL URL
    $DbUrl = "postgresql://postgres:postgres@127.0.0.1:54322/postgres"
}

$sqlFile = Join-Path $PSScriptRoot "..\supabase\tests\rls_security_tests.sql"
if (-not (Test-Path $sqlFile)) {
    throw "Missing SQL test file: $sqlFile"
}

$psql = Get-Command psql -ErrorAction SilentlyContinue
if ($psql) {
    Write-Host "Running RLS security tests via psql..."
    & $psql.Source $DbUrl -v ON_ERROR_STOP=1 -f $sqlFile
    if ($LASTEXITCODE -ne 0) {
        exit $LASTEXITCODE
    }
    Write-Host "RLS security tests PASSED."
    exit 0
}

$docker = Get-Command docker -ErrorAction SilentlyContinue
if ($docker) {
    $pgContainer = docker ps --filter "name=supabase_db_" --format "{{.Names}}" | Select-Object -First 1
    if ($pgContainer) {
        Write-Host "Running RLS security tests via docker exec ($pgContainer)..."
        Get-Content $sqlFile -Raw | docker exec -i $pgContainer psql -U postgres -d postgres -v ON_ERROR_STOP=1
        if ($LASTEXITCODE -ne 0) {
            exit $LASTEXITCODE
        }
        Write-Host "RLS security tests PASSED."
        exit 0
    }
}

throw "Neither psql nor a running supabase_db_* docker container was found. Start local Supabase (`supabase start`) or set SUPABASE_DB_URL."
