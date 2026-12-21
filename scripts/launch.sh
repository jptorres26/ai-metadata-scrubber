#!/bin/sh
# Shared by the launchers in macOS/ and Linux/: sets aiscrub up when needed, rebuilds it,
# then starts the web page ("ui") or the step-by-step menu ("menu").
mode="$1"
case "$mode" in
  ui | menu) ;;
  *) echo "Usage: $0 ui|menu"; exit 2 ;;
esac
cd "$(dirname "$0")/.." || exit 1
pause() { printf "Press Enter to close this window."; read -r _; }

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed. Get version 22 or newer from https://nodejs.org, then try again."
  pause; exit 1
fi
# Install packages on first run, or when an update (git pull) changed the package list.
# npm ci installs exactly what package-lock.json lists and never rewrites it, so a later
# git pull isn't blocked by local changes to that file.
if [ ! -f node_modules/.package-lock.json ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then
  echo "Setting up (needs an internet connection, about a minute)..."
  if ! npm ci; then
    echo "Setup failed: see the messages above."
    pause; exit 1
  fi
fi
# Always rebuild (a couple of seconds) so an update is never run with the old build.
if ! npm run --silent build; then
  echo "Build failed: see the messages above."
  pause; exit 1
fi
if [ "$mode" = ui ]; then
  echo "Starting aiscrub. Keep this window open while you use the page; close it (or press Ctrl+C) to stop."
fi
node dist/cli.js "$mode"
echo
pause
