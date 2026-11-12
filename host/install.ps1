# Sets up the helper app that the YouTube MP3 Cutter extension uses to download and cut clips.
# Double-click "Install helper (Windows).cmd" in the folder above to run it, or:
#
#   powershell -ExecutionPolicy Bypass -File host\install.ps1 [-NoOpen]
#
# Everything the helper needs goes into this folder: uv (which fetches the rest), its own Python,
# yt-dlp, ffmpeg and Deno. Nothing has to be installed first, and it needs no administrator rights.
# Safe to re-run: it also updates yt-dlp, which needs updating whenever YouTube changes something.
# At the end it opens Chrome's extensions page and the extension folder, unless -NoOpen is given.

param([switch]$NoOpen)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'  # Invoke-WebRequest is much slower with its progress bar
$here = $PSScriptRoot
$root = Split-Path $here -Parent
$tools = Join-Path $here 'tools'
$hostName = 'com.youtubecutter.host'
$extensionId = 'fkhbpcchgimkomopejfdihjokdmkafpn'  # fixed by the "key" in extension/manifest.json
$firefoxId = 'youtube-mp3-cutter@nikma.xyz'         # the Firefox build's ID (see site\make-zip.ps1)

trap {
    Write-Host ''
    Write-Host "Installing the helper failed: $_" -ForegroundColor Red
    exit 1
}

# Older Windows PowerShell setups don't offer TLS 1.2 by default, and GitHub requires it.
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

# A downloaded zip marks every file in it as "from the internet". Clear that mark, so Windows
# doesn't stop Chrome from starting the helper.
Get-ChildItem $root -Recurse -File | Unblock-File

# Whether a Python runs at all: a .venv whose Python was removed doesn't, and is then made afresh.
function Test-Python($path) {
    if (-not (Test-Path $path)) { return $false }
    try { $out = & $path -c 'import sys; print(sys.version_info >= (3, 10))' 2>$null } catch { return $false }
    return ($out -eq 'True')
}

Write-Host '[1/4] uv (it fetches Python and the rest)'
$uvDir = Join-Path $tools 'uv'
$uv = Join-Path $uvDir 'uv.exe'
if (-not (Test-Path $uv)) {
    $zip = Join-Path ([IO.Path]::GetTempPath()) "uv-$([guid]::NewGuid()).zip"
    $unpacked = Join-Path ([IO.Path]::GetTempPath()) "uv-$([guid]::NewGuid())"
    # The x86_64 build on ARM PCs too, where it runs emulated: Deno has no Windows ARM build.
    try {
        Invoke-WebRequest 'https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-pc-windows-msvc.zip' -OutFile $zip -UseBasicParsing
    } catch {
        throw "Downloading uv failed. Check the internet connection, then run this again. ($($_.Exception.Message))"
    }
    Expand-Archive $zip $unpacked -Force
    New-Item -ItemType Directory -Path $uvDir -Force | Out-Null
    Get-ChildItem $unpacked -Recurse -Filter '*.exe' | Copy-Item -Destination $uvDir
    Remove-Item $zip, $unpacked -Recurse -Force
    if (-not (Test-Path $uv)) { throw "uv.exe wasn't in the download." }
}

# Python goes in this folder too, and uv keeps no download cache, so nothing is left elsewhere.
$env:UV_PYTHON_INSTALL_DIR = Join-Path $tools 'python'
$env:UV_PYTHON_PREFERENCE = 'only-managed'
$env:UV_NO_CACHE = '1'

Write-Host '[2/4] Python'
$venv = Join-Path $here '.venv'
$python = Join-Path $venv 'Scripts\python.exe'
if (-not (Test-Python $python)) {
    if (Test-Path $venv) { Remove-Item $venv -Recurse -Force }
    & $uv python install 3.13 --quiet
    if ($LASTEXITCODE) { throw 'Downloading Python failed.' }
    $base = & $uv python find --system 3.13 | Select-Object -Last 1
    # Python's own venv rather than `uv venv`: Windows 11's Smart App Control blocks the launcher
    # that uv puts in a venv, but not Python's.
    & $base -m venv --without-pip $venv
    if ($LASTEXITCODE -or -not (Test-Python $python)) { throw 'Setting up Python failed.' }
}

# Deno is the JavaScript runtime that yt-dlp needs for YouTube.
Write-Host '[3/4] yt-dlp, ffmpeg and Deno (about 100 MB the first time)'
& $uv pip install --python $python --upgrade 'yt-dlp[default]' imageio-ffmpeg deno
if ($LASTEXITCODE) { throw 'Installing yt-dlp, ffmpeg and Deno failed.' }
$ffmpeg = & $python -c 'import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())' | Select-Object -Last 1
if (-not ($ffmpeg -and (Test-Path $ffmpeg))) { throw "ffmpeg couldn't be found after installing it." }
$deno = Join-Path $venv 'Scripts\deno.exe'
if (-not (Test-Path $deno)) { throw "Deno couldn't be found after installing it." }

# Absolute paths, because Chrome starts the helper with the PATH it had when Chrome itself launched.
$configPath = Join-Path $here 'config.json'
$config = if (Test-Path $configPath) { Get-Content $configPath -Raw | ConvertFrom-Json } else { New-Object psobject }
$config | Add-Member -NotePropertyName ffmpeg -NotePropertyValue $ffmpeg -Force
$config | Add-Member -NotePropertyName js_runtime -NotePropertyValue "deno:$deno" -Force
[IO.File]::WriteAllText($configPath, ($config | ConvertTo-Json))

Write-Host '[4/4] Registering the helper with Chrome and Firefox'
# Each browser finds the helper through a registry key that points at a small file naming the
# helper and the one extension allowed to start it.
function Register-Helper($file, $registryKey, $allowKey, $allowed) {
    $manifest = [ordered]@{
        name        = $hostName
        description = 'YouTube MP3 Cutter helper'
        path        = (Join-Path $here 'run_host.bat')
        type        = 'stdio'
        $allowKey   = @($allowed)
    }
    $manifestPath = Join-Path $here $file
    [IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json))
    New-Item -Path $registryKey -Force | Out-Null
    Set-ItemProperty -Path $registryKey -Name '(Default)' -Value $manifestPath
}
Register-Helper "$hostName.json" "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$hostName" 'allowed_origins' "chrome-extension://$extensionId/"
Register-Helper "$hostName.firefox.json" "HKCU:\Software\Mozilla\NativeMessagingHosts\$hostName" 'allowed_extensions' $firefoxId

Write-Host ''
Write-Host 'Done: the helper is installed.' -ForegroundColor Green
if ($NoOpen) { exit 0 }

# Chrome's part comes next: loading the extension folder. Show that folder, copy its location for
# the folder picker, and open Chrome's extensions page.
$extension = Join-Path $root 'extension'
try { Set-Clipboard -Value $extension } catch {}
Start-Process explorer.exe "/select,`"$extension`""
try { Start-Process chrome 'chrome://extensions' } catch {}
Write-Host ''
Write-Host 'Now add the extension to Chrome, on its extensions page (it just opened):'
Write-Host '  1. Turn on Developer mode, in the top-right corner.'
Write-Host '  2. Click Load unpacked and choose the "extension" folder. It''s selected in the window'
Write-Host '     that just opened, and its location is copied: you can paste it into the picker.'
