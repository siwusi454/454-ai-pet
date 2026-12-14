@echo off
title Update Server  (port 8899)
cd /d "%~dp0"

set "NODE=%~dp0runtime\node.exe"
if not exist "%NODE%" set "NODE=node"

if not exist "%~dp0dist\update.json" (
  echo.
  echo [ERROR] dist\update.json not found.
  echo Run 打包.bat first to create dist\ .
  echo.
  pause
  exit /b 1
)

echo.
echo  ============================================
echo   Update server starting...
echo   Press Ctrl+C to stop
echo  ============================================
echo.

"%NODE%" "%~dp0tools\update-server.mjs"
echo.
pause
