# AGENTS.md — Snatch Project Rules

## 1. UI & Interaction Craft Principles
1. **Let layout systems do the math, not hardcoded pixels:** Derive child sizes from their container (fluid/flex/grid, unified box model) so borders, zoom levels, and animations never produce accidental gaps or misalignments.
2. **Never trade user muscle memory for implementation convenience:** Standard conventions (element order, affordances, hit targets) come first; make the code and animation serve the UX, never the reverse.
3. **Verify real interactive states visually, not just code:** Inspect hover, press, focus, open, and transition states up close on screen before shipping — clean compilation does not guarantee clean rendering.
4. **Separate visual framing from interactive behavior:** Keep borders, clipping, dividers, and motion on clean layers so hover/press effects never fight the container's shape.
5. **Never expose underlying libraries or third-party brands to users:** Never mention internal tools/dependencies (e.g., `yt-dlp`, `ffmpeg`, `PyInstaller`) or third-party/competitor brands (e.g., `IDM`) anywhere in user-facing UI, settings, setup steps, tooltips, error messages, manifest descriptions, GitHub metadata, or public docs. Keep updates simple (check for new version + update).

## 2. Runtime Stability Invariants
- **Strict toolchain isolation:** Always install and run Snatch's own managed `yt-dlp` and static `ffmpeg` inside `~/.snatch/bin` (macOS/Linux) or `%LOCALAPPDATA%\Snatch\bin` (Windows) — never fall back to machine/Homebrew/`PATH` binaries.
- **macOS Gatekeeper safety:** Always install the pre-extracted `yt-dlp_macos.zip` (*onedir*) bundle (never the single-file *onefile* binary) and strip `com.apple.quarantine` across `~/.snatch/bin` so Chrome's `LSFileQuarantineEnabled` never triggers Gatekeeper popups at runtime.
