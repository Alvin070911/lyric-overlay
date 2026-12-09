@echo off
cd /d "%~dp0"

if exist "node_modules\electron\dist\electron.exe" goto run

echo.
echo   First run: installing Electron, please wait...
echo.
call npm install --no-audit --no-fund
if errorlevel 1 (
  echo.
  echo   Install failed. Please install Node.js, then run: npm install
  echo.
  pause
  exit /b 1
)

:run
start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0."
exit /b
