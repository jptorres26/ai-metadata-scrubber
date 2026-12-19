@echo off
rem Double-click on Windows to open the aiscrub menu.
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js is not installed. Get version 22 or newer from https://nodejs.org, then try again. & pause & exit /b 1)
if not exist node_modules\ goto setup
if not exist dist\cli.js goto setup
goto run
:setup
echo First run: setting up (needs an internet connection, about a minute)...
call npm install || goto fail
call npm run build || goto fail
:run
node dist\cli.js menu
pause
exit /b 0
:fail
echo Setup failed: see the messages above.
pause
exit /b 1
