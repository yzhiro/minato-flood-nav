@echo off
cd /d "%~dp0"
where npm >nul 2>nul
if errorlevel 1 (
  echo Node.js is required: https://nodejs.org/
  pause
  exit /b 1
)
if not exist node_modules call npm install
if errorlevel 1 (
  pause
  exit /b 1
)
if not exist public\data\roads.json call npm run roads
call npm run dev
pause
