# Snatch

IDM-style Chrome extension for grabbing videos from any site, powered by a lightweight local Go helper (`yt-dlp` + `ffmpeg`) with built-in 1-click extension updates.

## Architecture

- **`extension/`** — React + TypeScript + Vite Chrome MV3 extension
  - Floating **Snatch** button in the top-right corner of `<video>` elements (Shadow DOM isolated)
  - Popup download manager with live progress + 1-click update button
  - Locked Extension ID via `"key"` in `manifest.json`: `ceaiggihgebfgkjkjalhkjbdobmilbkp`
- **`helper/`** — Zero-dependency Go Native Messaging Host (`com.snatch.helper`)
  - Probes formats & downloads/merges via local `yt-dlp` + `ffmpeg`
  - Auto-updates `yt-dlp` (`yt-dlp -U`)
  - Downloads, verifies SHA-256, and atomically replaces the unpacked extension directory before `chrome.runtime.reload()`

## Quick Start (Local Dev)

```bash
# 1. Install extension deps & build both extension + Go helper
cd extension && npm install && cd ..
make all

# 2. Register the local Native Messaging Host with Chrome
make install-host
```

3. Open Chrome → `chrome://extensions`
4. Enable **Developer mode** → click **Load unpacked** → select `extension/dist`
5. The Welcome tab opens automatically and confirms **Local helper connected**.

## Releasing an Extension Update

1. Bump `"version"` in `extension/public/manifest.json`
2. Run `make pack-release` to generate `release/snatch-extension.zip` + SHA-256 hash
3. Upload the ZIP + `latest.json` to your release host (and set `UPDATE_MANIFEST_URL` in `extension/src/shared/protocol.ts`):
   ```json
   {
     "version": "0.2.0",
     "downloadUrl": "https://your-host/snatch-extension-0.2.0.zip",
     "sha256": "<sha256-from-make-pack-release>",
     "notes": "Bug fixes and faster format picker"
   }
   ```
4. Users see the **NEW** badge and click **1-Click Update** in the popup.
