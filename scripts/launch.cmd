@echo off
rem Shared by the launchers in Windows\: sets aiscrub up when needed, rebuilds it,
rem then starts the web page ("ui") or the step-by-step menu ("menu").
setlocal
set "mode=%~1"
if /i not "%mode%"=="ui" if /i not "%mode%"=="menu" (echo Usage: launch.cmd ui^|menu& exit /b 2)
cd /d "%~dp0.." || goto fail
where node >nul 2>nul || (echo Node.js is not installed. Get version 22 or newer from https://nodejs.org, then try again.& pause& exit /b 1)
rem Install packages on first run, or when an update (git pull) changed the package list.
rem npm ci installs exactly what package-lock.json lists and never rewrites it.
call node -e "const f=require('fs'),a='node_modules/.package-lock.json';process.exit(f.existsSync(a)&&f.statSync(a).mtimeMs>=f.statSync('package-lock.json').mtimeMs?0:1)" && goto build
echo Setting up (needs an internet connection, about a minute)...
call npm ci || goto fail
:build
rem Always rebuild (a couple of seconds) so an update is never run with the old build.
call npm run --silent build || goto fail
if /i "%mode%"=="ui" echo Starting aiscrub. Keep this window open while you use the page; close it to stop.
call node dist\cli.js %mode%
pause
exit /b 0
:fail
echo Setup failed: see the messages above.
pause
exit /b 1
