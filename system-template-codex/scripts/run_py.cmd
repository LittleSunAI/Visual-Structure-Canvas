@echo off
set PYTHONDONTWRITEBYTECODE=1
where python >nul 2>nul
if %errorlevel%==0 (
  python %*
) else (
  py -3 %*
)
