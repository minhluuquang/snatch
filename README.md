<p align="center">
  <img src="assets/icon-1024.png" width="96" height="96" alt="Snatch Logo" style="border-radius: 22px;" />
</p>

<h1 align="center">Snatch</h1>

<p align="center">
  Minimalist, one-click Chrome video downloader for <strong>YouTube</strong>, <strong>X</strong>, and 1,000+ sites — with built-in <strong>1-click updates</strong>.
</p>

## Install

### macOS (Apple Silicon & Intel — Zero Warnings)
Open **Terminal** and run:

```bash
curl -fsSL https://raw.githubusercontent.com/minhluuquang/snatch/main/install.sh | bash
```

This launches the native **Snatch Setup** wizard directly with zero Gatekeeper prompts.

### Windows
Download `Snatch-Setup-Windows-x64.exe` from [**GitHub Releases**](https://github.com/minhluuquang/snatch/releases/latest) (if SmartScreen appears, click **More info → Run anyway**).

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
