#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ARCH="${1:-$(uname -m)}"
if [[ "$ARCH" == "aarch64" || "$ARCH" == "arm64" ]]; then
  GOARCH="arm64"
  LABEL="arm64"
else
  GOARCH="amd64"
  LABEL="x64"
fi

VERSION="${SNATCH_VERSION:-0.3.0}"
STAGE_DIR="$(mktemp -d)"
trap 'rm -rf "$STAGE_DIR"' EXIT

mkdir -p "$ROOT_DIR/release"

# 1. Stage embedded extension.zip + snatch-helper into setup/payload
PAYLOAD_DIR="$ROOT_DIR/setup/cmd/snatch-setup/payload"
rm -f "$PAYLOAD_DIR/extension.zip" "$PAYLOAD_DIR/snatch-helper" "$PAYLOAD_DIR/snatch-helper.exe"

(cd "$ROOT_DIR/extension/dist" && zip -qr "$PAYLOAD_DIR/extension.zip" .)

HELPER_LDFLAGS="-s -w"
if [[ "$GOARCH" == "$(go env GOARCH)" ]]; then
  HELPER_LDFLAGS="-linkmode=external"
fi
(cd "$ROOT_DIR/helper" && GOOS=darwin GOARCH="$GOARCH" go build -trimpath -ldflags="$HELPER_LDFLAGS" -o "$PAYLOAD_DIR/snatch-helper" ./cmd/snatch-helper)
if [[ "$GOARCH" == "$(go env GOARCH)" ]]; then
  codesign -s - --force "$PAYLOAD_DIR/snatch-helper" >/dev/null 2>&1 || true
fi

# 2. Build Snatch Setup.app bundle
APP_DIR="$STAGE_DIR/Snatch Setup.app"
mkdir -p "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources"

(cd "$ROOT_DIR/setup" && GOOS=darwin GOARCH="$GOARCH" go build -trimpath -ldflags="$HELPER_LDFLAGS" -o "$APP_DIR/Contents/MacOS/snatch-setup" ./cmd/snatch-setup)

# Generate macOS .icns icon from extension/public/icons/icon128.png
ICONSET="$STAGE_DIR/Snatch.iconset"
mkdir -p "$ICONSET"
SRC_ICON="$ROOT_DIR/extension/public/icons/icon128.png"
for sz in 16 32 64 128; do
  sips -z "$sz" "$sz" "$SRC_ICON" --out "$ICONSET/icon_${sz}x${sz}.png" >/dev/null 2>&1 || true
done
cp "$SRC_ICON" "$ICONSET/icon_128x128@2x.png"
iconutil -c icns "$ICONSET" -o "$APP_DIR/Contents/Resources/Snatch.icns" 2>/dev/null || true

cat > "$APP_DIR/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>Snatch Setup</string>
  <key>CFBundleDisplayName</key>
  <string>Snatch Setup</string>
  <key>CFBundleIdentifier</key>
  <string>com.snatch.setup</string>
  <key>CFBundleVersion</key>
  <string>${VERSION}</string>
  <key>CFBundleShortVersionString</key>
  <string>${VERSION}</string>
  <key>CFBundleExecutable</key>
  <string>snatch-setup</string>
  <key>CFBundleIconFile</key>
  <string>Snatch</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>LSMinimumSystemVersion</key>
  <string>12.0</string>
  <key>LSUIElement</key>
  <true/>
</dict>
</plist>
EOF

# Ad-hoc sign the app bundle (swap for Apple Developer ID when ready)
codesign --deep --force --sign - "$APP_DIR" >/dev/null 2>&1 || true

# 3. Package DMG
DMG_OUT="$ROOT_DIR/release/Snatch-Setup-macOS-${LABEL}.dmg"
rm -f "$DMG_OUT"
DMG_STAGE="$STAGE_DIR/dmg"
mkdir -p "$DMG_STAGE"
cp -R "$APP_DIR" "$DMG_STAGE/"
hdiutil create -volname "Snatch Setup" -srcfolder "$DMG_STAGE" -ov -format UDZO "$DMG_OUT" >/dev/null

# Clean up staged payload binaries
rm -f "$PAYLOAD_DIR/extension.zip" "$PAYLOAD_DIR/snatch-helper"

echo "Built $DMG_OUT ($(du -h "$DMG_OUT" | awk '{print $1}'))"
