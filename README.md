# Snatch

Minimalist, one-click Chrome video downloader for **YouTube**, **X**, and 1,000+ sites with built-in **1-click updates**.

## Install (macOS & Windows)

Download the latest installer from [**GitHub Releases**](https://github.com/minhluuquang/snatch/releases/latest):

- **macOS (Apple Silicon & Intel — Universal):** `Snatch-Setup-macOS.dmg`
- **Windows:** `Snatch-Setup-Windows-x64.exe`

> **Unsigned build note:** Until code-signing certificates are added, macOS users can **Right-click → Open** on `Snatch Setup` (or run `xattr -cr "Snatch Setup.app"`), and Windows users can click **More info → Run anyway** on SmartScreen.

### What Snatch Setup Does Automatically
1. Unpacks the Snatch extension into a permanent folder.
2. Installs Snatch's self-contained local helper and download engine into `~/.snatch/bin` (zero reliance on system packages).
3. Registers all installed Chromium browsers (**Chrome, BrowserOS, Brave, Edge, Arc, Vivaldi, Opera**).
4. Copies the extension path to your clipboard and guides you through the one-time 30-second **Load unpacked** step — flipping to **Connected ✓** automatically the instant Snatch loads.

After setup:
- **Updates:** Open Settings → **Check for updates** (or click the **Update** banner whenever a new version is available).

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
