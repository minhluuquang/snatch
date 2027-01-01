import {
  STORAGE_JOBS_KEY,
  type DownloadJob,
  type ProbeResult,
} from "../shared/protocol";
import { resolveVideoTarget } from "./sites";

const MIN_VIDEO_WIDTH = 200;
const MIN_VIDEO_HEIGHT = 120;
const HOVER_GRACE_MS = 260;
const HOVER_PREFETCH_DELAY_MS = 180;
const AUTO_PREFETCH_DELAY_MS = 450;
const LOCAL_PROBE_TTL_MS = 5 * 60 * 1000;
const SAVED_DISMISS_MS = 4500;
const RING_CIRCUMFERENCE = 2 * Math.PI * 6.5; // r = 6.5 -> ~40.84

// Exact pre-computed stage widths -> ZERO synchronous scrollWidth layout reads during morph!
const W_COMPACT = 32;
const W_SPLIT = 64;
const W_PROGRESS = 98;
const W_MERGING = 116;
const W_SAVED = 128;
const W_SAVED_NO_SHOW = 92;
const W_ERROR = 118;

type PillMode = "idle" | "downloading" | "saved" | "error";

interface DownloadReqPayload {
  site?: "youtube" | "x" | "known" | "generic";
  url: string;
  mediaUrl?: string;
  mediaId?: string;
  playlistIndex?: number;
  title?: string;
  formatId?: string;
  qualityLabel?: string;
}

interface OverlayState {
  video: HTMLVideoElement;
  host: HTMLDivElement;
  wrap: HTMLDivElement;
  pill: HTMLDivElement;
  menu: HTMLDivElement;

  idleLayer: HTMLDivElement;
  quickBtn: HTMLButtonElement;
  chevronBtn: HTMLButtonElement;

  progressLayer: HTMLDivElement;
  ringArc: SVGCircleElement;
  progressLabel: HTMLSpanElement;
  cancelBtn: HTMLButtonElement;

  savedLayer: HTMLDivElement;
  checkPath: SVGPathElement;
  showBtn: HTMLButtonElement;

  errorLayer: HTMLDivElement;
  retryBtn: HTMLButtonElement;

  mode: PillMode;
  videoHovered: boolean;
  pillHovered: boolean;
  menuOpen: boolean;
  lastTargetKey: string;
  lastRequest: DownloadReqPayload | null;
  activeJobId: string | null;
  savedOutputPath: string | null;
  leaveTimer: number | null;
  dismissTimer: number | null;
  prefetchTimer: number | null;
  prefetchedKey: string;
  prefetchedAt: number;
  prefetchedProbe: ProbeResult | null;
  prefetchPromise: Promise<ProbeResult | null> | null;
  lastRightX: number;
  lastTopY: number;
  lastWidth: number;
  shown: boolean;

  // Silky 60/120fps rAF progress ring damper
  displayPct: number;
  targetPct: number;
  isMerging: boolean;
  pendingDonePath: string | null;
  pendingDone: boolean;
  lerpRafId: number | null;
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
    --spring: linear(
      0, 0.008, 0.032 2.2%, 0.125 5.1%, 0.495 12.1%, 0.785 18.8%,
      0.942 24.9%, 1.015 30.8%, 1.036 36.2%, 1.033 41.8%,
      1.015 51.6%, 1.003 62.5%, 0.999 76.2%, 1
    );
    --ease-out: cubic-bezier(0.22, 1, 0.36, 1);
  }
  *, *::before, *::after {
    box-sizing: border-box;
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
    transform: translate3d(0, -3px, 0) scale(0.9);
    transform-origin: top right;
    pointer-events: none;
    will-change: transform, opacity;
    transition: opacity 200ms var(--ease-out),
                transform 360ms var(--spring);
  }
  .wrap.visible,
  .wrap:focus-within {
    opacity: 1;
    transform: translate3d(0, 0, 0) scale(1);
    pointer-events: auto;
  }

  /* 120fps Dynamic Island capsule: NO backdrop-filter readback stall over hardware <video>! */
  .pill {
    position: relative;
    height: 32px;
    width: ${W_COMPACT}px;
    border-radius: 999px;
    background: linear-gradient(180deg, rgba(34, 31, 29, 0.95) 0%, rgba(21, 19, 18, 0.95) 100%);
    border: 1px solid rgba(245, 243, 239, 0.14);
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.44);
    color: #F5F3EF;
    overflow: hidden;
    isolation: isolate;
    contain: layout style;
    will-change: width, transform;
    transition: width 440ms var(--spring),
                border-color 220ms ease,
                box-shadow 260ms ease;
  }
  .pill::after {
    content: "";
    position: absolute;
    inset: 0;
    border-radius: inherit;
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.09);
    pointer-events: none;
    z-index: 4;
  }
  .pill:hover {
    border-color: rgba(245, 243, 239, 0.25);
  }
  .pill.mode-downloading {
    border-color: rgba(229, 154, 84, 0.38);
    box-shadow: 0 6px 22px rgba(0, 0, 0, 0.46), 0 0 0 1px rgba(229, 154, 84, 0.10);
  }
  .pill.mode-saved {
    border-color: rgba(110, 231, 183, 0.44);
    box-shadow: 0 6px 22px rgba(0, 0, 0, 0.46), 0 0 14px rgba(110, 231, 183, 0.18);
  }
  .pill.mode-error {
    border-color: rgba(248, 113, 113, 0.40);
  }

  /* Pure compositor cross-fade layers (ZERO filter:blur offscreen passes!) */
  .layer {
    position: absolute;
    inset: 0;
    border-radius: inherit;
    overflow: hidden;
    display: flex;
    align-items: stretch;
    justify-content: flex-start;
    opacity: 0;
    transform: scale(0.92);
    pointer-events: none;
    will-change: opacity, transform;
    transition: opacity 190ms var(--ease-out),
                transform 340ms var(--spring);
  }
  .layer.active {
    opacity: 1;
    transform: scale(1);
    pointer-events: auto;
  }

  /* Idle layout: [ ▾ | ↓ ] — primary download stays stationary on RIGHT, quality chevron slides out LEFT.
     Inner width = 30px (compact) -> 62px (expanded: 31px + 31px exact edge-to-edge). */
  .idle-inner {
    display: flex;
    align-items: stretch;
    justify-content: flex-end;
    height: 100%;
    width: 100%;
  }
  .left-drawer {
    position: relative;
    display: flex;
    align-items: stretch;
    flex: 0 0 31px;
    height: 100%;
    opacity: 0;
    transform: translate3d(6px, 0, 0);
    pointer-events: none;
    will-change: opacity, transform;
    transition: opacity 180ms var(--ease-out),
                transform 380ms var(--spring);
  }
  .pill.expanded .left-drawer {
    flex: 1 0 31px;
    opacity: 1;
    transform: translate3d(0, 0, 0);
    pointer-events: auto;
  }
  .split-main,
  .split-chev {
    appearance: none;
    border: none;
    margin: 0;
    padding: 0;
    background: transparent;
    color: #F5F3EF;
    height: 100%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    flex-shrink: 0;
    border-radius: 0;
    transition: background 140ms ease, color 140ms ease;
  }
  .split-main {
    flex: 0 0 30px;
  }
  .pill.expanded .split-main {
    flex: 0 0 31px;
    padding-right: 1px;
  }
  .split-main:hover {
    background: rgba(229, 154, 84, 0.22);
    color: #E59A54;
  }
  .split-main svg {
    transition: transform 120ms var(--ease-out);
  }
  .split-main:active svg {
    transform: scale(0.86);
  }
  .mini-action:active {
    transform: scale(0.88);
  }
  .split-chev {
    width: 100%;
    padding-left: 1px;
    color: #A8A29E;
  }
  .split-chev:hover,
  .split-chev.open {
    background: rgba(245, 243, 239, 0.11);
    color: #F5F3EF;
  }
  .split-chev svg {
    transition: transform 340ms var(--spring);
  }
  .split-chev:active svg {
    transform: scale(0.86);
  }
  .split-chev.open svg {
    transform: rotate(180deg);
  }
  .split-chev.open:active svg {
    transform: rotate(180deg) scale(0.86);
  }
  .split-divider {
    position: absolute;
    right: 0;
    top: 50%;
    transform: translateY(-50%);
    width: 1px;
    height: 14px;
    background: rgba(245, 243, 239, 0.14);
    pointer-events: none;
    z-index: 2;
  }

  /* Active / Saved / Error inner rows */
  .state-inner {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 7px;
    width: 100%;
    height: 100%;
    padding: 0 9px;
    white-space: nowrap;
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
    /* No CSS transition needed — driven at silky 60/120fps by rAF lerp! */
  }
  .pct-text {
    color: #F5F3EF;
    min-width: 30px;
    text-align: left;
  }
  .check-path {
    stroke: #6EE7B7;
    stroke-width: 1.9;
    stroke-linecap: round;
    stroke-linejoin: round;
    stroke-dasharray: 20;
    stroke-dashoffset: 20;
  }
  .layer.active .check-path {
    animation: drawCheck 340ms var(--ease-out) 60ms forwards;
  }
  @keyframes drawCheck {
    to { stroke-dashoffset: 0; }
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
    transition: background 140ms ease, color 140ms ease, transform 120ms var(--ease-out);
  }
  .mini-action:hover {
    background: rgba(245, 243, 239, 0.12);
    color: #F5F3EF;
  }
  .mini-action.accent {
    color: #E59A54;
    background: rgba(229, 154, 84, 0.16);
  }
  .mini-action.accent:hover {
    background: rgba(229, 154, 84, 0.28);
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
    background: rgba(24, 22, 20, 0.95);
    border: 1px solid rgba(245, 243, 239, 0.12);
    border-radius: 12px;
    padding: 5px;
    box-shadow: 0 16px 38px rgba(0, 0, 0, 0.56), inset 0 1px 0 rgba(255, 255, 255, 0.06);
    backdrop-filter: blur(18px) saturate(135%);
    -webkit-backdrop-filter: blur(18px) saturate(135%);
    display: none;
    transform-origin: top right;
  }
  .menu.open {
    display: block;
    animation: menuIn 280ms var(--spring);
  }
  @keyframes menuIn {
    from { opacity: 0; transform: translate3d(0, -6px, 0) scale(0.95); }
    to   { opacity: 1; transform: translate3d(0, 0, 0) scale(1); }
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
    background: rgba(229, 154, 84, 0.15);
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
    word-break: break-word;
    overflow-wrap: anywhere;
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

  let targetWidth = W_COMPACT;
  if (ov.mode === "idle") {
    targetWidth = isExpandedIdle ? W_SPLIT : W_COMPACT;
  } else if (ov.mode === "downloading") {
    targetWidth = ov.isMerging ? W_MERGING : W_PROGRESS;
  } else if (ov.mode === "saved") {
    targetWidth = ov.savedOutputPath ? W_SAVED : W_SAVED_NO_SHOW;
  } else if (ov.mode === "error") {
    targetWidth = W_ERROR;
  }

  if (targetWidth !== ov.lastWidth) {
    ov.lastWidth = targetWidth;
    ov.pill.style.width = `${targetWidth}px`;
  }
}

function stopProgressLerp(ov: OverlayState): void {
  if (ov.lerpRafId !== null) {
    cancelAnimationFrame(ov.lerpRafId);
    ov.lerpRafId = null;
  }
}

function tickProgressLerp(ov: OverlayState): void {
  ov.lerpRafId = null;
  if (ov.mode !== "downloading") return;

  const diff = ov.targetPct - ov.displayPct;
  if (Math.abs(diff) <= 0.25) {
    ov.displayPct = ov.targetPct;
  } else {
    ov.displayPct += diff * (ov.pendingDone ? 0.28 : 0.16);
  }

  const offset = RING_CIRCUMFERENCE * (1 - ov.displayPct / 100);
  ov.ringArc.style.strokeDashoffset = `${offset.toFixed(2)}`;
  ov.progressLabel.textContent = ov.isMerging
    ? "Merging"
    : `${Math.round(ov.displayPct)}%`;

  if (ov.pendingDone && ov.displayPct >= 99.5) {
    ov.pendingDone = false;
    ov.savedOutputPath = ov.pendingDonePath;
    ov.pendingDonePath = null;
    ov.showBtn.style.display = ov.savedOutputPath ? "inline-flex" : "none";
    setMode(ov, "saved");
    return;
  }

  if (ov.displayPct !== ov.targetPct || ov.pendingDone) {
    ov.lerpRafId = requestAnimationFrame(() => tickProgressLerp(ov));
  }
}

function kickProgressLerp(ov: OverlayState): void {
  if (ov.lerpRafId === null) {
    ov.lerpRafId = requestAnimationFrame(() => tickProgressLerp(ov));
  }
}

function setMode(ov: OverlayState, mode: PillMode): void {
  ov.mode = mode;
  if (mode !== "downloading") {
    stopProgressLerp(ov);
    ov.isMerging = false;
    ov.pendingDone = false;
  }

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
    ov.isMerging = false;
    ov.targetPct = 100;
    ov.pendingDone = true;
    ov.pendingDonePath = job.outputPath ?? null;
    kickProgressLerp(ov);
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

  const nextMerging = job.status === "merging";
  if (nextMerging !== ov.isMerging) {
    ov.isMerging = nextMerging;
    syncPillMorph(ov);
  }

  const incoming = Math.max(0, Math.min(99, job.progress || 0));
  if (incoming > ov.targetPct) {
    ov.targetPct = incoming;
    kickProgressLerp(ov);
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
  opts: DownloadReqPayload
): Promise<void> {
  ov.lastRequest = opts;
  closeMenu(ov);
  ov.displayPct = 0;
  ov.targetPct = 4; // subtle immediate launch cue
  ov.isMerging = false;
  ov.pendingDone = false;
  ov.pendingDonePath = null;
  ov.ringArc.style.strokeDashoffset = `${RING_CIRCUMFERENCE.toFixed(2)}`;
  ov.progressLabel.textContent = "0%";
  setMode(ov, "downloading");
  kickProgressLerp(ov);

  try {
    const res = (await chrome.runtime.sendMessage({
      type: "START_DOWNLOAD",
      site: opts.site,
      url: opts.url,
      mediaUrl: opts.mediaUrl,
      mediaId: opts.mediaId,
      playlistIndex: opts.playlistIndex,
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

function buildTargetKey(t: {
  url: string;
  mediaUrl?: string;
  mediaId?: string;
  playlistIndex?: number;
}): string {
  return `${t.url}|${t.mediaUrl ?? ""}#${t.mediaId ?? ""}:${t.playlistIndex ?? ""}`;
}

function isDedicatedVideoPage(): boolean {
  const host = window.location.hostname.toLowerCase();
  const path = window.location.pathname;
  if (/(^|\.)youtube\.com$|(^|\.)youtu\.be$/.test(host)) {
    return (
      path === "/watch" ||
      path.startsWith("/shorts/") ||
      path.startsWith("/live/") ||
      path.startsWith("/embed/")
    );
  }
  if (/(^|\.)(x|twitter)\.com$/.test(host)) {
    return /\/status\/\d+/.test(path);
  }
  // On generic/known sites, auto-prefetch only when the page has a single main video
  return observedVideos.size <= 2;
}

function prefetchFormats(ov: OverlayState, force = false): Promise<ProbeResult | null> {
  if (!ov.video.isConnected) return Promise.resolve(null);
  const rect = ov.video.getBoundingClientRect();
  if (rect.width < MIN_VIDEO_WIDTH || rect.height < MIN_VIDEO_HEIGHT) {
    return Promise.resolve(null);
  }

  const target = resolveVideoTarget(ov.video);
  if (!target.url) return Promise.resolve(null);
  const key = buildTargetKey(target);

  if (
    !force &&
    ov.prefetchedKey === key &&
    ov.prefetchedProbe &&
    Date.now() - ov.prefetchedAt < LOCAL_PROBE_TTL_MS
  ) {
    return Promise.resolve(ov.prefetchedProbe);
  }

  if (ov.prefetchPromise && ov.prefetchedKey === key) {
    return ov.prefetchPromise;
  }

  ov.prefetchedKey = key;
  let p!: Promise<ProbeResult | null>;
  p = (async (): Promise<ProbeResult | null> => {
    try {
      const response = (await chrome.runtime.sendMessage({
        type: "PROBE_VIDEO",
        site: target.site,
        url: target.url,
        mediaUrl: target.mediaUrl,
        mediaId: target.mediaId,
        playlistIndex: target.playlistIndex,
        pageUrl: window.location.href,
        prefetch: true,
      })) as { ok?: boolean; probe?: ProbeResult };

      if (response?.ok && response.probe && ov.prefetchedKey === key) {
        ov.prefetchedProbe = response.probe;
        ov.prefetchedAt = Date.now();
        return response.probe;
      }
      return null;
    } catch {
      return null;
    } finally {
      if (ov.prefetchPromise === p) {
        ov.prefetchPromise = null;
      }
    }
  })();

  ov.prefetchPromise = p;
  return p;
}

function schedulePrefetch(ov: OverlayState, delayMs: number): void {
  if (ov.prefetchTimer !== null) {
    window.clearTimeout(ov.prefetchTimer);
    ov.prefetchTimer = null;
  }
  if (delayMs <= 0) {
    void prefetchFormats(ov);
    return;
  }
  ov.prefetchTimer = window.setTimeout(() => {
    ov.prefetchTimer = null;
    void prefetchFormats(ov);
  }, delayMs);
}

function cancelScheduledPrefetch(ov: OverlayState): void {
  if (ov.prefetchTimer !== null) {
    window.clearTimeout(ov.prefetchTimer);
    ov.prefetchTimer = null;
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
  target: {
    site?: "youtube" | "x" | "known" | "generic";
    url: string;
    mediaUrl?: string;
    mediaId?: string;
    playlistIndex?: number;
  }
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
        site: target.site,
        url: probe.webpageUrl || target.url,
        mediaUrl: target.mediaUrl,
        mediaId: probe.mediaId || target.mediaId,
        playlistIndex: probe.playlistIndex || target.playlistIndex,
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

  // Layer 1: [ ▾ | ↓ ] — quality chevron slides out LEFT, primary download stays stationary on RIGHT
  const idleLayer = document.createElement("div");
  idleLayer.className = "layer active";

  const idleInner = document.createElement("div");
  idleInner.className = "idle-inner";

  const leftDrawer = document.createElement("div");
  leftDrawer.className = "left-drawer";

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

  const divider = document.createElement("span");
  divider.className = "split-divider";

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

  leftDrawer.append(chevronBtn, divider);
  idleInner.append(leftDrawer, quickBtn);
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
      <path class="check-path" d="M3.2 8.4l3.1 3.1 6.5-6.8"/>
    </svg>
    <span class="saved-label">Saved</span>
  `;
  const checkPath = savedInner.querySelector<SVGPathElement>(".check-path")!;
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
    ringArc,
    progressLabel,
    cancelBtn,
    savedLayer,
    checkPath,
    showBtn,
    errorLayer,
    retryBtn,
    mode: "idle",
    videoHovered: false,
    pillHovered: false,
    menuOpen: false,
    lastTargetKey: "",
    lastRequest: null,
    activeJobId: null,
    savedOutputPath: null,
    leaveTimer: null,
    dismissTimer: null,
    prefetchTimer: null,
    prefetchedKey: "",
    prefetchedAt: 0,
    prefetchedProbe: null,
    prefetchPromise: null,
    lastRightX: -9999,
    lastTopY: -9999,
    lastWidth: W_COMPACT,
    shown: false,
    displayPct: 0,
    targetPct: 0,
    isMerging: false,
    pendingDonePath: null,
    pendingDone: false,
    lerpRafId: null,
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
    // Warm formats immediately when hovering the pill so clicking ▾ is instant
    schedulePrefetch(ov, 0);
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

  // Right side: stationary 1-click instant download
  quickBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    ev.preventDefault();
    const target = resolveVideoTarget(video);
    ov.lastTargetKey = `${target.url}#${target.mediaId ?? ""}:${target.playlistIndex ?? ""}`;
    void triggerDownload(ov, {
      site: target.site,
      url: target.url,
      mediaUrl: target.mediaUrl,
      mediaId: target.mediaId,
      playlistIndex: target.playlistIndex,
      title: target.titleHint,
    });
  });

  // Left drawer: quality picker popover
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
    const key = buildTargetKey(target);
    ov.lastTargetKey = `${target.url}#${target.mediaId ?? ""}:${target.playlistIndex ?? ""}`;
    ov.menuOpen = true;
    ov.menu.classList.add("open");
    ov.chevronBtn.classList.add("open");
    syncPillMorph(ov);

    // 0ms instant render when background prefetch already completed!
    if (
      ov.prefetchedKey === key &&
      ov.prefetchedProbe &&
      Date.now() - ov.prefetchedAt < LOCAL_PROBE_TTL_MS
    ) {
      renderQualityMenu(ov, ov.prefetchedProbe, target);
      return;
    }

    ov.menu.innerHTML = `<div class="menu-status"><span class="spinner"></span><span>Loading formats…</span></div>`;

    try {
      // Join any in-flight prefetch for this video instead of spawning a second probe
      if (ov.prefetchPromise && ov.prefetchedKey === key) {
        const warmed = await ov.prefetchPromise;
        if (!ov.menuOpen) return;
        if (warmed) {
          renderQualityMenu(ov, warmed, target);
          return;
        }
      }

      const response = (await chrome.runtime.sendMessage({
        type: "PROBE_VIDEO",
        site: target.site,
        url: target.url,
        mediaUrl: target.mediaUrl,
        mediaId: target.mediaId,
        playlistIndex: target.playlistIndex,
        pageUrl: window.location.href,
      })) as { ok?: boolean; probe?: ProbeResult; error?: string };

      if (!ov.menuOpen) return;
      if (!response?.ok || !response.probe) {
        ov.menu.innerHTML = `<div class="menu-status">${
          response?.error ?? "Helper offline — open Snatch popup."
        }</div>`;
        return;
      }

      ov.prefetchedKey = key;
      ov.prefetchedProbe = response.probe;
      ov.prefetchedAt = Date.now();
      renderQualityMenu(ov, response.probe, target);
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
  stopProgressLerp(ov);
  if (ov.activeJobId) activeJobToOverlay.delete(ov.activeJobId);
  if (ov.leaveTimer !== null) window.clearTimeout(ov.leaveTimer);
  if (ov.dismissTimer !== null) window.clearTimeout(ov.dismissTimer);
  cancelScheduledPrefetch(ov);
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

    if (ov.menuOpen && ov.lastTargetKey) {
      const t = resolveVideoTarget(video);
      const curKey = `${t.url}#${t.mediaId ?? ""}:${t.playlistIndex ?? ""}`;
      if (curKey !== ov.lastTargetKey) {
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
        schedulePrefetch(ov, HOVER_PREFETCH_DELAY_MS);
      }
      scheduleReposition();
    } else {
      const ov = overlays.get(video);
      if (ov && ov.videoHovered && ov.leaveTimer === null) {
        cancelScheduledPrefetch(ov);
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
        const ov = getOrCreateOverlay(video);
        if (isDedicatedVideoPage()) {
          schedulePrefetch(ov, AUTO_PREFETCH_DELAY_MS);
        }
      } else {
        visibleVideos.delete(video);
        const ov = overlays.get(video);
        if (ov) {
          cancelScheduledPrefetch(ov);
          if (ov.videoHovered) {
            ov.videoHovered = false;
            syncPillMorph(ov);
          }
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
  const onVideoReady = () => {
    scheduleReposition();
    const ov = overlays.get(video);
    if (ov && visibleVideos.has(video) && isDedicatedVideoPage()) {
      schedulePrefetch(ov, AUTO_PREFETCH_DELAY_MS);
    }
  };
  video.addEventListener("loadedmetadata", onVideoReady, { passive: true });
  video.addEventListener("playing", onVideoReady, { passive: true });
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
    ov.prefetchedKey = "";
    ov.prefetchedProbe = null;
    if (visibleVideos.has(ov.video) && isDedicatedVideoPage()) {
      schedulePrefetch(ov, AUTO_PREFETCH_DELAY_MS);
    }
  }
  scheduleReposition();
});

document.querySelectorAll("video").forEach(trackVideo);
