import {
  STORAGE_JOBS_KEY,
  type DownloadJob,
  type ProbeResult,
} from "../shared/protocol";
import { resolveVideoTarget } from "./sites";

const MIN_VIDEO_WIDTH = 200;
const MIN_VIDEO_HEIGHT = 120;
const HOVER_GRACE_MS = 240;
const SAVED_DISMISS_MS = 4500;
const RING_CIRCUMFERENCE = 2 * Math.PI * 6.5; // r = 6.5 -> ~40.84
const COMPACT_WIDTH = 32;
const EXPANDED_SPLIT_WIDTH = 62;

type PillMode = "idle" | "downloading" | "saved" | "error";

interface OverlayState {
  video: HTMLVideoElement;
  host: HTMLDivElement;
  wrap: HTMLDivElement;
  pill: HTMLDivElement;
  menu: HTMLDivElement;
  // Layers for true cross-fade + width morphing (zero display:none snaps)
  idleLayer: HTMLDivElement;
  quickBtn: HTMLButtonElement;
  chevronBtn: HTMLButtonElement;

  progressLayer: HTMLDivElement;
  progressInner: HTMLDivElement;
  ringArc: SVGCircleElement;
  progressLabel: HTMLSpanElement;
  cancelBtn: HTMLButtonElement;

  savedLayer: HTMLDivElement;
  savedInner: HTMLDivElement;
  showBtn: HTMLButtonElement;

  errorLayer: HTMLDivElement;
  errorInner: HTMLDivElement;
  retryBtn: HTMLButtonElement;

  mode: PillMode;
  videoHovered: boolean;
  pillHovered: boolean;
  menuOpen: boolean;
  lastUrl: string;
  lastRequest: {
    url: string;
    mediaUrl?: string;
    title?: string;
    formatId?: string;
    qualityLabel?: string;
  } | null;
  activeJobId: string | null;
  savedOutputPath: string | null;
  leaveTimer: number | null;
  dismissTimer: number | null;
  lastRightX: number;
  lastTopY: number;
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
    position: absolute;
    top: 0;
    right: 0;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", "Segoe UI", sans-serif;
    -webkit-font-smoothing: antialiased;
    user-select: none;
    opacity: 0;
    transform: translateY(-2px) scale(0.92);
    transform-origin: top right;
    pointer-events: none;
    transition: opacity 200ms cubic-bezier(0.22, 1, 0.36, 1),
                transform 240ms cubic-bezier(0.32, 0.72, 0, 1);
  }
  .wrap.visible,
  .wrap:focus-within {
    opacity: 1;
    transform: translateY(0) scale(1);
    pointer-events: auto;
  }

  /* Dynamic Island right-anchored morphing capsule */
  .pill {
    position: relative;
    height: 32px;
    width: ${COMPACT_WIDTH}px;
    border-radius: 999px;
    background: rgba(22, 21, 20, 0.88);
    border: 1px solid rgba(245, 243, 239, 0.13);
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.42), inset 0 1px 0 rgba(255, 255, 255, 0.06);
    backdrop-filter: blur(18px) saturate(145%);
    -webkit-backdrop-filter: blur(18px) saturate(145%);
    color: #F5F3EF;
    overflow: hidden;
    transition: width 320ms cubic-bezier(0.32, 0.72, 0, 1),
                border-color 220ms ease,
                box-shadow 260ms ease,
                background 200ms ease;
  }
  .pill:hover {
    border-color: rgba(245, 243, 239, 0.24);
  }
  .pill.mode-downloading {
    border-color: rgba(229, 154, 84, 0.34);
    box-shadow: 0 6px 22px rgba(0, 0, 0, 0.45), 0 0 0 1px rgba(229, 154, 84, 0.08);
  }
  .pill.mode-saved {
    border-color: rgba(110, 231, 183, 0.38);
    box-shadow: 0 6px 22px rgba(0, 0, 0, 0.45), 0 0 12px rgba(110, 231, 183, 0.14);
  }
  .pill.mode-error {
    border-color: rgba(248, 113, 113, 0.36);
  }

  /* Cross-fading morph layers inside the capsule */
  .layer {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    opacity: 0;
    transform: scale(0.88);
    filter: blur(2px);
    pointer-events: none;
    transition: opacity 210ms cubic-bezier(0.22, 1, 0.36, 1),
                transform 260ms cubic-bezier(0.32, 0.72, 0, 1),
                filter 210ms ease;
  }
  .layer.active {
    opacity: 1;
    transform: scale(1);
    filter: blur(0);
    pointer-events: auto;
  }

  /* Idle circle -> split pill expansion */
  .idle-inner {
    display: inline-flex;
    align-items: center;
    height: 100%;
    flex-direction: row;
  }
  .split-main,
  .split-chev {
    appearance: none;
    border: none;
    background: transparent;
    color: #F5F3EF;
    height: 30px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    padding: 0;
    transition: background 140ms ease, color 140ms ease, width 280ms cubic-bezier(0.32, 0.72, 0, 1), opacity 200ms ease, transform 240ms cubic-bezier(0.32, 0.72, 0, 1);
  }
  .split-main {
    width: 30px;
    flex-shrink: 0;
  }
  .split-main:hover {
    background: rgba(229, 154, 84, 0.18);
    color: #E59A54;
  }
  .split-reveal {
    display: inline-flex;
    align-items: center;
    width: 0;
    opacity: 0;
    overflow: hidden;
    transform: translateX(4px);
    pointer-events: none;
    transition: width 300ms cubic-bezier(0.32, 0.72, 0, 1),
                opacity 200ms ease,
                transform 260ms cubic-bezier(0.32, 0.72, 0, 1);
  }
  .pill.expanded .split-reveal {
    width: 30px;
    opacity: 1;
    transform: translateX(0);
    pointer-events: auto;
  }
  .split-divider {
    width: 1px;
    height: 14px;
    background: rgba(245, 243, 239, 0.13);
    flex-shrink: 0;
  }
  .split-chev {
    width: 29px;
    color: #A8A29E;
    flex-shrink: 0;
  }
  .split-chev:hover,
  .split-chev.open {
    background: rgba(245, 243, 239, 0.09);
    color: #F5F3EF;
  }
  .split-chev svg {
    transition: transform 220ms cubic-bezier(0.32, 0.72, 0, 1);
  }
  .split-chev.open svg {
    transform: rotate(180deg);
  }

  /* State inner containers (measured for exact dynamic width morph) */
  .state-inner {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    height: 100%;
    padding: 0 9px 0 10px;
    white-space: nowrap;
    width: max-content;
    font-size: 12px;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
  }
  .ring-svg {
    width: 16px;
    height: 16px;
    transform: rotate(-90deg);
    flex-shrink: 0;
  }
  .ring-track {
    fill: none;
    stroke: rgba(245, 243, 239, 0.15);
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
    min-width: 28px;
    text-align: left;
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
    background: rgba(245, 243, 239, 0.12);
    color: #F5F3EF;
  }
  .mini-action.accent {
    color: #E59A54;
    background: rgba(229, 154, 84, 0.15);
  }
  .mini-action.accent:hover {
    background: rgba(229, 154, 84, 0.26);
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

  /* Quality picker popover */
  .menu {
    margin-top: 8px;
    width: 224px;
    max-height: 290px;
    overflow-y: auto;
    background: rgba(24, 22, 20, 0.94);
    border: 1px solid rgba(245, 243, 239, 0.11);
    border-radius: 12px;
    padding: 5px;
    box-shadow: 0 14px 36px rgba(0, 0, 0, 0.54), inset 0 1px 0 rgba(255, 255, 255, 0.05);
    backdrop-filter: blur(20px) saturate(140%);
    -webkit-backdrop-filter: blur(20px) saturate(140%);
    display: none;
    transform-origin: top right;
  }
  .menu.open {
    display: block;
    animation: menuIn 180ms cubic-bezier(0.32, 0.72, 0, 1);
  }
  @keyframes menuIn {
    from { opacity: 0; transform: translateY(-5px) scale(0.96); }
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

function syncPillMorph(ov: OverlayState): void {
  const shouldShow =
    ov.videoHovered || ov.pillHovered || ov.menuOpen || ov.mode !== "idle";
  ov.wrap.classList.toggle("visible", shouldShow);

  const isExpandedIdle = ov.mode === "idle" && (ov.pillHovered || ov.menuOpen);
  ov.pill.classList.toggle("expanded", isExpandedIdle);
  ov.pill.classList.toggle("mode-downloading", ov.mode === "downloading");
  ov.pill.classList.toggle("mode-saved", ov.mode === "saved");
  ov.pill.classList.toggle("mode-error", ov.mode === "error");

  ov.idleLayer.classList.toggle("active", ov.mode === "idle");
  ov.progressLayer.classList.toggle("active", ov.mode === "downloading");
  ov.savedLayer.classList.toggle("active", ov.mode === "saved");
  ov.errorLayer.classList.toggle("active", ov.mode === "error");

  let targetWidth = COMPACT_WIDTH;
  if (ov.mode === "idle") {
    targetWidth = isExpandedIdle ? EXPANDED_SPLIT_WIDTH : COMPACT_WIDTH;
  } else if (ov.mode === "downloading") {
    targetWidth = Math.max(88, Math.ceil(ov.progressInner.scrollWidth) + 2);
  } else if (ov.mode === "saved") {
    targetWidth = Math.max(92, Math.ceil(ov.savedInner.scrollWidth) + 2);
  } else if (ov.mode === "error") {
    targetWidth = Math.max(96, Math.ceil(ov.errorInner.scrollWidth) + 2);
  }

  ov.pill.style.width = `${targetWidth}px`;
}

function setMode(ov: OverlayState, mode: PillMode): void {
  ov.mode = mode;

  if (ov.dismissTimer !== null) {
    window.clearTimeout(ov.dismissTimer);
    ov.dismissTimer = null;
  }

  if (mode === "saved") {
    scheduleSavedDismiss(ov);
  }
  syncPillMorph(ov);
}

function scheduleSavedDismiss(ov: OverlayState): void {
  if (ov.dismissTimer !== null) window.clearTimeout(ov.dismissTimer);
  ov.dismissTimer = window.setTimeout(() => {
    ov.dismissTimer = null;
    if (ov.mode === "saved" && !ov.pillHovered) {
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
  const nextLabel = job.status === "merging" ? "Merging" : `${Math.round(pct)}%`;
  if (ov.progressLabel.textContent !== nextLabel) {
    ov.progressLabel.textContent = nextLabel;
    syncPillMorph(ov);
  }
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
  syncPillMorph(ov);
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
    "position:fixed;top:0;left:0;width:0;height:0;z-index:2147483647;pointer-events:none;will-change:transform;display:none;";

  const shadow = host.attachShadow({ mode: "open" });

  const style = document.createElement("style");
  style.textContent = SHADOW_STYLES;

  const wrap = document.createElement("div");
  wrap.className = "wrap";
  stopSiteEvents(wrap);

  const pill = document.createElement("div");
  pill.className = "pill";

  // Layer 1: Idle circle -> expands leftward to [ ↓ | ▾ ]
  const idleLayer = document.createElement("div");
  idleLayer.className = "layer active";

  const idleInner = document.createElement("div");
  idleInner.className = "idle-inner";

  const quickBtn = document.createElement("button");
  quickBtn.type = "button";
  quickBtn.className = "split-main";
  quickBtn.title = "Instant download (Snatch)";
  quickBtn.setAttribute("aria-label", "Snatch video");
  quickBtn.innerHTML = `
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M8 2.25v7.5m0 0L4.75 6.5M8 9.75l3.25-3.25M3 13h10" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
  `;

  const splitReveal = document.createElement("div");
  splitReveal.className = "split-reveal";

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

  splitReveal.append(divider, chevronBtn);
  idleInner.append(quickBtn, splitReveal);
  idleLayer.appendChild(idleInner);

  // Layer 2: Morphing Progress [ ◔ 42% × ]
  const progressLayer = document.createElement("div");
  progressLayer.className = "layer";
  const progressInner = document.createElement("div");
  progressInner.className = "state-inner";
  progressInner.innerHTML = `
    <svg class="ring-svg" viewBox="0 0 16 16" aria-hidden="true">
      <circle class="ring-track" cx="8" cy="8" r="6.5"></circle>
      <circle class="ring-arc" cx="8" cy="8" r="6.5" stroke-dasharray="${RING_CIRCUMFERENCE.toFixed(2)}" stroke-dashoffset="${RING_CIRCUMFERENCE.toFixed(2)}"></circle>
    </svg>
  `;
  const ringArc = progressInner.querySelector<SVGCircleElement>(".ring-arc")!;
  const progressLabel = document.createElement("span");
  progressLabel.className = "pct-text";
  progressLabel.textContent = "0%";
  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "mini-action";
  cancelBtn.title = "Cancel download";
  cancelBtn.setAttribute("aria-label", "Cancel download");
  cancelBtn.textContent = "×";
  progressInner.append(progressLabel, cancelBtn);
  progressLayer.appendChild(progressInner);

  // Layer 3: Morphing Saved [ ✓ Saved Show ]
  const savedLayer = document.createElement("div");
  savedLayer.className = "layer";
  const savedInner = document.createElement("div");
  savedInner.className = "state-inner";
  savedInner.innerHTML = `
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M3.5 8.5l3 3 6-6.5" stroke="#6EE7B7" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
    <span class="saved-label">Saved</span>
  `;
  const showBtn = document.createElement("button");
  showBtn.type = "button";
  showBtn.className = "mini-action accent";
  showBtn.textContent = "Show";
  savedInner.appendChild(showBtn);
  savedLayer.appendChild(savedInner);

  // Layer 4: Morphing Error [ ● Failed Retry ]
  const errorLayer = document.createElement("div");
  errorLayer.className = "layer";
  const errorInner = document.createElement("div");
  errorInner.className = "state-inner";
  errorInner.innerHTML = `<span class="err-dot"></span><span>Failed</span>`;
  const retryBtn = document.createElement("button");
  retryBtn.type = "button";
  retryBtn.className = "mini-action accent";
  retryBtn.textContent = "Retry";
  errorInner.appendChild(retryBtn);
  errorLayer.appendChild(errorInner);

  pill.append(idleLayer, progressLayer, savedLayer, errorLayer);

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
    idleLayer,
    quickBtn,
    chevronBtn,
    progressLayer,
    progressInner,
    ringArc,
    progressLabel,
    cancelBtn,
    savedLayer,
    savedInner,
    showBtn,
    errorLayer,
    errorInner,
    retryBtn,
    mode: "idle",
    videoHovered: false,
    pillHovered: false,
    menuOpen: false,
    lastUrl: "",
    lastRequest: null,
    activeJobId: null,
    savedOutputPath: null,
    leaveTimer: null,
    dismissTimer: null,
    lastRightX: -9999,
    lastTopY: -9999,
    shown: false,
  };

  wrap.addEventListener("pointerenter", () => {
    ov.pillHovered = true;
    if (ov.leaveTimer !== null) {
      window.clearTimeout(ov.leaveTimer);
      ov.leaveTimer = null;
    }
    if (ov.dismissTimer !== null) {
      window.clearTimeout(ov.dismissTimer);
      ov.dismissTimer = null;
    }
    syncPillMorph(ov);
  });

  wrap.addEventListener("pointerleave", () => {
    ov.pillHovered = false;
    if (ov.mode === "saved") {
      scheduleSavedDismiss(ov);
    }
    syncPillMorph(ov);
  });

  wrap.addEventListener("focusin", () => {
    ov.pillHovered = true;
    syncPillMorph(ov);
  });

  wrap.addEventListener("focusout", () => {
    if (!wrap.matches(":focus-within")) {
      ov.pillHovered = false;
      syncPillMorph(ov);
    }
  });

  // Left side: 1-click instant download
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

  // Right side: open scannable quality picker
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
    syncPillMorph(ov);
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

    // Anchor strictly to the top-right edge of the video so leftward morphs NEVER shift right!
    const rightX = Math.round(Math.max(48, Math.min(vw - 12, rect.right - 12)));
    const topY = Math.round(Math.max(10, Math.min(vh - 44, rect.top + 12)));

    if (rightX !== ov.lastRightX || topY !== ov.lastTopY) {
      ov.lastRightX = rightX;
      ov.lastTopY = topY;
      ov.host.style.transform = `translate3d(${rightX}px, ${topY}px, 0)`;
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
      if (!ov.videoHovered) {
        ov.videoHovered = true;
        syncPillMorph(ov);
      }
      scheduleReposition();
    } else {
      const ov = overlays.get(video);
      if (ov && ov.videoHovered && ov.leaveTimer === null) {
        ov.leaveTimer = window.setTimeout(() => {
          ov.leaveTimer = null;
          ov.videoHovered = false;
          syncPillMorph(ov);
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
        getOrCreateOverlay(video);
      } else {
        visibleVideos.delete(video);
        const ov = overlays.get(video);
        if (ov && ov.videoHovered) {
          ov.videoHovered = false;
          syncPillMorph(ov);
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

document.querySelectorAll("video").forEach(trackVideo);
