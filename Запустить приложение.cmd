@echo off
set "ELECTRON_RUN_AS_NODE="
set "APP_DIR=%~dp0"
set "APP_DIR=%APP_DIR:~0,-1%"
start "Visual Structure Canvas" /d "%APP_DIR%" "%APP_DIR%\node_modules\electron\dist\electron.exe" "%APP_DIR%"
