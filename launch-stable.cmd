@echo off
setlocal EnableExtensions
set "ELECTRON_RUN_AS_NODE="
set "APP_DIR=%~dp0"
set "APP_DIR=%APP_DIR:~0,-1%"
set "MANIFEST=%APP_DIR%\releases\stable-release.json"

if not exist "%MANIFEST%" (
  echo No stable release is available. Build a stable release first.
  exit /b 1
)

node "%APP_DIR%\scripts\launch-stable.js" "%APP_DIR%"
if errorlevel 1 echo Stable release is incomplete. Build a new stable release.
endlocal
