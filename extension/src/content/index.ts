import type { ProbeResult, VideoFormat } from "../shared/protocol";

const MIN_VIDEO_WIDTH = 200;
const MIN_VIDEO_HEIGHT = 120;

interface AttachedOverlay {
  host: HTMLDivElement;
  shadow: ShadowRoot;
  button: HTMLButtonElement;
  menu: HTMLDivElement;
  menuOpen: boolean;
}

const overlays = new WeakMap<HTMLVideoElement, AttachedOverlay>();
const trackedVideos = new Set<HTMLVideoElement>();

function formatSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  const mb = bytes / (1024 * 1024);
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb.toFixed(1)} MB`;
}

function createOverlay(video: HTMLVideoElement): AttachedOverlay {
  const host = document.createElement("div");
  host.setAttribute("data-snatch-overlay", "true");
  host.style.position = "fixed";
  host.style.zIndex = "2147483647";
  host.style.pointerEvents = "auto";
  host.style.display = "none";

  const shadow = host.attachShadow({ mode: "open" });

  const style = document.createElement("style");
  style.textContent = `
    .snatch-wrap {
      position: relative;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    .snatch-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 6px 11px;
      border: 1px solid rgba(255, 255, 255, 0.22);
      border-radius: 999px;
      background: rgba(15, 23, 42, 0.88);
      color: #ffffff;
      font-size: 12px;
      font-weight: 600;
      letter-spacing: 0.01em;
      cursor: pointer;
      backdrop-filter: blur(8px);
      box-shadow: 0 4px 14px rgba(0, 0, 0, 0.32);
      transition: transform 0.14s ease, background 0.14s ease;
    }
    .snatch-btn:hover {
      background: #4f46e5;
      transform: translateY(-1px);
    }
    .snatch-btn svg {
      width: 14px;
      height: 14px;
      fill: currentColor;
    }
    .snatch-menu {
      position: absolute;
      top: calc(100% + 6px);
      right: 0;
      width: 240px;
      max-height: 280px;
      overflow-y: auto;
      background: rgba(15, 23, 42, 0.96);
      color: #f8fafc;
      border: 1px solid rgba(148, 163, 184, 0.24);
      border-radius: 10px;
      padding: 6px;
      box-shadow: 0 10px 30px rgba(0, 0, 0, 0.45);
      display: none;
    }
    .snatch-menu.open {
      display: block;
    }
    .snatch-status {
      padding: 8px;
      font-size: 12px;
      color: #cbd5e1;
    }
    .snatch-item {
      width: 100%;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      padding: 7px 8px;
      border: none;
      border-radius: 6px;
      background: transparent;
      color: #f8fafc;
      font-size: 12px;
      text-align: left;
      cursor: pointer;
    }
    .snatch-item:hover {
      background: rgba(79, 70, 229, 0.35);
    }
    .snatch-meta {
      font-size: 11px;
      color: #94a3b8;
      white-space: nowrap;
    }
  `;

  const wrap = document.createElement("div");
  wrap.className = "snatch-wrap";

  const button = document.createElement("button");
  button.type = "button";
  button.className = "snatch-btn";
  button.title = "Download video with Snatch";
  button.innerHTML = `
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="M9 2h2v8.17l2.59-2.58L15 9l-5 5-5-5 1.41-1.41L9 10.17V2zm-6 14h14v2H3v-2z"/>
    </svg>
    <span>Snatch</span>
  `;

  const menu = document.createElement("div");
  menu.className = "snatch-menu";

  wrap.append(button, menu);
  shadow.append(style, wrap);
  document.documentElement.appendChild(host);

  const state: AttachedOverlay = {
    host,
    shadow,
    button,
    menu,
    menuOpen: false,
  };

  button.addEventListener("click", async (ev) => {
    ev.stopPropagation();
    ev.preventDefault();

    if (state.menuOpen) {
      state.menuOpen = false;
      menu.classList.remove("open");
      return;
    }

    state.menuOpen = true;
    menu.classList.add("open");
    menu.innerHTML = `<div class="snatch-status">Checking formats...</div>`;

    const videoUrl = video.currentSrc || video.src || window.location.href;
    const response = (await chrome.runtime.sendMessage({
      type: "PROBE_VIDEO",
      url: videoUrl,
      pageUrl: window.location.href,
    })) as { ok?: boolean; probe?: ProbeResult; error?: string };

    if (!response?.ok || !response.probe) {
      menu.innerHTML = `<div class="snatch-status">Error: ${
        response?.error ?? "Helper not connected. Open Snatch popup."
      }</div>`;
      return;
    }

    renderFormats(state, response.probe, videoUrl);
  });

  return state;
}

function renderFormats(
  state: AttachedOverlay,
  probe: ProbeResult,
  fallbackUrl: string
): void {
  state.menu.innerHTML = "";

  const quickBest: VideoFormat = {
    id: "bestvideo+bestaudio/best",
    label: "Best Quality (Auto Merge)",
    ext: "mp4",
    hasVideo: true,
    hasAudio: true,
  };

  const audioOnly: VideoFormat = {
    id: "bestaudio/best",
    label: "Audio Only",
    ext: "m4a",
    hasVideo: false,
    hasAudio: true,
  };

  const formats = [quickBest, ...probe.formats.slice(0, 8), audioOnly];

  for (const fmt of formats) {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "snatch-item";

    const left = document.createElement("span");
    left.textContent = fmt.label;

    const right = document.createElement("span");
    right.className = "snatch-meta";
    const size = formatSize(fmt.filesize);
    right.textContent = [fmt.ext.toUpperCase(), size].filter(Boolean).join(" · ");

    item.append(left, right);
    item.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      ev.preventDefault();
      state.menu.innerHTML = `<div class="snatch-status">Starting download...</div>`;
      const res = (await chrome.runtime.sendMessage({
        type: "START_DOWNLOAD",
        url: probe.webpageUrl || fallbackUrl,
        pageUrl: window.location.href,
        title: probe.title,
        formatId: fmt.id,
      })) as { ok?: boolean; error?: string };

      if (res?.ok) {
        state.menu.innerHTML = `<div class="snatch-status">Downloading! Check Snatch popup.</div>`;
        setTimeout(() => {
          state.menuOpen = false;
          state.menu.classList.remove("open");
        }, 1400);
      } else {
        state.menu.innerHTML = `<div class="snatch-status">Failed: ${res?.error ?? "Unknown error"}</div>`;
      }
    });

    state.menu.appendChild(item);
  }
}

function updatePositions(): void {
  for (const video of Array.from(trackedVideos)) {
    const overlay = overlays.get(video);
    if (!overlay) continue;

    if (!video.isConnected) {
      overlay.host.remove();
      trackedVideos.delete(video);
      continue;
    }

    const rect = video.getBoundingClientRect();
    const visible =
      rect.width >= MIN_VIDEO_WIDTH &&
      rect.height >= MIN_VIDEO_HEIGHT &&
      rect.bottom > 0 &&
      rect.right > 0 &&
      rect.top < window.innerHeight &&
      rect.left < window.innerWidth;

    if (!visible) {
      overlay.host.style.display = "none";
      continue;
    }

    overlay.host.style.display = "block";
    overlay.host.style.top = `${Math.max(8, rect.top + 10)}px`;
    overlay.host.style.left = `${Math.min(window.innerWidth - 104, rect.right - 98)}px`;
  }
}

function scanVideos(): void {
  document.querySelectorAll("video").forEach((video) => {
    if (!overlays.has(video)) {
      overlays.set(video, createOverlay(video));
      trackedVideos.add(video);
    }
  });
  updatePositions();
}

// Observe DOM mutations & reposition smoothly on scroll/resize
const observer = new MutationObserver(() => scanVideos());
observer.observe(document.documentElement, { childList: true, subtree: true });

window.addEventListener("scroll", updatePositions, { passive: true });
window.addEventListener("resize", updatePositions, { passive: true });
setInterval(updatePositions, 1000);

scanVideos();
