#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HOST_NAME="com.snatch.helper"
EXT_ID="ceaiggihgebfgkjkjalhkjbdobmilbkp"
BIN_PATH="$ROOT_DIR/bin/snatch-helper"
LAUNCHER_PATH="$ROOT_DIR/bin/snatch-helper-launch.sh"
EXT_DIR="${SNATCH_EXTENSION_DIR:-$ROOT_DIR/extension/dist}"

if [[ ! -x "$BIN_PATH" ]]; then
  echo "Error: $BIN_PATH not found. Run 'make build-helper' first." >&2
  exit 1
fi

# Create a wrapper so Chrome/BrowserOS Native Messaging has PATH and SNATCH_EXTENSION_DIR
cat > "$LAUNCHER_PATH" <<EOF
#!/usr/bin/env bash
export PATH="\$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:\$PATH"
export SNATCH_EXTENSION_DIR="$EXT_DIR"
exec "$BIN_PATH" "\$@"
EOF
chmod +x "$LAUNCHER_PATH"

MANIFEST_JSON=$(cat <<EOF
{
  "name": "$HOST_NAME",
  "description": "Snatch local yt-dlp + extension updater helper",
  "path": "$LAUNCHER_PATH",
  "type": "stdio",
  "allowed_origins": [
    "chrome-extension://$EXT_ID/"
  ]
}
EOF
)

install_manifest() {
  local base_dir="$1"
  local force="${2:-0}"
  if [[ "$force" == "1" || -d "$base_dir" ]]; then
    local target="$base_dir/NativeMessagingHosts"
    mkdir -p "$target"
    printf '%s\n' "$MANIFEST_JSON" > "$target/$HOST_NAME.json"
    echo "Installed -> $target/$HOST_NAME.json"
  fi
}

OS="$(uname -s)"
if [[ "$OS" == "Darwin" ]]; then
  install_manifest "$HOME/Library/Application Support/Google/Chrome" 1
  install_manifest "$HOME/Library/Application Support/BrowserClaw" 0
  install_manifest "$HOME/Library/Application Support/BrowserOS" 0
  install_manifest "$HOME/Library/Application Support/Chromium" 0
  install_manifest "$HOME/Library/Application Support/BraveSoftware/Brave-Browser" 0
  install_manifest "$HOME/Library/Application Support/Microsoft Edge" 0
  install_manifest "$HOME/Library/Application Support/Arc/User Data" 0
else
  install_manifest "$HOME/.config/google-chrome" 1
  install_manifest "$HOME/.config/chromium" 0
  install_manifest "$HOME/.config/BraveSoftware/Brave-Browser" 0
  install_manifest "$HOME/.config/microsoft-edge" 0
fi

echo "Extension ID locked to: $EXT_ID"
echo "Extension dir: $EXT_DIR"
