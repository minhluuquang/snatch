#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VERSION="${SNATCH_VERSION:-0.5.6}"
STAGE_DIR="$(mktemp -d)"
trap 'rm -rf "$STAGE_DIR"' EXIT

mkdir -p "$ROOT_DIR/release"

# 1. Build Universal Go snatch-helper (arm64 + amd64)
echo "Building universal snatch-helper (arm64 + x86_64)..."
NATIVE_ARCH="$(go env GOARCH)"
ARM_FLAGS="-s -w"
AMD_FLAGS="-s -w"
if [[ "$NATIVE_ARCH" == "arm64" ]]; then ARM_FLAGS="-linkmode=external"; fi
if [[ "$NATIVE_ARCH" == "amd64" ]]; then AMD_FLAGS="-linkmode=external"; fi
(cd "$ROOT_DIR/helper" && GOOS=darwin GOARCH=arm64 go build -trimpath -ldflags="$ARM_FLAGS" -o "$STAGE_DIR/helper-arm64" ./cmd/snatch-helper)
(cd "$ROOT_DIR/helper" && GOOS=darwin GOARCH=amd64 go build -trimpath -ldflags="$AMD_FLAGS" -o "$STAGE_DIR/helper-amd64" ./cmd/snatch-helper)
lipo -create -output "$STAGE_DIR/snatch-helper" "$STAGE_DIR/helper-arm64" "$STAGE_DIR/helper-amd64"
chmod +x "$STAGE_DIR/snatch-helper"

# 2. Zip extension/dist
echo "Packaging extension.zip..."
(cd "$ROOT_DIR/extension/dist" && zip -qr "$STAGE_DIR/extension.zip" .)

# 3. Build Universal Native SwiftUI SnatchSetup (arm64 + x86_64)
echo "Building universal native SwiftUI Snatch Setup..."
(cd "$ROOT_DIR/macos-setup" && swift build -c release --arch arm64 --arch x86_64)
SWIFT_BIN="$ROOT_DIR/macos-setup/.build/apple/Products/Release/SnatchSetup"
if [[ ! -x "$SWIFT_BIN" ]]; then
  SWIFT_BIN="$(cd "$ROOT_DIR/macos-setup" && swift build -c release --arch arm64 --arch x86_64 --show-bin-path)/SnatchSetup"
fi

# 4. Assemble Snatch Setup.app bundle
APP_DIR="$STAGE_DIR/Snatch Setup.app"
mkdir -p "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources"

cp "$SWIFT_BIN" "$APP_DIR/Contents/MacOS/SnatchSetup"
cp "$STAGE_DIR/extension.zip" "$APP_DIR/Contents/Resources/extension.zip"
cp "$STAGE_DIR/snatch-helper" "$APP_DIR/Contents/Resources/snatch-helper"

# Generate Retina macOS .icns icon from 1024x1024 master artwork
ICONSET="$STAGE_DIR/Snatch.iconset"
mkdir -p "$ICONSET"
SRC_ICON="$ROOT_DIR/assets/icon-macos-1024.png"
if [[ ! -f "$SRC_ICON" ]]; then
  SRC_ICON="$ROOT_DIR/assets/icon-1024.png"
fi
for sz in 16 32 128 256 512; do
  sips -z "$sz" "$sz" "$SRC_ICON" --out "$ICONSET/icon_${sz}x${sz}.png" >/dev/null 2>&1 || true
  sz2=$((sz * 2))
  sips -z "$sz2" "$sz2" "$SRC_ICON" --out "$ICONSET/icon_${sz}x${sz}@2x.png" >/dev/null 2>&1 || true
done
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
  <string>SnatchSetup</string>
  <key>CFBundleIconFile</key>
  <string>Snatch</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>LSFileQuarantineEnabled</key>
  <false/>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
EOF

# Sign app bundle (uses APPLE_SIGN_IDENTITY if set, otherwise ad-hoc)
SIGN_ID="${APPLE_SIGN_IDENTITY:--}"
SIGN_OPTS=(--force --sign "$SIGN_ID")
if [[ "$SIGN_ID" != "-" ]]; then
  SIGN_OPTS+=(--options runtime --timestamp)
fi
codesign "${SIGN_OPTS[@]}" "$APP_DIR/Contents/Resources/snatch-helper" >/dev/null 2>&1 || true
codesign "${SIGN_OPTS[@]}" "$APP_DIR" >/dev/null 2>&1 || true

# Copy standalone app to release/ for local inspection
rm -rf "$ROOT_DIR/release/Snatch Setup.app"
cp -R "$APP_DIR" "$ROOT_DIR/release/Snatch Setup.app"

# 5. Package Snatch-Setup-macOS.zip (preserving macOS resource forks, symlinks & permissions)
ZIP_OUT="$ROOT_DIR/release/Snatch-Setup-macOS.zip"
rm -f "$ZIP_OUT"
ditto -c -k --sequesterRsrc --keepParent "$APP_DIR" "$ZIP_OUT"
echo "Built Universal macOS ZIP -> $ZIP_OUT ($(du -h "$ZIP_OUT" | awk '{print $1}'))"
