<#
.SYNOPSIS
  Synthesizes a multi-resolution Windows Folio.ico (16..256 px) using Pillow
  (with ImageMagick fallback if available).
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$OutputIco
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$PyScript = Join-Path $PSScriptRoot "make_icon.py"
$python = Get-Command python -ErrorAction SilentlyContinue
if ($null -eq $python) {
  $python = Get-Command python3 -ErrorAction SilentlyContinue
}
if ($null -ne $python) {
  & $python.Source $PyScript $OutputIco
  if ($LASTEXITCODE -eq 0 -and (Test-Path $OutputIco)) {
    exit 0
  }
}

$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot "..\..\..")
$SourceSvg = Join-Path $RepoRoot "public\favicon.svg"
$magick = Get-Command magick -ErrorAction SilentlyContinue
if ($null -ne $magick -and (Test-Path $SourceSvg)) {
  & $magick.Source -background none -density 384 $SourceSvg -define icon:auto-resize=256,128,64,48,32,24,16 $OutputIco
  Write-Host "Synthesized $OutputIco via ImageMagick."
  exit 0
}

throw "Failed to synthesize $OutputIco. Install Python + Pillow (tests/requirements.txt) or ImageMagick."
