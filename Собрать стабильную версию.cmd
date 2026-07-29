@echo off
setlocal EnableExtensions
set "APP_DIR=%~dp0"
pushd "%APP_DIR%"

where node >nul 2>&1
if errorlevel 1 (
  echo Node.js is not installed.
  popd
  exit /b 1
)

where dotnet >nul 2>&1
if errorlevel 1 (
  echo .NET 8 SDK is required to build the C# analyzer.
  popd
  exit /b 1
)

where python >nul 2>&1
if errorlevel 1 (
  echo Python is required to prepare the bundled memory template.
  popd
  exit /b 1
)

if not exist "node_modules\electron\package.json" (
  echo Installing exact project dependencies...
  call npm.cmd ci
  if errorlevel 1 (
    echo Dependency installation failed.
    popd
    exit /b 1
  )
)

call npm.cmd run release:stable
set "RESULT=%ERRORLEVEL%"
popd
exit /b %RESULT%
