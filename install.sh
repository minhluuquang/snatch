#!/usr/bin/env bash
set -euo pipefail

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "Snatch install.sh is for macOS. On Windows, download Snatch-Setup-Windows-x64.exe from GitHub Releases."
  exit 1
fi

REPO="minhluuquang/snatch"
if [[ -n "${SNATCH_TAG:-}" ]]; then
  ZIP_URL="https://github.com/${REPO}/releases/download/${SNATCH_TAG}/Snatch-Setup-macOS.zip"
else
  ZIP_URL="https://github.com/${REPO}/releases/latest/download/Snatch-Setup-macOS.zip"
fi

CACHE_DIR="${HOME}/Library/Caches/Snatch"
STAGE_DIR="$(mktemp -d)"
trap 'rm -rf "$STAGE_DIR"' EXIT

printf "\n  \033[1;33m↓ Snatch\033[0m — macOS Setup\n"
printf "  Downloading installer...\n"

curl -fsSL "$ZIP_URL" -o "$STAGE_DIR/Snatch-Setup-macOS.zip"

mkdir -p "$CACHE_DIR"
rm -rf "$CACHE_DIR/Snatch Setup.app"
ditto -xk "$STAGE_DIR/Snatch-Setup-macOS.zip" "$CACHE_DIR"

APP_PATH="$CACHE_DIR/Snatch Setup.app"
if [[ ! -d "$APP_PATH" ]]; then
  echo "Error: Snatch Setup.app not found in downloaded archive."
  exit 1
fi

# Ensure zero quarantine attributes so macOS launches Snatch Setup cleanly
xattr -dr com.apple.quarantine "$APP_PATH" 2>/dev/null || true

printf "  Opening Snatch Setup...\n\n"
open "$APP_PATH"
