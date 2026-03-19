# evo-tls-proxy - Disable Script
# Requires: Run as Administrator
# Actions: Remove hosts entry, unset NODE_EXTRA_CA_CERTS, stop TLS proxy

$ErrorActionPreference = "Stop"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$HostsFile = "C:\Windows\System32\drivers\etc\hosts"
$HostsMarker = "# EvoRouter-TLS-Proxy"

# ── Check Admin ──
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
    Write-Host "[evo-tls-proxy] Requesting Administrator privileges..." -ForegroundColor Yellow
    Start-Process PowerShell -ArgumentList "-ExecutionPolicy Bypass -File `"$($MyInvocation.MyCommand.Path)`"" -Verb RunAs
    exit
}

Write-Host ""
Write-Host "========================================" -ForegroundColor Cyan
Write-Host "  EvoRouter TLS Proxy - DISABLE" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan
Write-Host ""

# ── Step 1: Remove hosts entry ──
Write-Host "[Step 1] Restoring hosts file..." -ForegroundColor Yellow
$hostsLines = Get-Content $HostsFile
$filtered = $hostsLines | Where-Object { $_ -notmatch [regex]::Escape($HostsMarker) }

if ($hostsLines.Count -ne $filtered.Count) {
    $filtered | Set-Content $HostsFile -Encoding ASCII
    Write-Host "  -> Removed EvoRouter-TLS-Proxy entry." -ForegroundColor Green
    ipconfig /flushdns | Out-Null
    Write-Host "  -> DNS cache flushed." -ForegroundColor Gray
} else {
    Write-Host "  -> No EvoRouter-TLS-Proxy entry found, nothing to remove." -ForegroundColor Gray
}

# ── Step 2: Unset NODE_EXTRA_CA_CERTS ──
Write-Host "[Step 2] Removing NODE_EXTRA_CA_CERTS environment variable..." -ForegroundColor Yellow
$currentVal = [Environment]::GetEnvironmentVariable("NODE_EXTRA_CA_CERTS", "User")
if ($currentVal) {
    [Environment]::SetEnvironmentVariable("NODE_EXTRA_CA_CERTS", $null, "User")
    $env:NODE_EXTRA_CA_CERTS = $null
    Write-Host "  -> Removed NODE_EXTRA_CA_CERTS (was: $currentVal)" -ForegroundColor Green

    # Restore backup if exists
    $backup = [Environment]::GetEnvironmentVariable("NODE_EXTRA_CA_CERTS_BACKUP", "User")
    if ($backup) {
        [Environment]::SetEnvironmentVariable("NODE_EXTRA_CA_CERTS", $backup, "User")
        [Environment]::SetEnvironmentVariable("NODE_EXTRA_CA_CERTS_BACKUP", $null, "User")
        Write-Host "  -> Restored previous value: $backup" -ForegroundColor Green
    }
} else {
    Write-Host "  -> NODE_EXTRA_CA_CERTS was not set, skipping." -ForegroundColor Gray
}

# ── Step 3: Stop TLS Proxy ──
Write-Host "[Step 3] Stopping TLS proxy process..." -ForegroundColor Yellow
$killed = $false
$nodeProcesses = Get-Process -Name "node" -ErrorAction SilentlyContinue
foreach ($proc in $nodeProcesses) {
    try {
        $cmdLine = (Get-CimInstance Win32_Process -Filter "ProcessId=$($proc.Id)" -ErrorAction SilentlyContinue).CommandLine
        if ($cmdLine -and $cmdLine -match "tls-proxy\.js") {
            Stop-Process -Id $proc.Id -Force
            Write-Host "  -> Stopped TLS proxy (PID: $($proc.Id))." -ForegroundColor Green
            $killed = $true
        }
    } catch { }
}
if (-not $killed) {
    Write-Host "  -> No TLS proxy process found." -ForegroundColor Gray
}

# ── Done ──
Write-Host ""
Write-Host "========================================" -ForegroundColor Green
Write-Host "  DISABLED SUCCESSFULLY" -ForegroundColor Green
Write-Host "========================================" -ForegroundColor Green
Write-Host ""
Write-Host "  api.anthropic.com now resolves to Anthropic's official servers." -ForegroundColor White
Write-Host "  If you need the proxy again, run enable.bat" -ForegroundColor Gray
Write-Host ""
Read-Host "Press Enter to close"
