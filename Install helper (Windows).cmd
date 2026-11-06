@echo off
rem Installs (or updates) the helper app that YouTube MP3 Cutter downloads and cuts clips with.
rem Double-click it. It needs no administrator rights; see host\install.ps1 for what it does.
title YouTube MP3 Cutter helper
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0host\install.ps1"
echo.
pause
