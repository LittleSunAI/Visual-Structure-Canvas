@echo off
setlocal EnableExtensions
pushd "%~dp0"

where node >nul 2>&1
if errorlevel 1 (
  echo Node.js is not installed. Install Node.js and run this file again.
  popd
  exit /b 1
)

where npm.cmd >nul 2>&1
if errorlevel 1 (
  echo npm is not available. Reinstall Node.js with npm.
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

if not exist "tools\code-map-roslyn\bin\Release\net8.0\CodeMapRoslyn.dll" (
  where dotnet >nul 2>&1
  if errorlevel 1 (
    echo.
    echo Warning: .NET 8 SDK is not installed. The application will start,
    echo but C# project analysis will be unavailable until .NET 8 is installed.
    echo.
  ) else (
    echo Building the C# code analyzer...
    dotnet build "tools\code-map-roslyn\CodeMapRoslyn.csproj" -c Release --nologo
    if errorlevel 1 (
      echo C# analyzer build failed.
      popd
      exit /b 1
    )
  )
)

set "ELECTRON_RUN_AS_NODE="
call npm.cmd start
set "RESULT=%ERRORLEVEL%"
popd
exit /b %RESULT%
