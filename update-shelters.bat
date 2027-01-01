@echo off
cd /d "%~dp0"
git pull
if errorlevel 1 goto end
chcp 65001 >nul
call npm run shelters
if errorlevel 1 goto end
call npm run shelters:wards
if errorlevel 1 goto end
git add data
git commit -m "Update shelter data" -- data
git push
:end
pause
