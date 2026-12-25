@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul || (echo Нужен Node.js: https://nodejs.org & pause & exit /b 1)
if not exist node_modules\electron call npm ci || (pause & exit /b 1)
call npm run demo
if errorlevel 1 pause
