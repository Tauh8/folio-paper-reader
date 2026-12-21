<#
.SYNOPSIS
  Verifies the built Folio Windows bundle structure, runtime staging, licenses,
  absence of legacy/private files, and cross-platform bridge protocol parity.
#>
[CmdletBinding()]
param(
  [string]$BundleDir = ""
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$WinDir = Resolve-Path (Join-Path $PSScriptRoot "..")
$DesktopDir = Resolve-Path (Join-Path $WinDir "..")
$RepoRoot = Resolve-Path (Join-Path $DesktopDir "..")
if (-not $BundleDir) {
  $BundleDir = Join-Path $DesktopDir "build\Folio-win-x64"
}

Write-Host "==> Verifying Windows bundle: $BundleDir"

function Require-File([string]$Path) {
  if (-not (Test-Path -PathType Leaf $Path)) {
    throw "FAIL: missing file $Path"
  }
}

function Require-Dir([string]$Path) {
  if (-not (Test-Path -PathType Container $Path)) {
    throw "FAIL: missing directory $Path"
  }
}

Require-Dir $BundleDir
Require-File (Join-Path $BundleDir "Folio.exe")
Require-File (Join-Path $BundleDir "web\index.html")

$Runtime = Join-Path $BundleDir "runtime"
if (Test-Path $Runtime) {
  Require-File (Join-Path $Runtime "bin\folio.exe")
  Require-File (Join-Path $Runtime "lib\pdfium.dll")
  Require-File (Join-Path $Runtime "client\index.html")
  Require-File (Join-Path $Runtime "licenses\rust.txt")
  Require-Dir (Join-Path $Runtime "licenses\pdfium")

  if (Test-Path (Join-Path $Runtime "client\local-library")) {
    throw "FAIL: private local-library found in bundled runtime"
  }
  $bad = Get-ChildItem -Path $Runtime -Recurse -File -ErrorAction SilentlyContinue |
    Where-Object { $_.Extension -eq ".py" -or $_.Name -eq "reader.env" }
  if ($bad) {
    throw "FAIL: unexpected legacy/private files in runtime: $($bad.FullName -join ', ')"
  }
}

# Verify cross-platform bridge protocol parity across JSON spec, macOS Swift, Windows Rust, and Web TypeScript.
$nodeScript = @'
const fs = require("node:fs");
const path = require("node:path");
const root = process.argv[2];
const protocol = JSON.parse(fs.readFileSync(path.join(root, "desktop/shared/bridge-protocol.json"), "utf8"));
const swiftBridge = fs.readFileSync(path.join(root, "desktop/macos/Sources/NativeBridge.swift"), "utf8");
const winProtocol = fs.readFileSync(path.join(root, "desktop/windows/src/protocol.rs"), "utf8");
const webBridge = fs.readFileSync(path.join(root, "lib/desktop-bridge.ts"), "utf8");

for (const action of Object.keys(protocol.webToNativeActions)) {
  if (!swiftBridge.includes(`"${action}"`)) throw new Error(`NativeBridge.swift missing action: ${action}`);
  if (!winProtocol.includes(`"${action}"`)) throw new Error(`Windows protocol.rs missing action: ${action}`);
}
for (const event of Object.keys(protocol.nativeToWebEvents)) {
  if (!winProtocol.includes(`"${event}"`)) throw new Error(`Windows protocol.rs missing event: ${event}`);
}
for (const required of ["window.webkit?.messageHandlers?.folio", "window.chrome?.webview", "__FOLIO_DESKTOP_RECEIVE__"]) {
  if (!webBridge.includes(required)) throw new Error(`lib/desktop-bridge.ts missing hook: ${required}`);
}
console.log(`PASS: protocol parity verified (${Object.keys(protocol.webToNativeActions).length} actions, ${Object.keys(protocol.nativeToWebEvents).length} events)`);
'@

$nodeScript | node - $RepoRoot.Path
if ($LASTEXITCODE -ne 0) { throw "Protocol parity check failed" }

Write-Host "PASS: $BundleDir passed all Windows bundle, runtime, and protocol checks."
