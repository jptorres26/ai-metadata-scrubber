#!/bin/sh
# Double-click on macOS (or run from a Linux file manager) to open the aiscrub menu.
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed. Get version 22 or newer from https://nodejs.org, then try again."
  printf "Press Enter to close this window."; read -r _; exit 1
fi
if [ ! -d node_modules ] || [ ! -f dist/cli.js ]; then
  echo "First run: setting up (needs an internet connection, about a minute)..."
  if ! { npm install && npm run build; }; then
    echo "Setup failed: see the messages above."
    printf "Press Enter to close this window."; read -r _; exit 1
  fi
fi
node dist/cli.js menu
echo
printf "Press Enter to close this window."; read -r _
