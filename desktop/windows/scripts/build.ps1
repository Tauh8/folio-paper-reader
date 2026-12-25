<#
.SYNOPSIS
  Four-step pure-Rust Windows build pipeline mirroring desktop/macos/Scripts/build.sh:
    1. Optional frontend + Rust backend runtime build (-BuildWeb / -BundleRuntime)
    2. Multi-resolution Folio.ico synthesis
    3. Pure-Rust Win32 + Edge WebView2 native shell compilation (cargo --release)
    4. Portable folder / ZIP / Inno Setup installer assembly (+ optional signing)
#>
[CmdletBinding()]
param(
  [switch]$BuildWeb,
  [switch]$BundleRuntime,
  [switch]$Portable,
  [switch]$Installer,
  [ValidateSet("x64", "arm64")]
  [string]$Arch = "x64",
  [string]$Tag = "",
  [string]$SignThumbprint = ""
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$WinDir = Resolve-Path (Join-Path $PSScriptRoot "..")
$DesktopDir = Resolve-Path (Join-Path $WinDir "..")
$RepoRoot = Resolve-Path (Join-Path $DesktopDir "..")
$BuildDir = Join-Path $DesktopDir "build"
$DistDir = Join-Path $BuildDir "Folio-win-$Arch"

$PackageJson = Get-Content (Join-Path $RepoRoot "package.json") -Raw | ConvertFrom-Json
$Version = $PackageJson.version
$ReleaseTag = if ($Tag) { $Tag } else { "v$Version" }
$RustTarget = if ($Arch -eq "arm64") { "aarch64-pc-windows-msvc" } else { "x86_64-pc-windows-msvc" }

Write-Host "==> Building Folio Windows $ReleaseTag ($Arch / $RustTarget)"

# Step 1: Optional web client & Rust runtime staging
if ($BuildWeb -or $BundleRuntime) {
  Push-Location $RepoRoot
  try {
    if ($BuildWeb) {
      Write-Host "[1/4] Building desktop client (npm run typecheck && npm run desktop:client)..."
      npm run typecheck
      if ($LASTEXITCODE -ne 0) { throw "npm run typecheck failed" }
      npm run desktop:client
      if ($LASTEXITCODE -ne 0) { throw "npm run desktop:client failed" }
    } elseif (-not (Test-Path (Join-Path $BuildDir "client\index.html"))) {
      Write-Host "[1/4] Building desktop client (npm run desktop:client)..."
      npm run desktop:client
      if ($LASTEXITCODE -ne 0) { throw "npm run desktop:client failed" }
    }

    if ($BundleRuntime) {
      Write-Host "[1/4] Staging Rust service + PDFium runtime (scripts/build-runtime.py)..."
      python scripts/build-runtime.py
      if ($LASTEXITCODE -ne 0) { throw "scripts/build-runtime.py failed" }
    }
  } finally {
    Pop-Location
  }
} else {
  Write-Host "[1/4] Skipping web/runtime build (pass -BuildWeb / -BundleRuntime for standalone bundle)"
}

# Step 2: Icon synthesis
$IconPath = Join-Path $WinDir "Resources\Folio.ico"
Write-Host "[2/4] Preparing Windows icon ($IconPath)..."
& (Join-Path $PSScriptRoot "make_icon.ps1") -OutputIco $IconPath

# Step 3: Compile pure-Rust Win32 + WebView2 native shell
Write-Host "[3/4] Compiling pure-Rust Win32 + WebView2 shell ($RustTarget)..."
cargo build `
  --manifest-path (Join-Path $WinDir "Cargo.toml") `
  --release `
  --locked `
  --target $RustTarget
if ($LASTEXITCODE -ne 0) { throw "cargo build for Folio Windows shell failed" }

$ShellExe = Join-Path $WinDir "target\$RustTarget\release\Folio.exe"
if (-not (Test-Path $ShellExe)) {
  throw "Expected built shell executable at $ShellExe"
}

# Step 4: Assemble output bundle
Write-Host "[4/4] Assembling output bundle in $DistDir..."
Get-ChildItem -Path $BuildDir -Directory -Filter "tmp*" -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
if (Test-Path $DistDir) { Remove-Item -Recurse -Force $DistDir }
New-Item -ItemType Directory -Force -Path $DistDir | Out-Null

Copy-Item -Force $ShellExe (Join-Path $DistDir "Folio.exe")
Copy-Item -Recurse -Force (Join-Path $DesktopDir "shared\splash") (Join-Path $DistDir "web")

if ($BundleRuntime) {
  $RuntimeSrc = Join-Path $BuildDir "runtime"
  if (-not (Test-Path (Join-Path $RuntimeSrc "bin\folio.exe"))) {
    throw "Missing staged runtime at $RuntimeSrc"
  }
  Copy-Item -Recurse -Force $RuntimeSrc (Join-Path $DistDir "runtime")
}

$BundledExe = Join-Path $DistDir "Folio.exe"
if ($SignThumbprint) {
  $ToSign = @($BundledExe)
  $RuntimeExe = Join-Path $DistDir "runtime\bin\folio.exe"
  if (Test-Path $RuntimeExe) { $ToSign += $RuntimeExe }
  foreach ($f in $ToSign) {
    signtool sign /sha1 $SignThumbprint /fd SHA256 /tr http://timestamp.digicert.com /td SHA256 $f
    if ($LASTEXITCODE -ne 0) { throw "signtool failed for $f" }
  }
}

function Write-Sha256File([string]$FilePath) {
  $hash = (Get-FileHash -Algorithm SHA256 -Path $FilePath).Hash.ToLowerInvariant()
  $name = Split-Path -Leaf $FilePath
  Set-Content -Path "$FilePath.sha256" -Value "$hash  $name" -NoNewline -Encoding ascii
  Add-Content -Path "$FilePath.sha256" -Value "`n" -NoNewline -Encoding ascii
}

if ($Portable) {
  $ZipName = "Folio-$ReleaseTag-win-$Arch-portable.zip"
  $ZipPath = Join-Path $BuildDir $ZipName
  Get-ChildItem -Path $BuildDir -File -Filter "Folio-*-win-$Arch-portable.zip*" -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -ne $ZipName -and $_.Name -ne "$ZipName.sha256" } |
    Remove-Item -Force -ErrorAction SilentlyContinue
  if (Test-Path $ZipPath) { Remove-Item -Force $ZipPath }
  Compress-Archive -Path (Join-Path $DistDir "*") -DestinationPath $ZipPath
  Write-Sha256File $ZipPath
  Write-Host "✓ Created portable archive: $ZipPath"
}

if ($Installer) {
  $iscc = Get-Command iscc -ErrorAction SilentlyContinue
  if ($null -eq $iscc) {
    $candidates = @(
      "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
      "$env:ProgramFiles\Inno Setup 6\ISCC.exe",
      "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe"
    )
    foreach ($c in $candidates) {
      if (Test-Path $c) { $iscc = @{ Source = $c }; break }
    }
  }
  if ($null -eq $iscc) {
    throw "Inno Setup 6 (ISCC.exe) not found. Install Inno Setup 6 or omit -Installer."
  }

  $IssPath = Join-Path $WinDir "installer\Folio.iss"
  $OutName = "Folio-$ReleaseTag-win-$Arch-setup"
  Get-ChildItem -Path $BuildDir -File -Filter "Folio-*-win-$Arch-setup.exe*" -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -ne "$OutName.exe" -and $_.Name -ne "$OutName.exe.sha256" } |
    Remove-Item -Force -ErrorAction SilentlyContinue
  & $iscc.Source `
    "/DAppVersion=$Version" `
    "/DArch=$Arch" `
    "/DSourceDir=$DistDir" `
    "/DOutputDir=$BuildDir" `
    "/DOutputBaseFilename=$OutName" `
    "/DIconPath=$IconPath" `
    $IssPath
  if ($LASTEXITCODE -ne 0) { throw "ISCC installer build failed" }

  $SetupExe = Join-Path $BuildDir "$OutName.exe"
  if ($SignThumbprint -and (Test-Path $SetupExe)) {
    signtool sign /sha1 $SignThumbprint /fd SHA256 /tr http://timestamp.digicert.com /td SHA256 $SetupExe
    if ($LASTEXITCODE -ne 0) { throw "signtool failed for $SetupExe" }
  }
  Write-Sha256File $SetupExe
  Write-Host "✓ Created installer: $SetupExe"
}

Write-Host "✓ Built $BundledExe"
