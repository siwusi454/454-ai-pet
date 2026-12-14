@echo off
title Pack - Danmaku Assistant
cd /d "%~dp0"

set "PS=powershell"
where powershell >nul 2>&1 || set "PS=pwsh"

echo Packing, please wait...
%PS% -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\pack.ps1" %*
if errorlevel 1 (
  echo.
  echo [FAILED] Packing failed. See messages above.
) else (
  echo.
  echo Done. Files are in dist\ folder.
)
echo.
pause
