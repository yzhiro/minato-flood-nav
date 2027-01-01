@echo off
cd /d "%~dp0"
where npm >nul 2>nul
if errorlevel 1 (
  echo Node.js is required: https://nodejs.org/
  pause
  exit /b 1
)
if not exist node_modules\leaflet call npm install
if errorlevel 1 (
  pause
  exit /b 1
)
echo.
echo Open the "Network" URL below on your phone (same Wi-Fi).
echo.
call npm run mobile
pause
