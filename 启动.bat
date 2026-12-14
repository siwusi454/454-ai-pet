@echo off
title Danmaku Assistant
cd /d "%~dp0"
if not exist "data" mkdir "data"

set "NODE=%~dp0runtime\node.exe"
if not exist "%NODE%" (
  echo [ERROR] runtime\node.exe not found. Please extract the whole archive.
  pause
  exit /b 1
)

REM Start the service (hidden). It opens the desktop window itself.
powershell -NoProfile -WindowStyle Hidden -Command "Start-Process -FilePath '%NODE%' -ArgumentList '--experimental-strip-types','src/app.ts' -WorkingDirectory '%~dp0' -WindowStyle Hidden -RedirectStandardOutput '%~dp0data\app.log' -RedirectStandardError '%~dp0data\app.err.log'"
exit
