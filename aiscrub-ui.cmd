@echo off
rem Double-click on Windows to open the aiscrub web page in your browser.
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js is not installed. Get version 22 or newer from https://nodejs.org, then try again. & pause & exit /b 1)
if exist node_modules\ goto build
echo First run: setting up (needs an internet connection, about a minute)...
call npm install || goto fail
:build
rem Always rebuild (a couple of seconds) so an update is never run with the old build.
call npm run --silent build || goto fail
echo Starting aiscrub. Keep this window open while you use the page; close it to stop.
node dist\cli.js ui
pause
exit /b 0
:fail
echo Setup failed: see the messages above.
pause
exit /b 1
