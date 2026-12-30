import {
  STORAGE_JOBS_KEY,
  type DownloadJob,
  type ProbeResult,
  type VideoFormat,
} from "../shared/protocol";
import { resolveVideoTarget } from "./sites";

const MIN_VIDEO_WIDTH = 200;
const MIN_VIDEO_HEIGHT = 120;
const HOVER_GRACE_MS = 220;
const SAVED_DISMISS_MS = 4500;
const RING_CIRCUMFERENCE = 2 * Math.PI * 6.5; // r = 6.5 -> ~40.84

type PillMode = "idle" | "downloading" | "saved" | "error";

interface OverlayState {
  video: HTMLVideoElement;
  host: HTMLDivElement;
  wrap: HTMLDivElement;
  pill: HTMLDivElement;
  menu: HTMLDivElement;
  // Idle split controls
  splitGroup: HTMLDivElement;
  quickBtn: HTMLButtonElement;
  chevronBtn: HTMLButtonElement;
  // Morphing progress controls
  progressGroup: HTMLDivElement;
  ringArc: SVGCircleElement;
  progressLabel: HTMLSpanElement;
  cancelBtn: HTMLButtonElement;
  // Morphing saved controls
  savedGroup: HTMLDivElement;
  showBtn: HTMLButtonElement;
  // Morphing error controls
  errorGroup: HTMLDivElement;
  retryBtn: HTMLButtonElement;

  mode: PillMode;
  hovered: boolean;
  overlayHovered: boolean;
  menuOpen: boolean;
  lastUrl: string;
  lastRequest: { url: string; mediaUrl?: string; title?: string; formatId?: string; qualityLabel?: string } | null;
  activeJobId: string | null;
  savedOutputPath: string | null;
  leaveTimer: number | null;
  dismissTimer: number | null;
  lastX: number;
  lastY: number;
  shown: boolean;
}

const observedVideos = new Set<HTMLVideoElement>();
const visibleVideos = new Set<HTMLVideoElement>();
const overlays = new Map<HTMLVideoElement, OverlayState>();
const activeJobToOverlay = new Map<string, OverlayState>();

let rafPositionScheduled = false;
let rafPointerScheduled = false;
let lastPointerX = -1;
let lastPointerY = -1;
let storageListenerAttached = false;

function formatSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)} GB`;
  if (mb >= 10) return `${Math.round(mb)} MB`;
  return `${mb.toFixed(1)} MB`;
}

function stopSiteEvents(el: HTMLElement): void {
  for (const evt of ["mousedown", "mouseup", "pointerdown", "pointerup", "touchstart"]) {
    el.addEventListener(evt, (e) => e.stopPropagation());
  }
}

const SHADOW_STYLES = `
  :host {
    all: initial;
  }
  .wrap {
    position: relative;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", "Segoe UI", sans-serif;
    -webkit-font-smoothing: antialiased;
    user-select: none;
    opacity: 0;
    transform: translateY(-2px) scale(0.96);
    pointer-events: none;
    transition: opacity 180ms cubic-bezier(0.22, 1, 0.36, 1),
                transform 180ms cubic-bezier(0.22, 1, 0.36, 1);
  }
  .wrap.visible,
  .wrap:focus-within {
    opacity: 1;
    transform: translateY(0) scale(1);
    pointer-events: auto;
  }
  .pill {
    display: inline-flex;
    align-items: center;
    height: 32px;
    border-radius: 999px;
    background: rgba(22, 21, 20, 0.86);
    border: 1px solid rgba(245, 243, 239, 0.13);
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.38), inset 0 1px 0 rgba(255, 255, 255, 0.05);
    backdrop-filter: blur(16px) saturate(140%);
    -webkit-backdrop-filter: blur(16px) saturate(140%);
    color: #F5F3EF;
    overflow: hidden;
    transition: border-color 160ms ease, background 160ms ease;
  }
  .pill:hover {
    border-color: rgba(245, 243, 239, 0.22);
  }
  .split {
    display: inline-flex;
    align-items: center;
    height: 100%;
  }
  .split-main,
  .split-chev {
    appearance: none;
    border: none;
    background: transparent;
    color: #F5F3EF;
    height: 100%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: background 140ms ease, color 140ms ease;
    padding: 0;
  }
  .split-main {
    padding: 0 9px 0 11px;
    gap: 5px;
    font-size: 12px;
    font-weight: 500;
    letter-spacing: -0.01em;
  }
  .split-chev {
    padding: 0 9px 0 6px;
    color: #A8A29E;
  }
  .split-main:hover {
    background: rgba(229, 154, 84, 0.18);
    color: #E59A54;
  }
  .split-chev:hover,
  .split-chev.open {
    background: rgba(245, 243, 239, 0.09);
    color: #F5F3EF;
  }
  .split-divider {
    width: 1px;
    height: 14px;
    background: rgba(245, 243, 239, 0.12);
    flex-shrink: 0;
  }
  .state-group {
    display: none;
    align-items: center;
    gap: 7px;
    height: 100%;
    padding: 0 10px 0 9px;
    font-size: 12px;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
  }
  .state-group.active {
    display: inline-flex;
  }
  .split.hidden {
    display: none;
  }
  .ring-svg {
    width: 16px;
    height: 16px;
    transform: rotate(-90deg);
    flex-shrink: 0;
  }
  .ring-track {
    fill: none;
    stroke: rgba(245, 243, 239, 0.14);
    stroke-width: 2;
  }
  .ring-arc {
    fill: none;
    stroke: #E59A54;
    stroke-width: 2;
    stroke-linecap: round;
    transition: stroke-dashoffset 180ms ease;
  }
  .pct-text {
    color: #F5F3EF;
    min-width: 30px;
  }
  .mini-action {
    appearance: none;
    border: none;
    background: transparent;
    color: #A8A29E;
    font-size: 11px;
    font-weight: 500;
    padding: 2px 6px;
    border-radius: 999px;
    cursor: pointer;
    transition: background 140ms ease, color 140ms ease;
  }
  .mini-action:hover {
    background: rgba(245, 243, 239, 0.1);
    color: #F5F3EF;
  }
  .mini-action.accent {
    color: #E59A54;
    background: rgba(229, 154, 84, 0.14);
  }
  .mini-action.accent:hover {
    background: rgba(229, 154, 84, 0.24);
  }
  .saved-label {
    color: #F5F3EF;
  }
  .err-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: #F87171;
    flex-shrink: 0;
  }
  .menu {
    position: absolute;
    top: calc(100% + 8px);
    right: 0;
    width: 224px;
    max-height: 290px;
    overflow-y: auto;
    background: rgba(24, 22, 20, 0.94);
    border: 1px solid rgba(245, 243, 239, 0.11);
    border-radius: 12px;
    padding: 5px;
    box-shadow: 0 14px 36px rgba(0, 0, 0, 0.52), inset 0 1px 0 rgba(255, 255, 255, 0.05);
    backdrop-filter: blur(20px) saturate(140%);
    -webkit-backdrop-filter: blur(20px) saturate(140%);
    display: none;
    transform-origin: top right;
  }
  .menu.open {
    display: block;
    animation: menuIn 150ms cubic-bezier(0.22, 1, 0.36, 1);
  }
  @keyframes menuIn {
    from { opacity: 0; transform: translateY(-4px) scale(0.97); }
    to   { opacity: 1; transform: translateY(0) scale(1); }
  }
  .menu-title {
    padding: 5px 8px 6px;
    font-size: 11px;
    font-weight: 500;
    color: #A8A29E;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .menu-divider {
    height: 1px;
    margin: 4px 6px;
    background: rgba(245, 243, 239, 0.08);
  }
  .menu-item {
    width: 100%;
    appearance: none;
    border: none;
    border-radius: 8px;
    background: transparent;
    color: #F5F3EF;
    padding: 7px 9px;
    font-size: 12.5px;
    font-weight: 450;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    cursor: pointer;
    text-align: left;
    transition: background 120ms ease, color 120ms ease;
  }
  .menu-item:hover {
    background: rgba(229, 154, 84, 0.14);
  }
  .menu-item:hover .item-label {
    color: #F5F3EF;
  }
  .menu-item.best .item-label {
    color: #E59A54;
    font-weight: 550;
  }
  .item-size {
    font-size: 11.5px;
    color: #78716C;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .menu-status {
    padding: 10px 9px;
    font-size: 12px;
    color: #A8A29E;
    display: flex;
    align-items: center;
    gap: 8px;
    line-height: 1.4;
  }
  .spinner {
    width: 13px;
    height: 13px;
    border-radius: 50%;
    border: 1.8px solid rgba(245, 243, 239, 0.15);
    border-top-color: #E59A54;
    animation: spin 700ms linear infinite;
    flex-shrink: 0;
  }
  @keyframes spin {
    to { transform: rotate(360deg); }
  }
`;

function syncWrapVisibility(ov: OverlayState): void {
  const shouldShow =
    ov.hovered || ov.overlayHovered || ov.menuOpen || ov.mode !== "idle";
  ov.wrap.classList.toggle("visible", shouldShow);
}

function setMode(ov: OverlayState, mode: PillMode): void {
  ov.mode = mode;
  ov.splitGroup.classList.toggle("hidden", mode !== "idle");
  ov.progressGroup.classList.toggle("active", mode === "downloading");
  ov.savedGroup.classList.toggle("active", mode === "saved");
  ov.errorGroup.classList.toggle("active", mode === "error");

  if (ov.dismissTimer !== null) {
    window.clearTimeout(ov.dismissTimer);
    ov.dismissTimer = null;
  }

  if (mode === "saved") {
    scheduleSavedDismiss(ov);
  }
  syncWrapVisibility(ov);
  scheduleReposition();
}

function scheduleSavedDismiss(ov: OverlayState): void {
  if (ov.dismissTimer !== null) window.clearTimeout(ov.dismissTimer);
  ov.dismissTimer = window.setTimeout(() => {
    ov.dismissTimer = null;
    if (ov.mode === "saved" && !ov.overlayHovered) {
      ov.savedOutputPath = null;
      setMode(ov, "idle");
    }
  }, SAVED_DISMISS_MS);
}

function updateProgressVisual(ov: OverlayState, job: DownloadJob): void {
  if (job.status === "done") {
    activeJobToOverlay.delete(job.id);
    ov.activeJobId = null;
    ov.savedOutputPath = job.outputPath ?? null;
    ov.showBtn.style.display = ov.savedOutputPath ? "inline-flex" : "none";
    setMode(ov, "saved");
    return;
  }
  if (job.status === "error") {
    activeJobToOverlay.delete(job.id);
    ov.activeJobId = null;
    setMode(ov, "error");
    return;
  }
  if (job.status === "cancelled") {
    activeJobToOverlay.delete(job.id);
    ov.activeJobId = null;
    setMode(ov, "idle");
    return;
  }

  const pct = Math.max(0, Math.min(100, job.progress || 0));
  const offset = RING_CIRCUMFERENCE * (1 - pct / 100);
  ov.ringArc.style.strokeDashoffset = `${offset.toFixed(2)}`;
  ov.progressLabel.textContent =
    job.status === "merging" ? "Merging" : `${Math.round(pct)}%`;
}

function ensureStorageListener(): void {
  if (storageListenerAttached) return;
  storageListenerAttached = true;

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes[STORAGE_JOBS_KEY]) return;
    if (activeJobToOverlay.size === 0) return;

    const jobs = (changes[STORAGE_JOBS_KEY].newValue as DownloadJob[] | undefined) ?? [];
    for (const [jobId, ov] of Array.from(activeJobToOverlay.entries())) {
      const match = jobs.find((j) => j.id === jobId);
      if (match) {
        updateProgressVisual(ov, match);
      }
    }
  });
}

async function triggerDownload(
  ov: OverlayState,
  opts: {
    url: string;
    mediaUrl?: string;
    title?: string;
    formatId?: string;
    qualityLabel?: string;
  }
): Promise<void> {
  ov.lastRequest = opts;
  closeMenu(ov);
  ov.ringArc.style.strokeDashoffset = `${RING_CIRCUMFERENCE}`;
  ov.progressLabel.textContent = "0%";
  setMode(ov, "downloading");

  try {
    const res = (await chrome.runtime.sendMessage({
      type: "START_DOWNLOAD",
      url: opts.url,
      mediaUrl: opts.mediaUrl,
      pageUrl: window.location.href,
      title: opts.title,
      formatId: opts.formatId,
      qualityLabel: opts.qualityLabel,
    })) as { ok?: boolean; jobId?: string; error?: string };

    if (!res?.ok || !res.jobId) {
      throw new Error(res?.error ?? "Helper unavailable");
    }

    ov.activeJobId = res.jobId;
    activeJobToOverlay.set(res.jobId, ov);
    ensureStorageListener();
  } catch {
    setMode(ov, "error");
  }
}

function closeMenu(ov: OverlayState): void {
  if (!ov.menuOpen) return;
  ov.menuOpen = false;
  ov.menu.classList.remove("open");
  ov.chevronBtn.classList.remove("open");
  syncWrapVisibility(ov);
}

function renderQualityMenu(
  ov: OverlayState,
  probe: ProbeResult,
  targetUrl: string,
  mediaUrl?: string
): void {
  ov.menu.innerHTML = "";

  if (probe.title) {
    const titleEl = document.createElement("div");
    titleEl.className = "menu-title";
    titleEl.textContent = probe.title;
    titleEl.title = probe.title;
    ov.menu.appendChild(titleEl);
  }

  const addItem = (
    label: string,
    sizeText: string,
    formatId: string,
    qualityLabel: string,
    isBest = false
  ) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = isBest ? "menu-item best" : "menu-item";
    btn.setAttribute("role", "menuitem");

    const left = document.createElement("span");
    left.className = "item-label";
    left.textContent = label;

    const right = document.createElement("span");
    right.className = "item-size";
    right.textContent = sizeText;

    btn.append(left, right);
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      ev.preventDefault();
      void triggerDownload(ov, {
        url: probe.webpageUrl || targetUrl,
        mediaUrl,
        title: probe.title || "Video",
        formatId,
        qualityLabel,
      });
    });
    ov.menu.appendChild(btn);
  };

  const bestSize = probe.formats[0]?.filesize ? formatSize(probe.formats[0].filesize) : "";
  addItem("Best quality", bestSize || "Auto", "bestvideo+bestaudio/best", "Best", true);

  for (const fmt of probe.formats.slice(0, 7)) {
    addItem(fmt.label, formatSize(fmt.filesize), fmt.id, fmt.label);
  }

  const div = document.createElement("div");
  div.className = "menu-divider";
  ov.menu.appendChild(div);

  addItem("Audio only", "M4A", "bestaudio/best", "Audio");
}

function createOverlay(video: HTMLVideoElement): OverlayState {
  const host = document.createElement("div");
  host.setAttribute("data-snatch-overlay", "true");
  host.style.cssText =
    "position:fixed;top:0;left:0;z-index:2147483647;pointer-events:none;will-change:transform;display:none;";

  const shadow = host.attachShadow({ mode: "open" });

  const style = document.createElement("style");
  style.textContent = SHADOW_STYLES;

  const wrap = document.createElement("div");
  wrap.className = "wrap";
  stopSiteEvents(wrap);

  const pill = document.createElement("div");
  pill.className = "pill";

  // 1. Idle split pill: [ ↓ | ▾ ]
  const splitGroup = document.createElement("div");
  splitGroup.className = "split";

  const quickBtn = document.createElement("button");
  quickBtn.type = "button";
  quickBtn.className = "split-main";
  quickBtn.title = "Instant download (Snatch)";
  quickBtn.setAttribute("aria-label", "Snatch video");
  quickBtn.innerHTML = `
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M8 2.25v7.5m0 0L4.75 6.5M8 9.75l3.25-3.25M3 13h10" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
  `;

  const divider = document.createElement("span");
  divider.className = "split-divider";

  const chevronBtn = document.createElement("button");
  chevronBtn.type = "button";
  chevronBtn.className = "split-chev";
  chevronBtn.title = "Choose quality";
  chevronBtn.setAttribute("aria-label", "Choose video quality");
  chevronBtn.innerHTML = `
    <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M4.25 6.25L8 10l3.75-3.75" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
  `;

  splitGroup.append(quickBtn, divider, chevronBtn);

  // 2. Morphing progress state
  const progressGroup = document.createElement("div");
  progressGroup.className = "state-group";
  progressGroup.innerHTML = `
    <svg class="ring-svg" viewBox="0 0 16 16" aria-hidden="true">
      <circle class="ring-track" cx="8" cy="8" r="6.5"></circle>
      <circle class="ring-arc" cx="8" cy="8" r="6.5" stroke-dasharray="${RING_CIRCUMFERENCE.toFixed(2)}" stroke-dashoffset="${RING_CIRCUMFERENCE.toFixed(2)}"></circle>
    </svg>
  `;
  const ringArc = progressGroup.querySelector<SVGCircleElement>(".ring-arc")!;
  const progressLabel = document.createElement("span");
  progressLabel.className = "pct-text";
  progressLabel.textContent = "0%";
  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "mini-action";
  cancelBtn.title = "Cancel download";
  cancelBtn.setAttribute("aria-label", "Cancel download");
  cancelBtn.textContent = "×";
  progressGroup.append(progressLabel, cancelBtn);

  // 3. Morphing saved state
  const savedGroup = document.createElement("div");
  savedGroup.className = "state-group";
  savedGroup.innerHTML = `
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M3.5 8.5l3 3 6-6.5" stroke="#6EE7B7" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
    <span class="saved-label">Saved</span>
  `;
  const showBtn = document.createElement("button");
  showBtn.type = "button";
  showBtn.className = "mini-action accent";
  showBtn.textContent = "Show";
  savedGroup.appendChild(showBtn);

  // 4. Morphing error state
  const errorGroup = document.createElement("div");
  errorGroup.className = "state-group";
  errorGroup.innerHTML = `<span class="err-dot"></span><span>Failed</span>`;
  const retryBtn = document.createElement("button");
  retryBtn.type = "button";
  retryBtn.className = "mini-action accent";
  retryBtn.textContent = "Retry";
  errorGroup.appendChild(retryBtn);

  pill.append(splitGroup, progressGroup, savedGroup, errorGroup);

  const menu = document.createElement("div");
  menu.className = "menu";
  menu.setAttribute("role", "menu");

  wrap.append(pill, menu);
  shadow.append(style, wrap);
  document.documentElement.appendChild(host);

  const ov: OverlayState = {
    video,
    host,
    wrap,
    pill,
    menu,
    splitGroup,
    quickBtn,
    chevronBtn,
    progressGroup,
    ringArc,
    progressLabel,
    cancelBtn,
    savedGroup,
    showBtn,
    errorGroup,
    retryBtn,
    mode: "idle",
    hovered: false,
    overlayHovered: false,
    menuOpen: false,
    lastUrl: "",
    lastRequest: null,
    activeJobId: null,
    savedOutputPath: null,
    leaveTimer: null,
    dismissTimer: null,
    lastX: -9999,
    lastY: -9999,
    shown: false,
  };

  wrap.addEventListener("pointerenter", () => {
    ov.overlayHovered = true;
    if (ov.leaveTimer !== null) {
      window.clearTimeout(ov.leaveTimer);
      ov.leaveTimer = null;
    }
    if (ov.dismissTimer !== null) {
      window.clearTimeout(ov.dismissTimer);
      ov.dismissTimer = null;
    }
    syncWrapVisibility(ov);
  });

  wrap.addEventListener("pointerleave", () => {
    ov.overlayHovered = false;
    if (ov.mode === "saved") {
      scheduleSavedDismiss(ov);
    }
    syncWrapVisibility(ov);
  });

  // Left side of split pill: 1-click instant download
  quickBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    ev.preventDefault();
    const target = resolveVideoTarget(video);
    ov.lastUrl = target.url;
    void triggerDownload(ov, {
      url: target.url,
      mediaUrl: target.mediaUrl,
      title: target.titleHint,
    });
  });

  // Right side of split pill: open scannable quality picker
  chevronBtn.addEventListener("click", async (ev) => {
    ev.stopPropagation();
    ev.preventDefault();

    for (const other of overlays.values()) {
      if (other !== ov && other.menuOpen) closeMenu(other);
    }

    if (ov.menuOpen) {
      closeMenu(ov);
      return;
    }

    const target = resolveVideoTarget(video);
    ov.lastUrl = target.url;
    ov.menuOpen = true;
    ov.menu.classList.add("open");
    ov.chevronBtn.classList.add("open");
    syncWrapVisibility(ov);
    ov.menu.innerHTML = `<div class="menu-status"><span class="spinner"></span><span>Loading formats…</span></div>`;

    try {
      const response = (await chrome.runtime.sendMessage({
        type: "PROBE_VIDEO",
        url: target.url,
        mediaUrl: target.mediaUrl,
        pageUrl: window.location.href,
      })) as { ok?: boolean; probe?: ProbeResult; error?: string };

      if (!ov.menuOpen) return;
      if (!response?.ok || !response.probe) {
        ov.menu.innerHTML = `<div class="menu-status">${
          response?.error ?? "Helper offline — open Snatch popup."
        }</div>`;
        return;
      }

      renderQualityMenu(ov, response.probe, target.url, target.mediaUrl);
    } catch (err) {
      if (!ov.menuOpen) return;
      ov.menu.innerHTML = `<div class="menu-status">${
        err instanceof Error ? err.message : String(err)
      }</div>`;
    }
  });

  cancelBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    ev.preventDefault();
    if (ov.activeJobId) {
      const id = ov.activeJobId;
      activeJobToOverlay.delete(id);
      ov.activeJobId = null;
      void chrome.runtime.sendMessage({ type: "CANCEL_DOWNLOAD", jobId: id });
    }
    setMode(ov, "idle");
  });

  showBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    ev.preventDefault();
    if (ov.savedOutputPath) {
      void chrome.runtime.sendMessage({ type: "REVEAL_FILE", path: ov.savedOutputPath });
    }
  });

  retryBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    ev.preventDefault();
    if (ov.lastRequest) {
      void triggerDownload(ov, ov.lastRequest);
    } else {
      setMode(ov, "idle");
    }
  });

  return ov;
}

function destroyOverlay(video: HTMLVideoElement): void {
  const ov = overlays.get(video);
  if (!ov) return;
  if (ov.activeJobId) activeJobToOverlay.delete(ov.activeJobId);
  if (ov.leaveTimer !== null) window.clearTimeout(ov.leaveTimer);
  if (ov.dismissTimer !== null) window.clearTimeout(ov.dismissTimer);
  ov.host.remove();
  overlays.delete(video);
}

function getOrCreateOverlay(video: HTMLVideoElement): OverlayState {
  let ov = overlays.get(video);
  if (!ov) {
    ov = createOverlay(video);
    overlays.set(video, ov);
  }
  return ov;
}

function repositionVisibleOverlays(): void {
  rafPositionScheduled = false;
  const fsEl = document.fullscreenElement;
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  for (const [video, ov] of Array.from(overlays.entries())) {
    if (!video.isConnected) {
      destroyOverlay(video);
      visibleVideos.delete(video);
      observedVideos.delete(video);
      continue;
    }

    // If video is neither visible in viewport nor actively downloading, hide without layout math
    if (!visibleVideos.has(video) && ov.mode === "idle" && !ov.menuOpen) {
      if (ov.shown) {
        ov.host.style.display = "none";
        ov.shown = false;
      }
      continue;
    }

    const rect = video.getBoundingClientRect();
    const valid =
      rect.width >= MIN_VIDEO_WIDTH &&
      rect.height >= MIN_VIDEO_HEIGHT &&
      rect.top >= -24 &&
      rect.bottom > 48 &&
      rect.top < vh - 24 &&
      rect.right > 40 &&
      rect.left < vw - 24 &&
      (video.readyState > 0 || Boolean(video.currentSrc || video.src));

    if (!valid) {
      if (ov.shown) {
        ov.host.style.display = "none";
        ov.shown = false;
      }
      continue;
    }

    // Reset menu if SPA (YouTube) swapped video URL underneath the same <video>
    if (ov.menuOpen && ov.lastUrl) {
      const currentUrl = resolveVideoTarget(video).url;
      if (currentUrl !== ov.lastUrl) {
        closeMenu(ov);
      }
    }

    const desiredParent = fsEl && fsEl.contains(video) ? fsEl : document.documentElement;
    if (ov.host.parentElement !== desiredParent) {
      desiredParent.appendChild(ov.host);
    }

    if (!ov.shown) {
      ov.host.style.display = "block";
      ov.shown = true;
    }

    const pillWidth = ov.pill.offsetWidth || 64;
    const x = Math.round(Math.max(10, Math.min(vw - pillWidth - 10, rect.right - pillWidth - 12)));
    const y = Math.round(Math.max(10, Math.min(vh - 44, rect.top + 12)));

    if (x !== ov.lastX || y !== ov.lastY) {
      ov.lastX = x;
      ov.lastY = y;
      ov.host.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    }
  }
}

function scheduleReposition(): void {
  if (rafPositionScheduled || overlays.size === 0) return;
  rafPositionScheduled = true;
  requestAnimationFrame(repositionVisibleOverlays);
}

function evaluatePointerHover(): void {
  rafPointerScheduled = false;
  const x = lastPointerX;
  const y = lastPointerY;

  for (const video of visibleVideos) {
    const rect = video.getBoundingClientRect();
    const inside =
      rect.width >= MIN_VIDEO_WIDTH &&
      rect.height >= MIN_VIDEO_HEIGHT &&
      x >= rect.left &&
      x <= rect.right &&
      y >= rect.top &&
      y <= rect.bottom;

    if (inside) {
      const ov = getOrCreateOverlay(video);
      if (ov.leaveTimer !== null) {
        window.clearTimeout(ov.leaveTimer);
        ov.leaveTimer = null;
      }
      if (!ov.hovered) {
        ov.hovered = true;
        syncWrapVisibility(ov);
      }
      scheduleReposition();
    } else {
      const ov = overlays.get(video);
      if (ov && ov.hovered && ov.leaveTimer === null) {
        ov.leaveTimer = window.setTimeout(() => {
          ov.leaveTimer = null;
          ov.hovered = false;
          syncWrapVisibility(ov);
        }, HOVER_GRACE_MS);
      }
    }
  }
}

const intersectionObserver = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      const video = entry.target as HTMLVideoElement;
      if (entry.isIntersecting) {
        visibleVideos.add(video);
        // Ensure a lightweight overlay exists for visible videos (invisible until hover/focus)
        getOrCreateOverlay(video);
      } else {
        visibleVideos.delete(video);
        const ov = overlays.get(video);
        if (ov && ov.hovered) {
          ov.hovered = false;
          syncWrapVisibility(ov);
        }
      }
    }
    scheduleReposition();
  },
  { threshold: 0.05 }
);

const resizeObserver = new ResizeObserver(() => {
  scheduleReposition();
});

function trackVideo(video: HTMLVideoElement): void {
  if (observedVideos.has(video)) return;
  observedVideos.add(video);
  intersectionObserver.observe(video);
  resizeObserver.observe(video);
  video.addEventListener("loadedmetadata", scheduleReposition, { passive: true });
}

function untrackVideo(video: HTMLVideoElement): void {
  if (!observedVideos.has(video)) return;
  observedVideos.delete(video);
  visibleVideos.delete(video);
  intersectionObserver.unobserve(video);
  resizeObserver.unobserve(video);
  destroyOverlay(video);
}

function inspectNodeForVideos(node: Node, add: boolean): void {
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  const el = node as Element;
  if (el.tagName === "VIDEO") {
    if (add) trackVideo(el as HTMLVideoElement);
    else untrackVideo(el as HTMLVideoElement);
    return;
  }
  if (el.childElementCount === 0) return;
  const list = el.querySelectorAll("video");
  for (let i = 0; i < list.length; i++) {
    if (add) trackVideo(list[i]);
    else untrackVideo(list[i]);
  }
}

// Targeted MutationObserver: inspects ONLY added/removed subtrees (zero whole-DOM scans!)
const mutationObserver = new MutationObserver((records) => {
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    for (let j = 0; j < r.addedNodes.length; j++) {
      inspectNodeForVideos(r.addedNodes[j], true);
    }
    for (let j = 0; j < r.removedNodes.length; j++) {
      inspectNodeForVideos(r.removedNodes[j], false);
    }
  }
});

mutationObserver.observe(document.documentElement, { childList: true, subtree: true });

// Passive, rAF-throttled listeners -> zero scroll jank
window.addEventListener(
  "pointermove",
  (ev) => {
    lastPointerX = ev.clientX;
    lastPointerY = ev.clientY;
    if (!rafPointerScheduled && visibleVideos.size > 0) {
      rafPointerScheduled = true;
      requestAnimationFrame(evaluatePointerHover);
    }
  },
  { passive: true }
);

window.addEventListener("scroll", scheduleReposition, { passive: true, capture: true });
window.addEventListener("resize", scheduleReposition, { passive: true });
document.addEventListener("fullscreenchange", scheduleReposition);

document.addEventListener("click", (ev) => {
  for (const ov of overlays.values()) {
    if (ov.menuOpen && !ov.host.contains(ev.target as Node)) {
      closeMenu(ov);
    }
  }
});

document.addEventListener("keydown", (ev) => {
  if (ev.key === "Escape") {
    for (const ov of overlays.values()) {
      if (ov.menuOpen) closeMenu(ov);
    }
  }
});

window.addEventListener("yt-navigate-finish", () => {
  for (const ov of overlays.values()) {
    if (ov.menuOpen) closeMenu(ov);
  }
  scheduleReposition();
});

// Initial one-time scan for videos already in DOM
document.querySelectorAll("video").forEach(trackVideo);
