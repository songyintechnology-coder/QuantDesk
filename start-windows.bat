@echo off
rem Double-click to start QuantDesk on Windows. Keep the window open while you use it; close it to stop.
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Install the LTS version from https://nodejs.org, then double-click this file again.
  start "" "https://nodejs.org/en/download"
  pause
  exit /b 1
)
node -e "process.exit(parseInt(process.versions.node) >= 20 ? 0 : 1)"
if errorlevel 1 (
  echo QuantDesk needs Node.js 20 or newer. Install the LTS version from https://nodejs.org.
  pause
  exit /b 1
)
set "QD_PORT=3000"
if exist .env for /f "tokens=1,* delims==" %%a in ('findstr /b "PORT=" .env') do for /f "tokens=1" %%c in ("%%b") do set "QD_PORT=%%c"
echo Starting QuantDesk at http://localhost:%QD_PORT%
echo Keep this window open while you use it. Close it to stop QuantDesk (bots stop too).
start "" /b cmd /c "timeout /t 2 /nobreak >nul & start "" http://localhost:%QD_PORT%"
node server\index.js
pause
