@echo off
title Danmaku Assistant - DEV (auto restart)
cd /d "%~dp0"

set "NODE=%~dp0runtime\node.exe"
if not exist "%NODE%" set "NODE=node"

echo.
echo  ============================================
echo   DEV MODE: editing src\ or app\ auto-restarts
echo   Close this window or press Ctrl+C to stop
echo  ============================================
echo.

"%NODE%" "%~dp0tools\dev.mjs"
echo.
pause
