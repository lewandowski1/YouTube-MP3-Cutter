# Packs the extension and its helper into site\youtube-mp3-cutter.zip, the file the page's
# download link points to, and updates the version and size shown on the page. Run it again
# after changing the extension or the helper.
#
#   powershell -ExecutionPolicy Bypass -File site\make-zip.ps1

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem

$root = Split-Path $PSScriptRoot -Parent
$stage = Join-Path ([IO.Path]::GetTempPath()) "youtube-mp3-cutter-$([guid]::NewGuid())"
$package = Join-Path $stage 'youtube-mp3-cutter'
New-Item -ItemType Directory -Path (Join-Path $package 'host') -Force | Out-Null

# Only what a fresh install needs: no .venv, tools, config.json, registered manifest or log.
Copy-Item (Join-Path $root 'extension') $package -Recurse
foreach ($file in 'README.md', 'LICENSE', 'Install helper (Windows).cmd') {
    Copy-Item -LiteralPath (Join-Path $root $file) -Destination $package
}
foreach ($file in 'host.py', 'install.ps1', 'uninstall.ps1', 'run_host.bat') {
    Copy-Item (Join-Path $root "host\$file") (Join-Path $package 'host')
}
# The Mac and Linux scripts, with Unix line endings whatever an editor here saved them with:
# a "\r" at the end of "#!/bin/sh" stops a script from running at all.
foreach ($file in 'Install helper (Mac).command', 'host\install.sh', 'host\uninstall.sh', 'host\run_host.sh') {
    $text = [IO.File]::ReadAllText((Join-Path $root $file)) -replace "`r`n", "`n"
    [IO.File]::WriteAllText((Join-Path $package $file), $text, (New-Object Text.UTF8Encoding($false)))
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

# Marks the Mac and Linux scripts as executable, so "Install helper (Mac).command" can be
# double-clicked. Unzip tools (the Mac's included) read a file's Unix permissions only from an
# entry marked as made on Unix, and .NET here marks every entry as made on Windows, so both are set
# in the zip's central directory: one record per file, after the file data, that lists them all.
$bytes = [IO.File]::ReadAllBytes($zip)
$end = $bytes.Length - 22  # the end-of-central-directory record (this zip has no comment)
if ([BitConverter]::ToUInt32($bytes, $end) -ne 0x06054b50) { throw "Unexpected zip layout in $zip." }
$count = [BitConverter]::ToUInt16($bytes, $end + 10)
$offset = [BitConverter]::ToUInt32($bytes, $end + 16)
for ($i = 0; $i -lt $count; $i++) {
    if ([BitConverter]::ToUInt32($bytes, $offset) -ne 0x02014b50) { throw "Unexpected zip layout in $zip." }
    $nameLength = [BitConverter]::ToUInt16($bytes, $offset + 28)
    $extraLength = [BitConverter]::ToUInt16($bytes, $offset + 30)
    $commentLength = [BitConverter]::ToUInt16($bytes, $offset + 32)
    $name = [Text.Encoding]::UTF8.GetString($bytes, $offset + 46, $nameLength)
    if ($name -match '\.(command|sh)$') {
        $bytes[$offset + 5] = 3  # "version made by", high byte: Unix
        # External attributes: a regular file with rwxr-xr-x (0100755 = 0x81ED) in the upper two
        # bytes, little-endian.
        $bytes[$offset + 38] = 0
        $bytes[$offset + 39] = 0
        $bytes[$offset + 40] = 0xED
        $bytes[$offset + 41] = 0x81
    }
    $offset += 46 + $nameLength + $extraLength + $commentLength
}
[IO.File]::WriteAllBytes($zip, $bytes)

# Firefox: the extension folder alone, as store\youtube-mp3-cutter-firefox.zip, for Mozilla to
# sign (Firefox only installs signed add-ons). Its manifest.json gets what Firefox needs: an ID of
# its own (the helper's installer allows exactly this ID; it can't change once signed), version 140
# or later, the statement that it collects no data, and its background script as a plain script
# (Firefox has no service workers for extensions). Chrome's "key" is left out.
$gecko = @"
  "browser_specific_settings": {
    "gecko": {
      "id": "youtube-mp3-cutter@nikma.xyz",
      "strict_min_version": "140.0",
      "data_collection_permissions": { "required": ["none"] }
    }
  },
"@
$extensionDir = Join-Path $root 'extension'
$firefoxManifest = [IO.File]::ReadAllText((Join-Path $extensionDir 'manifest.json'))
$firefoxManifest = $firefoxManifest -replace '("manifest_version": 3,\r?\n)', "`$1$gecko`n"
$firefoxManifest = $firefoxManifest -replace '\r?\n\s*"key": "[^"]*",', ''
$firefoxManifest = $firefoxManifest -replace '"service_worker": "background.js"', '"scripts": ["background.js"]'
$firefoxZip = Join-Path $root 'store\youtube-mp3-cutter-firefox.zip'
New-Item -ItemType Directory -Path (Split-Path $firefoxZip) -Force | Out-Null
if (Test-Path $firefoxZip) { Remove-Item $firefoxZip }
$archive = [IO.Compression.ZipFile]::Open($firefoxZip, 'Create')
try {
    foreach ($file in Get-ChildItem $extensionDir -Recurse -File) {
        $name = $file.FullName.Substring($extensionDir.Length + 1).Replace('\', '/')
        if ($name -eq 'manifest.json') {
            $writer = New-Object IO.StreamWriter($archive.CreateEntry($name, 'Optimal').Open(), (New-Object Text.UTF8Encoding($false)))
            $writer.Write($firefoxManifest)
            $writer.Dispose()
        } else {
            [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $file.FullName, $name, 'Optimal') | Out-Null
        }
    }
} finally {
    $archive.Dispose()
}

# Keep the version (the one the popup shows) and size under the download button in step.
$version = (Get-Content (Join-Path $root 'extension\manifest.json') -Raw | ConvertFrom-Json).version
$size = [math]::Max(1, [math]::Round((Get-Item $zip).Length / 1KB))
$page = Join-Path $PSScriptRoot 'index.html'
$html = [IO.File]::ReadAllText($page)
$dot = [char]0x00B7 # the page's " · " separator; this file stays ASCII so Windows PowerShell reads it right
[IO.File]::WriteAllText($page, ($html -replace "(v[\d.]+ $dot )?zip, \d+ KB", "v$version $dot zip, $size KB"))
Write-Host "Wrote $zip (v$version, $size KB)"
