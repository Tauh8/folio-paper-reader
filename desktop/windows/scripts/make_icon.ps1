<#
.SYNOPSIS
  Synthesizes a multi-resolution Windows Folio.ico (16, 24, 32, 48, 64, 128, 256 px)
  from public/favicon.svg for embedding into Folio.rc.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$OutputIco
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot "..\..\..")
$SourceSvg = Join-Path $RepoRoot "public\favicon.svg"

if (-not (Test-Path $SourceSvg)) {
  throw "Missing brand source SVG: $SourceSvg"
}

$magick = Get-Command magick -ErrorAction SilentlyContinue
if ($null -ne $magick) {
  & $magick.Source -background none -density 384 $SourceSvg -define icon:auto-resize=256,128,64,48,32,24,16 $OutputIco
  Write-Host "Synthesized $OutputIco via ImageMagick."
  exit 0
}

Write-Warning "ImageMagick ('magick') not found; skipping Folio.ico generation. Install ImageMagick or provide $OutputIco manually."
exit 0
