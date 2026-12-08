<#
.SYNOPSIS
  Four-step native Windows build pipeline mirroring desktop/macos/Scripts/build.sh:
    1. Optional web bundle build (-BuildWeb)
    2. Multi-resolution Folio.ico synthesis
    3. Native C++20 + Edge WebView2 compilation via CMake / MSVC
    4. Portable ZIP / installer assembly (+ optional Authenticode signing)
#>
[CmdletBinding()]
param(
  [switch]$BuildWeb,
  [switch]$Portable,
  [string]$WebView2SdkDir = $env:WEBVIEW2_SDK_DIR,
  [string]$Arch = "x64",
  [string]$SignThumbprint = ""
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$WinDir = Resolve-Path (Join-Path $PSScriptRoot "..")
$DesktopDir = Resolve-Path (Join-Path $WinDir "..")
$RepoRoot = Resolve-Path (Join-Path $DesktopDir "..")
$BuildDir = Join-Path $DesktopDir "build\windows-$Arch"
$DistDir = Join-Path $DesktopDir "build\Folio-win-$Arch"

$PackageJson = Get-Content (Join-Path $RepoRoot "package.json") -Raw | ConvertFrom-Json
$Version = $PackageJson.version

Write-Host "==> Building Folio Windows v$Version ($Arch)"

# Step 1: Optional web build
if ($BuildWeb) {
  Write-Host "[1/4] Building web workspace (npm run typecheck && npm run build)..."
  Push-Location $RepoRoot
  try {
    npm run typecheck
    npm run build
  } finally {
    Pop-Location
  }
} else {
  Write-Host "[1/4] Skipping web build (pass -BuildWeb to rebuild dist/)"
}

# Step 2: Icon synthesis
$IconPath = Join-Path $WinDir "Resources\Folio.ico"
Write-Host "[2/4] Preparing Windows icon ($IconPath)..."
& (Join-Path $PSScriptRoot "make_icon.ps1") -OutputIco $IconPath

# Step 3: CMake configure & Release build
Write-Host "[3/4] Compiling Win32 + WebView2 native shell..."
$cmakeArgs = @(
  "-S", $WinDir,
  "-B", $BuildDir,
  "-A", $Arch
)
if ($WebView2SdkDir) {
  $cmakeArgs += "-DWEBVIEW2_SDK_DIR=$WebView2SdkDir"
}

cmake @cmakeArgs
cmake --build $BuildDir --config Release

# Step 4: Assemble portable directory (+ optional signing & ZIP)
Write-Host "[4/4] Assembling output bundle..."
if (Test-Path $DistDir) { Remove-Item -Recurse -Force $DistDir }
New-Item -ItemType Directory -Force -Path $DistDir | Out-Null
Copy-Item -Recurse -Force (Join-Path $BuildDir "Release\*") $DistDir

$ExePath = Join-Path $DistDir "Folio.exe"
if ($SignThumbprint -and (Test-Path $ExePath)) {
  signtool sign /sha1 $SignThumbprint /fd SHA256 /tr http://timestamp.digicert.com /td SHA256 $ExePath
}

if ($Portable) {
  $ZipPath = Join-Path $DesktopDir "build\Folio-$Version-win-$Arch.zip"
  if (Test-Path $ZipPath) { Remove-Item -Force $ZipPath }
  Compress-Archive -Path (Join-Path $DistDir "*") -DestinationPath $ZipPath
  Write-Host "✓ Created portable archive: $ZipPath"
}

Write-Host "✓ Built $ExePath"
