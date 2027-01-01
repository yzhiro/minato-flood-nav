@echo off
cd /d "%~dp0"
git pull
if errorlevel 1 goto end
call npm run shelters
if errorlevel 1 goto end
git add data/shelters.json
git commit -m "Update shelter data" -- data/shelters.json
git push
:end
pause
