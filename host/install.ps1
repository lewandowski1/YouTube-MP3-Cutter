# Sets up the helper app that the YouTube MP3 Cutter extension uses to download and cut audio.
# Safe to re-run: it also updates yt-dlp, which needs updating whenever YouTube changes something.
#
#   powershell -ExecutionPolicy Bypass -File host\install.ps1

$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$hostName = 'com.youtubecutter.host'
$extensionId = 'fkhbpcchgimkomopejfdihjokdmkafpn'  # fixed by the "key" in extension/manifest.json

function Find-Exe($name, $wingetPackage) {
    $cmd = Get-Command $name -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    # Freshly installed winget packages aren't on this session's PATH yet.
    Get-ChildItem "$env:LOCALAPPDATA\Microsoft\WinGet\Packages\$wingetPackage*" -Recurse -Filter "$name.exe" -ErrorAction SilentlyContinue |
        Select-Object -First 1 -ExpandProperty FullName
}

function Install-WithWinget($id) {
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
        throw "winget isn't available. Install $id manually, then re-run this script."
    }
    winget install --id $id -e --accept-source-agreements --accept-package-agreements
}

Write-Host '[1/4] Python environment + yt-dlp'
$venv = Join-Path $here '.venv'
$venvPython = Join-Path $venv 'Scripts\python.exe'
if (-not (Test-Path $venvPython)) {
    if (Get-Command py -ErrorAction SilentlyContinue) { & py -3 -m venv $venv }
    elseif (Get-Command python -ErrorAction SilentlyContinue) { & python -m venv $venv }
    else { throw 'Python 3.10+ is required. Install it (winget install Python.Python.3.13) and re-run.' }
    if ($LASTEXITCODE) { throw 'Creating the Python environment failed.' }
}
& $venvPython -m pip install --disable-pip-version-check --quiet --upgrade 'yt-dlp[default]'
if ($LASTEXITCODE) { throw 'Installing yt-dlp failed.' }

Write-Host '[2/4] ffmpeg'
$ffmpeg = Find-Exe 'ffmpeg' 'Gyan.FFmpeg'
if (-not $ffmpeg) {
    Install-WithWinget 'Gyan.FFmpeg'
    $ffmpeg = Find-Exe 'ffmpeg' 'Gyan.FFmpeg'
}
if (-not $ffmpeg) { throw "ffmpeg couldn't be found after installing it." }

Write-Host '[3/4] JavaScript runtime (yt-dlp needs one for YouTube)'
$deno = Find-Exe 'deno' 'DenoLand.Deno'
$node = Find-Exe 'node' 'OpenJS.NodeJS'
if (-not ($deno -or $node)) {
    Install-WithWinget 'DenoLand.Deno'
    $deno = Find-Exe 'deno' 'DenoLand.Deno'
}
$jsRuntime = if ($deno) { "deno:$deno" } elseif ($node) { "node:$node" } else { throw "Couldn't find Deno or Node.js." }

# Absolute paths, because Chrome starts the helper with the PATH it had when Chrome itself launched.
$configPath = Join-Path $here 'config.json'
$config = if (Test-Path $configPath) { Get-Content $configPath -Raw | ConvertFrom-Json } else { New-Object psobject }
$config | Add-Member -NotePropertyName ffmpeg -NotePropertyValue $ffmpeg -Force
$config | Add-Member -NotePropertyName js_runtime -NotePropertyValue $jsRuntime -Force
[IO.File]::WriteAllText($configPath, ($config | ConvertTo-Json))

Write-Host '[4/4] Registering the helper with Chrome'
$manifestPath = Join-Path $here "$hostName.json"
$manifest = [ordered]@{
    name            = $hostName
    description     = 'YouTube MP3 Cutter helper'
    path            = (Join-Path $here 'run_host.bat')
    type            = 'stdio'
    allowed_origins = @("chrome-extension://$extensionId/")
}
[IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json))
$key = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$hostName"
New-Item -Path $key -Force | Out-Null
Set-ItemProperty -Path $key -Name '(Default)' -Value $manifestPath

Write-Host ''
Write-Host "Done. ffmpeg: $ffmpeg"
Write-Host "      JS runtime: $jsRuntime"
Write-Host "Now load the extension folder in chrome://extensions (Developer mode > Load unpacked)."
