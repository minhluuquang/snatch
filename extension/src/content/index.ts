import type { ProbeResult, VideoFormat } from "../shared/protocol";
import { resolveVideoTarget } from "./sites";

const MIN_VIDEO_WIDTH = 200;
const MIN_VIDEO_HEIGHT = 120;

interface AttachedOverlay {
  host: HTMLDivElement;
  shadow: ShadowRoot;
  button: HTMLButtonElement;
  menu: HTMLDivElement;
  menuOpen: boolean;
  lastUrl: string;
}

const overlays = new WeakMap<HTMLVideoElement, AttachedOverlay>();
const trackedVideos = new Set<HTMLVideoElement>();

function formatSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  const mb = bytes / (1024 * 1024);
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb.toFixed(1)} MB`;
}

function stopSiteEvents(el: HTMLElement): void {
  // Prevent YouTube/X player containers from pausing/navigating on pointer interaction
  for (const evt of ["mousedown", "mouseup", "pointerdown", "pointerup", "touchstart"]) {
    el.addEventListener(evt, (e) => e.stopPropagation());
  }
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
      user-select: none;
    }
    .snatch-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 6px 11px;
      border: 1px solid rgba(255, 255, 255, 0.25);
      border-radius: 999px;
      background: rgba(15, 23, 42, 0.90);
      color: #ffffff;
      font-size: 12px;
      font-weight: 600;
      letter-spacing: 0.01em;
      cursor: pointer;
      backdrop-filter: blur(8px);
      box-shadow: 0 4px 14px rgba(0, 0, 0, 0.38);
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
      flex-shrink: 0;
    }
    .snatch-menu {
      position: absolute;
      top: calc(100% + 6px);
      right: 0;
      width: 260px;
      max-height: 300px;
      overflow-y: auto;
      background: rgba(15, 23, 42, 0.97);
      color: #f8fafc;
      border: 1px solid rgba(148, 163, 184, 0.28);
      border-radius: 10px;
      padding: 6px;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.52);
      display: none;
    }
    .snatch-menu.open {
      display: block;
    }
    .snatch-header {
      padding: 4px 8px 6px;
      font-size: 11px;
      color: #94a3b8;
      border-bottom: 1px solid rgba(148, 163, 184, 0.16);
      margin-bottom: 4px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .snatch-status {
      padding: 8px;
      font-size: 12px;
      color: #cbd5e1;
      line-height: 1.4;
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
      background: rgba(79, 70, 229, 0.42);
    }
    .snatch-meta {
      font-size: 11px;
      color: #94a3b8;
      white-space: nowrap;
    }
  `;

  const wrap = document.createElement("div");
  wrap.className = "snatch-wrap";
  stopSiteEvents(wrap);

  const button = document.createElement("button");
  button.type = "button";
  button.className = "snatch-btn";
  button.title = "Download video with Snatch";
  button.setAttribute("aria-label", "Snatch video");
  button.innerHTML = `
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="M9 2h2v8.17l2.59-2.58L15 9l-5 5-5-5 1.41-1.41L9 10.17V2zm-6 14h14v2H3v-2z"/>
    </svg>
    <span>Snatch</span>
  `;

  const menu = document.createElement("div");
  menu.className = "snatch-menu";
  menu.setAttribute("role", "menu");

  wrap.append(button, menu);
  shadow.append(style, wrap);
  document.documentElement.appendChild(host);

  const state: AttachedOverlay = {
    host,
    shadow,
    button,
    menu,
    menuOpen: false,
    lastUrl: "",
  };

  button.addEventListener("click", async (ev) => {
    ev.stopPropagation();
    ev.preventDefault();

    // Close other open Snatch menus on the page (e.g., X feed)
    for (const v of trackedVideos) {
      if (v === video) continue;
      const other = overlays.get(v);
      if (other?.menuOpen) {
        other.menuOpen = false;
        other.menu.classList.remove("open");
      }
    }

    if (state.menuOpen) {
      state.menuOpen = false;
      menu.classList.remove("open");
      return;
    }

    const target = resolveVideoTarget(video);
    state.lastUrl = target.url;
    state.menuOpen = true;
    menu.classList.add("open");
    menu.innerHTML = `<div class="snatch-status">Checking formats...</div>`;

    try {
      const response = (await chrome.runtime.sendMessage({
        type: "PROBE_VIDEO",
        url: target.url,
        mediaUrl: target.mediaUrl,
        pageUrl: window.location.href,
      })) as { ok?: boolean; probe?: ProbeResult; error?: string };

      if (!response?.ok || !response.probe) {
        menu.innerHTML = `<div class="snatch-status">Error: ${
          response?.error ?? "Helper not connected. Open Snatch popup."
        }</div>`;
        return;
      }

      renderFormats(state, response.probe, target.url, target.mediaUrl);
    } catch (err) {
      menu.innerHTML = `<div class="snatch-status">Error: ${
        err instanceof Error ? err.message : String(err)
      }</div>`;
    }
  });

  return state;
}

function renderFormats(
  state: AttachedOverlay,
  probe: ProbeResult,
  targetUrl: string,
  mediaUrl?: string
): void {
  state.menu.innerHTML = "";

  if (probe.title) {
    const header = document.createElement("div");
    header.className = "snatch-header";
    header.textContent = probe.title;
    header.title = probe.title;
    state.menu.appendChild(header);
  }

  const quickBest: VideoFormat = {
    id: "bestvideo+bestaudio/best",
    label: "Best Quality (MP4)",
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
    item.setAttribute("role", "menuitem");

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
        url: probe.webpageUrl || targetUrl,
        mediaUrl,
        pageUrl: window.location.href,
        title: probe.title || "Video",
        formatId: fmt.id,
      })) as { ok?: boolean; error?: string };

      if (res?.ok) {
        state.menu.innerHTML = `<div class="snatch-status">Downloading to Downloads/Snatch!</div>`;
        setTimeout(() => {
          state.menuOpen = false;
          state.menu.classList.remove("open");
        }, 1600);
      } else {
        state.menu.innerHTML = `<div class="snatch-status">Failed: ${res?.error ?? "Unknown error"}</div>`;
      }
    });

    state.menu.appendChild(item);
  }
}

function isVideoActuallyVisible(video: HTMLVideoElement, rect: DOMRect): boolean {
  if (rect.width < MIN_VIDEO_WIDTH || rect.height < MIN_VIDEO_HEIGHT) return false;
  if (rect.bottom <= 40 || rect.top >= window.innerHeight - 20) return false;
  if (rect.right <= 20 || rect.left >= window.innerWidth - 20) return false;

  // Ensure the top-right anchor isn't scrolled above the viewport
  if (rect.top < -24) return false;

  const style = window.getComputedStyle(video);
  if (style.display === "none" || style.visibility === "hidden" || parseFloat(style.opacity) < 0.05) {
    return false;
  }

  // Skip empty placeholder <video> elements with no source/data yet
  if (!video.currentSrc && !video.src && video.readyState === 0) {
    return false;
  }

  return true;
}

function updatePositions(): void {
  const fsEl = document.fullscreenElement;

  for (const video of Array.from(trackedVideos)) {
    const overlay = overlays.get(video);
    if (!overlay) continue;

    if (!video.isConnected) {
      overlay.host.remove();
      trackedVideos.delete(video);
      continue;
    }

    // If user navigated via SPA (e.g. YouTube next video), reset open menu
    const target = resolveVideoTarget(video);
    if (overlay.menuOpen && overlay.lastUrl && overlay.lastUrl !== target.url) {
      overlay.menuOpen = false;
      overlay.menu.classList.remove("open");
    }

    // Mount inside fullscreen element if active, else documentElement
    const desiredParent = fsEl && fsEl.contains(video) ? fsEl : document.documentElement;
    if (overlay.host.parentElement !== desiredParent) {
      desiredParent.appendChild(overlay.host);
    }

    const rect = video.getBoundingClientRect();
    if (!isVideoActuallyVisible(video, rect)) {
      overlay.host.style.display = "none";
      continue;
    }

    overlay.host.style.display = "block";
    const top = Math.max(10, Math.min(window.innerHeight - 44, rect.top + 12));
    const left = Math.max(10, Math.min(window.innerWidth - 106, rect.right - 100));
    overlay.host.style.top = `${top}px`;
    overlay.host.style.left = `${left}px`;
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

// Close menu when clicking outside
document.addEventListener("click", (ev) => {
  for (const video of trackedVideos) {
    const overlay = overlays.get(video);
    if (overlay?.menuOpen && !overlay.host.contains(ev.target as Node)) {
      overlay.menuOpen = false;
      overlay.menu.classList.remove("open");
    }
  }
});

// Observe DOM mutations, SPA navigations, fullscreen, and viewport movement
const observer = new MutationObserver(() => scanVideos());
observer.observe(document.documentElement, { childList: true, subtree: true });

window.addEventListener("scroll", updatePositions, { passive: true, capture: true });
window.addEventListener("resize", updatePositions, { passive: true });
document.addEventListener("fullscreenchange", updatePositions);
window.addEventListener("yt-navigate-finish", () => {
  setTimeout(scanVideos, 300);
});
setInterval(scanVideos, 800);

scanVideos();
