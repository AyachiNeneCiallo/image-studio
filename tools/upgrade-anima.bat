@echo off
setlocal
cd /d "%~dp0.."
powershell -NoProfile -ExecutionPolicy Bypass -File "tools\upgrade-anima.ps1" %*
echo.
pause