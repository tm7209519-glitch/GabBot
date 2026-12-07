# Dev stack guard: bring the backend or the web server back when either drops.
#
#   powershell -ExecutionPolicy Bypass -File scripts\dev-stack.ps1          # check, then keep watching
#   powershell -ExecutionPolicy Bypass -File scripts\dev-stack.ps1 -Once    # check and fix once, then exit
#
# The backend starts detached (scripts\dev-server-detached.mjs), so closing this
# window does not take it down.

param(
  [switch]$Once,
  [int]$IntervalSeconds = 15
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path (Join-Path $root "server\dev-server.ts"))) {
  throw "server\dev-server.ts not found under $root; run this from the project checkout"
}

function Test-Port([int]$port) {
  return [bool](Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue)
}

function Start-Backend {
  node (Join-Path $root "scripts\dev-server-detached.mjs") $root | Out-Null
  for ($i = 0; $i -lt 60; $i++) {
    Start-Sleep -Milliseconds 500
    if (Test-Port 8799) { return $true }
  }
  return $false
}

function Start-Web {
  $out = Join-Path $root ".tmp-vite.log"
  $err = Join-Path $root ".tmp-vite.log.err"
  Start-Process -FilePath "pnpm" -ArgumentList "dev" -WorkingDirectory $root `
    -RedirectStandardOutput $out -RedirectStandardError $err -WindowStyle Hidden | Out-Null
  for ($i = 0; $i -lt 60; $i++) {
    Start-Sleep -Milliseconds 500
    if (Test-Port 5199) { return $true }
  }
  return $false
}

do {
  if (Test-Port 8799) { $server = "backend 8799 up" }
  elseif (Start-Backend) { $server = "backend 8799 started" }
  else { $server = "backend 8799 FAILED (see .tmp-server.log.err)" }

  if (Test-Port 5199) { $web = "web 5199 up" }
  elseif (Start-Web) { $web = "web 5199 started" }
  else { $web = "web 5199 FAILED (see .tmp-vite.log.err)" }

  Write-Host ("[{0}] {1} | {2}" -f (Get-Date).ToString("HH:mm:ss"), $server, $web)
  if ($Once) { break }
  Start-Sleep -Seconds $IntervalSeconds
} while ($true)
