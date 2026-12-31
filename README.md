# Snatch

Minimalist, IDM-style Chrome extension for grabbing videos from **YouTube**, **X**, and 1,000+ sites — powered by local `yt-dlp` + `ffmpeg` with built-in **1-click updates**.

## Install (macOS & Windows)

Download the latest installer from [**GitHub Releases**](https://github.com/minhluuquang/snatch/releases/latest):

- **macOS (Apple Silicon & Intel — Universal):** `Snatch-Setup-macOS.dmg`
- **Windows:** `Snatch-Setup-Windows-x64.exe`

> **Unsigned build note:** Until code-signing certificates are added, macOS users can **Right-click → Open** on `Snatch Setup` (or run `xattr -cr "Snatch Setup.app"`), and Windows users can click **More info → Run anyway** on SmartScreen.

### What Snatch Setup Does Automatically
1. Unpacks the Snatch extension into a permanent folder.
2. Installs the lightweight local helper and downloads Snatch's own isolated standalone `yt-dlp` + static `ffmpeg` into `~/.snatch/bin` (zero reliance on system Python/Homebrew/machine binaries).
3. Registers all installed Chromium browsers (**Chrome, BrowserOS, Brave, Edge, Arc, Vivaldi, Opera**).
4. Copies the extension path to your clipboard and guides you through the one-time 30-second **Load unpacked** step — flipping to **Connected ✓** automatically the instant Snatch loads.

After setup:
- **Site fixes (`yt-dlp`):** update with 1 click in Settings (or auto-stay fresh).
- **Extension updates:** Snatch checks GitHub Releases automatically and offers a **1-Click Update** button in the popup.

---

## Local Development

```bash
cd extension && npm install && cd ..
make test
make all
make install-host
```

Then open `chrome://extensions` → enable **Developer mode** → **Load unpacked** → select `extension/dist`.

### Building Installers & Publishing a Release
```bash
# Build local macOS DMG
make build-dmg

# Publish a full macOS + Windows + 1-click auto-update release via GitHub Actions
git tag v0.3.0
git push origin v0.3.0
```
