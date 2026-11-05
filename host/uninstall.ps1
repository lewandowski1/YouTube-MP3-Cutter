# Unregisters the helper from Chrome. ffmpeg and the .venv folder are left in place;
# delete the project folder (and `winget uninstall Gyan.FFmpeg`) to remove everything.

$hostName = 'com.youtubecutter.host'
Remove-Item "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$hostName" -ErrorAction SilentlyContinue
Remove-Item (Join-Path $PSScriptRoot "$hostName.json") -ErrorAction SilentlyContinue
Write-Host 'Helper unregistered from Chrome.'
