#!/bin/sh
# Double-click on macOS (or run from a Linux file manager) to open the aiscrub menu.
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed. Get version 22 or newer from https://nodejs.org, then try again."
  printf "Press Enter to close this window."; read -r _; exit 1
fi
# Install packages on first run, or when an update (git pull) changed the package list.
if [ ! -f node_modules/.package-lock.json ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then
  echo "Setting up (needs an internet connection, about a minute)..."
  if ! npm install; then
    echo "Setup failed: see the messages above."
    printf "Press Enter to close this window."; read -r _; exit 1
  fi
fi
# Always rebuild (a couple of seconds) so an update is never run with the old build.
if ! npm run --silent build; then
  echo "Build failed: see the messages above."
  printf "Press Enter to close this window."; read -r _; exit 1
fi
node dist/cli.js menu
echo
printf "Press Enter to close this window."; read -r _
