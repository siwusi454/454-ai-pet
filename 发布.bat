@echo off
title Release - Danmaku Assistant
cd /d "%~dp0"

set "PS=powershell"
where powershell >nul 2>&1 || set "PS=pwsh"

echo.
echo  ============================================
echo   One-click release: pack -^> upload -^> sync sources
echo  ============================================
echo.

%PS% -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\release.ps1" %*
if errorlevel 1 (
  echo.
  echo [FAILED] Release failed. See messages above.
) else (
  echo.
  echo Done.
)
echo.
pause
