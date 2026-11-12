# Unregisters the helper from Chrome and Firefox. Its Python, ffmpeg and Deno are all inside this
# folder (in .venv and tools): delete the folder you unzipped to remove everything.

$hostName = 'com.youtubecutter.host'
Remove-Item "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$hostName" -ErrorAction SilentlyContinue
Remove-Item "HKCU:\Software\Mozilla\NativeMessagingHosts\$hostName" -ErrorAction SilentlyContinue
Remove-Item (Join-Path $PSScriptRoot "$hostName.json") -ErrorAction SilentlyContinue
Remove-Item (Join-Path $PSScriptRoot "$hostName.firefox.json") -ErrorAction SilentlyContinue
Write-Host 'Helper unregistered from Chrome and Firefox.'
