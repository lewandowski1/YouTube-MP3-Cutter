# Packs the extension and its helper into site\youtube-mp3-cutter.zip, the file the page's
# download link points to, and updates the version and size shown on the page. Run it again
# after changing the extension or the helper.
#
#   powershell -ExecutionPolicy Bypass -File site\make-zip.ps1

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem

$root = Split-Path $PSScriptRoot -Parent
$stage = Join-Path ([IO.Path]::GetTempPath()) "youtube-mp3-cutter-$([guid]::NewGuid())"
$package = Join-Path $stage 'youtube-mp3-cutter'
New-Item -ItemType Directory -Path (Join-Path $package 'host') -Force | Out-Null

# Only what a fresh install needs: no .venv, config.json, registered manifest or log.
Copy-Item (Join-Path $root 'extension') $package -Recurse
Copy-Item (Join-Path $root 'README.md') $package
Copy-Item (Join-Path $root 'LICENSE') $package
foreach ($file in 'host.py', 'install.ps1', 'uninstall.ps1', 'run_host.bat') {
    Copy-Item (Join-Path $root "host\$file") (Join-Path $package 'host')
}
# The Mac and Linux scripts, with Unix line endings whatever an editor here saved them with:
# a "\r" at the end of "#!/bin/sh" stops a script from running at all.
foreach ($file in 'install.sh', 'uninstall.sh', 'run_host.sh') {
    $text = [IO.File]::ReadAllText((Join-Path $root "host\$file")) -replace "`r`n", "`n"
    [IO.File]::WriteAllText((Join-Path $package "host\$file"), $text, (New-Object Text.UTF8Encoding($false)))
}

$zip = Join-Path $PSScriptRoot 'youtube-mp3-cutter.zip'
if (Test-Path $zip) { Remove-Item $zip }
# Entries are added one by one so their names use "/", which every unzip tool understands
# (Windows PowerShell's CreateFromDirectory writes "\").
$archive = [IO.Compression.ZipFile]::Open($zip, 'Create')
try {
    foreach ($file in Get-ChildItem $package -Recurse -File) {
        $name = 'youtube-mp3-cutter/' + $file.FullName.Substring($package.Length + 1).Replace('\', '/')
        [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $file.FullName, $name, 'Optimal') | Out-Null
    }
} finally {
    $archive.Dispose()
}
Remove-Item $stage -Recurse -Force

# Keep the version (the one the popup shows) and size under the download button in step.
$version = (Get-Content (Join-Path $root 'extension\manifest.json') -Raw | ConvertFrom-Json).version
$size = [math]::Max(1, [math]::Round((Get-Item $zip).Length / 1KB))
$page = Join-Path $PSScriptRoot 'index.html'
$html = [IO.File]::ReadAllText($page)
$dot = [char]0x00B7 # the page's " · " separator; this file stays ASCII so Windows PowerShell reads it right
[IO.File]::WriteAllText($page, ($html -replace "(v[\d.]+ $dot )?zip, \d+ KB", "v$version $dot zip, $size KB"))
Write-Host "Wrote $zip (v$version, $size KB)"
