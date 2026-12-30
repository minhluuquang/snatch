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

# Create a wrapper so Chrome Native Messaging has PATH and SNATCH_EXTENSION_DIR
cat > "$LAUNCHER_PATH" <<EOF
#!/usr/bin/env bash
export PATH="\$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:\$PATH"
export SNATCH_EXTENSION_DIR="$EXT_DIR"
exec "$BIN_PATH" "\$@"
EOF
chmod +x "$LAUNCHER_PATH"

OS="$(uname -s)"
if [[ "$OS" == "Darwin" ]]; then
  TARGET_DIR="$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"
else
  TARGET_DIR="$HOME/.config/google-chrome/NativeMessagingHosts"
fi

mkdir -p "$TARGET_DIR"

cat > "$TARGET_DIR/$HOST_NAME.json" <<EOF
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

echo "Installed Native Messaging Host -> $TARGET_DIR/$HOST_NAME.json"
echo "Extension ID locked to: $EXT_ID"
echo "Extension dir: $EXT_DIR"
