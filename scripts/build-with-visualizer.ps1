# Builds Wisp's installers with the lyrics visualizer bundled.
#
#   powershell -NoProfile -File scripts\build-with-visualizer.ps1 -Overlay <stanza-overlay package folder> [-- tauri build args]
#
# The overlay is the Stanza overlay for Windows (the stanza-windows repository, built with its package.ps1:
# dist\stanza-overlay). It is copied into src-tauri\visualizer\ (git-ignored) and bundled through
# src-tauri\tauri.visualizer.conf.json, so it installs to <Wisp>\visualizer\. Plain `npm run tauri build`
# (and CI) still builds Wisp without it.
param(
    [Parameter(Mandatory = $true)][string]$Overlay,
    [Parameter(ValueFromRemainingArguments = $true)][string[]]$TauriArgs
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$exe = Join-Path $Overlay 'stanza-overlay.exe'
if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) { throw "No stanza-overlay.exe in $Overlay (build it with stanza-windows\package.ps1)." }

$dest = Join-Path $root 'src-tauri\visualizer'
if (Test-Path -LiteralPath $dest) { Remove-Item -LiteralPath $dest -Recurse -Force }
Copy-Item -LiteralPath $Overlay -Destination $dest -Recurse
$count = (Get-ChildItem -LiteralPath $dest -Recurse -File).Count
Write-Host "copied the overlay package ($count files) to src-tauri\visualizer"

Push-Location $root
try {
    npm run tauri build -- --config src-tauri/tauri.visualizer.conf.json @TauriArgs
    if ($LASTEXITCODE) { throw "tauri build failed ($LASTEXITCODE)" }
} finally { Pop-Location }
