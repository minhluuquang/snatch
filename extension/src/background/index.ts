import {
  DEFAULT_SETTINGS,
  NATIVE_HOST_NAME,
  STORAGE_JOBS_KEY,
  STORAGE_SETTINGS_KEY,
  STORAGE_UPDATE_KEY,
  UPDATE_MANIFEST_URL,
  qualityToFormatId,
  qualityToLabel,
  type CookieEntry,
  type DownloadJob,
  type ExtensionRequest,
  type HelperStatus,
  type NativeRequest,
  type NativeResponse,
  type ProbeResult,
  type UpdateInfo,
  type UserSettings,
} from "../shared/protocol";
import { syncToolbarIcon } from "./toolbarIcon";

const UPDATE_ALARM_NAME = "snatch_check_update";
const PROBE_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_CONCURRENT_PREFETCHES = 2;
const PROGRESS_FLUSH_MS = 120;
const SNIFF_KEY_PREFIX = "snatch_sniff_";
const MIN_DIRECT_VIDEO_BYTES = 30_000;

interface SniffedEntry {
  url: string;
  mimeType: string;
  priority: number; // 3 = HLS/DASH manifest, 2 = full mp4/webm, 1 = other video
  contentLength: number;
  detectedAt: number;
}

let nativePort: chrome.runtime.Port | null = null;
const pendingRequests = new Map<
  string,
  {
    resolve: (res: NativeResponse) => void;
    reject: (err: Error) => void;
  }
>();

const probeCache = new Map<string, { at: number; probe: ProbeResult }>();
const probeInFlight = new Map<string, Promise<ProbeResult>>();
let activePrefetchCount = 0;
const tabPathMap = new Map<number, string>();

// Native chrome.downloads tracking for direct single-file generic media streams
interface NativeBrowserDownload {
  jobId: string;
  downloadId: number;
  url: string;
  pageUrl: string;
  title: string;
  formatId: string;
  qualityLabel: string;
  startedAt: number;
  samples: Array<{ t: number; bytes: number }>;
  lastSpeed: string;
  lastEta: string;
  fallbackTried: boolean;
}
const browserDownloadsByJob = new Map<string, NativeBrowserDownload>();
const browserDownloadsByDlId = new Map<number, NativeBrowserDownload>();
const completedBrowserDlIdByPath = new Map<string, number>();
const nativeJobAlias = new Map<string, string>(); // helperJobId -> uiJobId
let browserPollTimer: ReturnType<typeof setInterval> | null = null;

// Coalesce high-frequency yt-dlp progress frames so storage writes stay light
const pendingJobPatches = new Map<string, Partial<DownloadJob> & { id: string }>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function makeId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/, "").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.replace(/^v/, "").split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function friendlyErrorMessage(raw: string): string {
  const lower = raw.toLowerCase();
  if (lower.includes("drm") || lower.includes("widevine")) {
    return "This video is DRM-protected and cannot be downloaded.";
  }
  if (lower.includes("cloudflare") || lower.includes("anti-bot")) {
    return "This site restricts external scraping. Press Play on the video for a second so Snatch detects the stream, then try again.";
  }
  if (lower.includes("unsupported url")) {
    return "No downloadable video stream detected yet. Press Play on the video and try again.";
  }
  // Strip raw yt-dlp CLI flags from user-facing messages
  return raw.replace(/;\s*try again with\s+--[^\n]+/i, "").trim();
}

function sanitizeFilename(raw: string, ext: string): string {
  const cleaned = raw
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 96);
  const base = cleaned || `Snatch Video ${Date.now()}`;
  return `Snatch/${base}.${ext}`;
}

function inferVideoExt(url: string, mimeType?: string): string {
  const m = url.match(/\.(mp4|webm|mov|mkv)(?:\/|\?|$)/i);
  if (m?.[1]) return m[1].toLowerCase();
  if (mimeType?.includes("webm")) return "webm";
  if (mimeType?.includes("quicktime")) return "mov";
  if (mimeType?.includes("matroska")) return "mkv";
  return "mp4";
}

function isManifestUrl(url: string, mimeType?: string): boolean {
  if (mimeType && (mimeType.includes("mpegurl") || mimeType.includes("dash+xml"))) {
    return true;
  }
  return /\.(m3u8|mpd)(?:\/|\?|$)/i.test(url);
}

function isDirectSingleFileMedia(url: string, sniffed?: SniffedEntry): boolean {
  if (!/^https?:\/\//i.test(url)) return false;
  if (isManifestUrl(url, sniffed?.mimeType)) return false;
  if (sniffed?.mimeType?.startsWith("video/")) return true;
  if (/\.(mp4|webm|mov|mkv)(?:\/|\?|$)/i.test(url)) return true;
  if (/\/get_file\//i.test(url)) return true;
  return false;
}

function formatSpeedBps(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return "";
  if (bps >= 1024 * 1024) return `${(bps / (1024 * 1024)).toFixed(1)} MB/s`;
  if (bps >= 1024) return `${Math.round(bps / 1024)} KB/s`;
  return `${Math.round(bps)} B/s`;
}

function formatEtaSec(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0 || sec > 86400) return "";
  const total = Math.max(1, Math.round(sec));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return m > 0 ? `${h}h ${m}m left` : `${h}h left`;
  }
  if (m > 0) {
    return s > 0 && m < 10 ? `${m}m ${s}s left` : `${m} mins left`;
  }
  return `${s} secs left`;
}

function normalizeHelperSpeed(raw?: string): string | undefined {
  if (!raw) return undefined;
  const s = raw.trim().replace(/^~\s*/, "");
  if (!s || /^unknown/i.test(s) || /^n\/?a$/i.test(s) || /^0(\.0+)?\s*b\/s$/i.test(s)) {
    return undefined;
  }
  return s.replace(/MiB\/s/i, "MB/s").replace(/KiB\/s/i, "KB/s").replace(/GiB\/s/i, "GB/s");
}

function normalizeHelperEta(raw?: string): string | undefined {
  if (!raw) return undefined;
  const s = raw.trim();
  if (!s || /^unknown/i.test(s) || /^n\/?a$/i.test(s)) return undefined;
  const parts = s.split(":").map((p) => parseInt(p, 10));
  if (parts.every((n) => Number.isFinite(n))) {
    if (parts.length === 2) return formatEtaSec(parts[0] * 60 + parts[1]);
    if (parts.length === 3) return formatEtaSec(parts[0] * 3600 + parts[1] * 60 + parts[2]);
  }
  return s;
}

function pollSingleBrowserDownload(entry: NativeBrowserDownload, now: number): void {
  chrome.downloads.search({ id: entry.downloadId }, (items) => {
    const item = items?.[0];
    if (!item) return;

    if (item.state === "complete") {
      browserDownloadsByDlId.delete(entry.downloadId);
      browserDownloadsByJob.delete(entry.jobId);
      const outPath = item.filename || undefined;
      if (outPath) completedBrowserDlIdByPath.set(outPath, entry.downloadId);
      const total = item.fileSize > 0 ? item.fileSize : item.totalBytes > 0 ? item.totalBytes : undefined;
      queueJobPatch(
        {
          id: entry.jobId,
          title: entry.title,
          status: "done",
          progress: 100,
          downloadedBytes: total,
          outputPath: outPath,
          filesize: total,
        },
        true
      );
      return;
    }

    if (item.state === "interrupted") {
      browserDownloadsByDlId.delete(entry.downloadId);
      browserDownloadsByJob.delete(entry.jobId);
      queueJobPatch(
        {
          id: entry.jobId,
          status: item.error === "USER_CANCELED" ? "cancelled" : "error",
          error: item.error === "USER_CANCELED" ? "Cancelled" : friendlyErrorMessage(item.error || "Download interrupted"),
        },
        true
      );
      return;
    }

    const received = Math.max(0, item.bytesReceived || 0);
    const total = item.totalBytes > 0 ? item.totalBytes : 0;
    const pct = total > 0 ? Math.min(99, (received / total) * 100) : Math.max(1, Math.min(95, received > 0 ? 10 : 1));

    // Maintain a 2.5s sliding window just like Chrome's built-in download speed estimator
    entry.samples.push({ t: now, bytes: received });
    const cutoff = now - 2500;
    while (entry.samples.length > 2 && entry.samples[0].t < cutoff) {
      entry.samples.shift();
    }

    let bps = 0;
    const oldest = entry.samples[0];
    const windowSec = (now - oldest.t) / 1000;
    if (windowSec >= 0.25 && received > oldest.bytes) {
      bps = (received - oldest.bytes) / windowSec;
    } else if (received > 0) {
      const elapsedSec = Math.max(0.25, (now - entry.startedAt) / 1000);
      bps = received / elapsedSec;
    }

    if (bps > 0) {
      entry.lastSpeed = formatSpeedBps(bps);
    }

    // Prefer Chrome's own estimatedEndTime when available, else compute from sliding speed
    let eta = "";
    if (item.estimatedEndTime) {
      const remSec = (Date.parse(item.estimatedEndTime) - now) / 1000;
      if (Number.isFinite(remSec) && remSec > 0) {
        eta = formatEtaSec(remSec);
      }
    }
    if (!eta && total > received && bps > 0) {
      eta = formatEtaSec((total - received) / bps);
    }
    if (eta) {
      entry.lastEta = eta;
    }

    queueJobPatch({
      id: entry.jobId,
      browserDownloadId: entry.downloadId,
      status: "downloading",
      progress: pct,
      speed: entry.lastSpeed || undefined,
      eta: entry.lastEta || undefined,
      downloadedBytes: received > 0 ? received : undefined,
      filesize: total || undefined,
    });
  });
}

function ensureBrowserDownloadPoller(): void {
  if (browserPollTimer !== null) return;
  browserPollTimer = setInterval(() => {
    if (browserDownloadsByDlId.size === 0) {
      if (browserPollTimer !== null) {
        clearInterval(browserPollTimer);
        browserPollTimer = null;
      }
      return;
    }
    const now = Date.now();
    for (const entry of Array.from(browserDownloadsByDlId.values())) {
      pollSingleBrowserDownload(entry, now);
    }
  }, 300);
}

// Re-attach to any active chrome.downloads jobs after MV3 service worker wakeup or reload
async function rehydrateBrowserDownloads(): Promise<void> {
  try {
    const jobs = await getJobs();
    const activeJobs = jobs.filter((j) => j.status === "downloading");
    if (activeJobs.length === 0) return;

    const allChromeDownloads = await chrome.downloads.search({
      orderBy: ["-startTime"],
      limit: 30,
    });

    const now = Date.now();
    for (const job of activeJobs) {
      if (browserDownloadsByJob.has(job.id)) continue;

      const match =
        (job.browserDownloadId !== undefined
          ? allChromeDownloads.find((d) => d.id === job.browserDownloadId)
          : undefined) ??
        allChromeDownloads.find(
          (d) =>
            d.state === "in_progress" &&
            (d.url === job.url || d.finalUrl === job.url)
        ) ??
        allChromeDownloads.find(
          (d) =>
            (d.url === job.url || d.finalUrl === job.url) &&
            Math.abs(Date.parse(d.startTime) - job.createdAt) < 120_000
        );

      if (!match) continue;

      if (match.state === "complete") {
        const outPath = match.filename || undefined;
        if (outPath) completedBrowserDlIdByPath.set(outPath, match.id);
        const total =
          match.fileSize > 0
            ? match.fileSize
            : match.totalBytes > 0
              ? match.totalBytes
              : undefined;
        queueJobPatch(
          {
            id: job.id,
            browserDownloadId: match.id,
            status: "done",
            progress: 100,
            downloadedBytes: total,
            outputPath: outPath,
            filesize: total,
          },
          true
        );
        continue;
      }

      if (match.state === "interrupted") {
        queueJobPatch(
          {
            id: job.id,
            browserDownloadId: match.id,
            status: match.error === "USER_CANCELED" ? "cancelled" : "error",
            error:
              match.error === "USER_CANCELED"
                ? "Cancelled"
                : friendlyErrorMessage(match.error || "Download interrupted"),
          },
          true
        );
        continue;
      }

      const startedMs = Date.parse(match.startTime) || job.createdAt || now;
      const entry: NativeBrowserDownload = {
        jobId: job.id,
        downloadId: match.id,
        url: job.url,
        pageUrl: job.url,
        title: job.title,
        formatId: job.formatId,
        qualityLabel: job.qualityLabel || "Best",
        startedAt: startedMs,
        samples: [{ t: now, bytes: match.bytesReceived || 0 }],
        lastSpeed: job.speed || "",
        lastEta: job.eta || "",
        fallbackTried: true,
      };
      browserDownloadsByJob.set(job.id, entry);
      browserDownloadsByDlId.set(match.id, entry);
      pollSingleBrowserDownload(entry, now);
    }

    if (browserDownloadsByDlId.size > 0) {
      ensureBrowserDownloadPoller();
    }
  } catch {
    // Ignore transient wakeup errors
  }
}

async function startBrowserDownload(opts: {
  jobId: string;
  url: string;
  pageUrl: string;
  title: string;
  formatId: string;
  qualityLabel: string;
  mimeType?: string;
}): Promise<number> {
  const ext = inferVideoExt(opts.url, opts.mimeType);
  const filename = sanitizeFilename(opts.title, ext);
  const downloadId = await chrome.downloads.download({
    url: opts.url,
    filename,
    conflictAction: "uniquify",
    saveAs: false,
  });
  const now = Date.now();
  const entry: NativeBrowserDownload = {
    jobId: opts.jobId,
    downloadId,
    url: opts.url,
    pageUrl: opts.pageUrl,
    title: opts.title,
    formatId: opts.formatId,
    qualityLabel: opts.qualityLabel,
    startedAt: now,
    samples: [{ t: now, bytes: 0 }],
    lastSpeed: "",
    lastEta: "",
    fallbackTried: false,
  };
  browserDownloadsByJob.set(opts.jobId, entry);
  browserDownloadsByDlId.set(downloadId, entry);
  ensureBrowserDownloadPoller();
  return downloadId;
}

chrome.downloads.onChanged.addListener((delta) => {
  const entry = browserDownloadsByDlId.get(delta.id);
  if (!entry) {
    if (delta.state?.current) {
      void rehydrateBrowserDownloads();
    }
    return;
  }

  if (delta.state?.current === "complete") {
    browserDownloadsByDlId.delete(delta.id);
    browserDownloadsByJob.delete(entry.jobId);
    chrome.downloads.search({ id: delta.id }, (items) => {
      const item = items?.[0];
      const outPath = item?.filename || undefined;
      if (outPath) {
        completedBrowserDlIdByPath.set(outPath, delta.id);
      }
      queueJobPatch(
        {
          id: entry.jobId,
          title: entry.title,
          status: "done",
          progress: 100,
          outputPath: outPath,
          filesize: item?.fileSize && item.fileSize > 0 ? item.fileSize : undefined,
        },
        true
      );
    });
    return;
  }

  if (delta.state?.current === "interrupted") {
    browserDownloadsByDlId.delete(delta.id);
    browserDownloadsByJob.delete(entry.jobId);
    const errCode = delta.error?.current ?? "";
    if (errCode === "USER_CANCELED") {
      queueJobPatch(
        { id: entry.jobId, status: "cancelled", error: "Cancelled" },
        true
      );
      return;
    }

    // If Chrome native download was blocked (e.g. strict Referer check), fall back to yt-dlp
    if (!entry.fallbackTried) {
      entry.fallbackTried = true;
      void (async () => {
        try {
          const cookies = await getCookiesForUrls([entry.url, entry.pageUrl]);
          const res = await sendNative({
            action: "download",
            url: entry.url,
            formatId: entry.formatId,
            referer: entry.pageUrl || entry.url,
            userAgent: navigator.userAgent,
            cookies,
          });
          if (res.jobId && res.jobId !== entry.jobId) {
            nativeJobAlias.set(res.jobId, entry.jobId);
          }
        } catch (err) {
          queueJobPatch(
            {
              id: entry.jobId,
              status: "error",
              error: friendlyErrorMessage(
                err instanceof Error ? err.message : errCode || "Download failed"
              ),
            },
            true
          );
        }
      })();
      return;
    }

    queueJobPatch(
      {
        id: entry.jobId,
        status: "error",
        error: friendlyErrorMessage(errCode || "Download interrupted"),
      },
      true
    );
  }
});

function sniffKey(tabId: number): string {
  return `${SNIFF_KEY_PREFIX}${tabId}`;
}

async function getSniffedForTab(tabId: number | undefined): Promise<SniffedEntry[]> {
  if (tabId === undefined || tabId < 0) return [];
  try {
    const key = sniffKey(tabId);
    const data = await chrome.storage.session.get(key);
    return (data[key] as SniffedEntry[] | undefined) ?? [];
  } catch {
    return [];
  }
}

async function recordSniffedForTab(tabId: number, entry: SniffedEntry): Promise<void> {
  if (tabId < 0) return;
  try {
    const key = sniffKey(tabId);
    const list = await getSniffedForTab(tabId);
    const existingIdx = list.findIndex((i) => i.url === entry.url);
    if (existingIdx >= 0) {
      list[existingIdx] = { ...list[existingIdx], ...entry };
    } else {
      list.unshift(entry);
    }
    // Sort by priority desc, then larger file size / newer timestamp
    list.sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority;
      if (b.contentLength !== a.contentLength) return b.contentLength - a.contentLength;
      return b.detectedAt - a.detectedAt;
    });
    await chrome.storage.session.set({ [key]: list.slice(0, 15) });
  } catch {
    // Ignore transient session storage errors
  }
}

async function clearSniffedForTab(tabId: number): Promise<void> {
  if (tabId < 0) return;
  try {
    await chrome.storage.session.remove(sniffKey(tabId));
  } catch {
    // Ignore
  }
}

async function getJobs(): Promise<DownloadJob[]> {
  const data = await chrome.storage.local.get(STORAGE_JOBS_KEY);
  return (data[STORAGE_JOBS_KEY] as DownloadJob[] | undefined) ?? [];
}

async function saveJobs(jobs: DownloadJob[]): Promise<void> {
  const trimmed = jobs.slice(0, 50);
  await chrome.storage.local.set({ [STORAGE_JOBS_KEY]: trimmed });
  syncToolbarIcon(trimmed);
}

async function getSettings(): Promise<UserSettings> {
  const data = await chrome.storage.local.get(STORAGE_SETTINGS_KEY);
  return {
    ...DEFAULT_SETTINGS,
    ...(data[STORAGE_SETTINGS_KEY] as Partial<UserSettings> | undefined),
  };
}

async function flushJobPatches(): Promise<void> {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (pendingJobPatches.size === 0) return;

  const patches = Array.from(pendingJobPatches.values());
  pendingJobPatches.clear();

  const jobs = await getJobs();
  for (const patch of patches) {
    const idx = jobs.findIndex((j) => j.id === patch.id);
    if (idx >= 0) {
      const prev = jobs[idx];
      const nextStatus = patch.status ?? prev.status;
      const keepTelemetry = nextStatus === "downloading";
      jobs[idx] = {
        ...prev,
        ...patch,
        title: patch.title ? patch.title : prev.title,
        speed: keepTelemetry
          ? patch.speed || prev.speed
          : patch.speed || undefined,
        eta: keepTelemetry ? patch.eta || prev.eta : patch.eta || undefined,
        downloadedBytes:
          patch.downloadedBytes !== undefined
            ? patch.downloadedBytes
            : prev.downloadedBytes,
        filesize: patch.filesize ?? prev.filesize,
        browserDownloadId: patch.browserDownloadId ?? prev.browserDownloadId,
      };
    } else {
      jobs.unshift({
        url: "",
        title: "Video",
        formatId: "best",
        status: "queued",
        progress: 0,
        createdAt: Date.now(),
        ...patch,
      });
    }
  }
  await saveJobs(jobs);
}

function queueJobPatch(
  patch: Partial<DownloadJob> & { id: string },
  immediate = false
): void {
  const existing = pendingJobPatches.get(patch.id);
  const nextStatus = patch.status ?? existing?.status;
  const keepTelemetry = nextStatus === "downloading";
  pendingJobPatches.set(patch.id, {
    ...(existing ?? {}),
    ...patch,
    title: patch.title || existing?.title,
    speed: keepTelemetry ? patch.speed || existing?.speed : patch.speed || undefined,
    eta: keepTelemetry ? patch.eta || existing?.eta : patch.eta || undefined,
  });

  if (immediate) {
    void flushJobPatches();
    return;
  }
  if (!flushTimer) {
    flushTimer = setTimeout(() => void flushJobPatches(), PROGRESS_FLUSH_MS);
  }
}

function ensureNativePort(): chrome.runtime.Port {
  if (nativePort) return nativePort;

  const port = chrome.runtime.connectNative(NATIVE_HOST_NAME);
  nativePort = port;

  port.onMessage.addListener((msg: NativeResponse) => {
    if (msg.event === "progress" && msg.jobId) {
      const uiJobId = nativeJobAlias.get(msg.jobId) ?? msg.jobId;
      const status = msg.status ?? "downloading";
      const isTerminal =
        status === "done" ||
        status === "error" ||
        status === "cancelled" ||
        status === "merging";
      if (status === "done" || status === "error" || status === "cancelled") {
        nativeJobAlias.delete(msg.jobId);
      }
      queueJobPatch(
        {
          id: uiJobId,
          title: msg.title,
          status,
          progress: msg.progress ?? 0,
          speed: normalizeHelperSpeed(msg.speed),
          eta: normalizeHelperEta(msg.eta),
          downloadedBytes: msg.downloadedBytes,
          outputPath: msg.outputPath,
          filesize: msg.filesize,
          error: msg.error ? friendlyErrorMessage(msg.error) : undefined,
        },
        isTerminal || Boolean(msg.title)
      );
      return;
    }

    const pending = pendingRequests.get(msg.id);
    if (!pending) return;
    pendingRequests.delete(msg.id);

    if (msg.event === "error" || msg.ok === false) {
      pending.reject(new Error(msg.error ?? "Helper returned an error"));
    } else {
      pending.resolve(msg);
    }
  });

  port.onDisconnect.addListener(() => {
    const errMsg =
      chrome.runtime.lastError?.message ?? "Disconnected from Snatch helper";
    nativePort = null;
    for (const [, p] of pendingRequests) {
      p.reject(new Error(errMsg));
    }
    pendingRequests.clear();
  });

  return port;
}

function sendNative(req: Omit<NativeRequest, "id">): Promise<NativeResponse> {
  return new Promise((resolve, reject) => {
    try {
      const port = ensureNativePort();
      const id = makeId();
      pendingRequests.set(id, { resolve, reject });
      port.postMessage({ ...req, id } satisfies NativeRequest);
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

async function getCookiesForUrls(urls: Array<string | undefined>): Promise<CookieEntry[]> {
  try {
    const urlsToQuery: string[] = [];
    for (const raw of urls) {
      if (!raw || !/^https?:\/\//i.test(raw)) continue;
      urlsToQuery.push(raw);
      try {
        const u = new URL(raw);
        if (/(^|\.)(x|twitter)\.com$/i.test(u.hostname)) {
          urlsToQuery.push("https://x.com/", "https://twitter.com/");
        } else if (/(^|\.)youtube\.com$|(^|\.)youtu\.be$/i.test(u.hostname)) {
          urlsToQuery.push("https://www.youtube.com/");
        }
      } catch {
        // Ignore malformed URL
      }
    }

    const seen = new Set<string>();
    const out: CookieEntry[] = [];
    for (const target of urlsToQuery) {
      const list = await chrome.cookies.getAll({ url: target });
      for (const c of list) {
        const key = `${c.domain}|${c.path}|${c.name}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
          domain: c.domain,
          path: c.path,
          secure: c.secure,
          expirationDate: c.expirationDate,
          name: c.name,
          value: c.value,
        });
      }
    }
    return out;
  } catch {
    return [];
  }
}

async function pingHelper(): Promise<HelperStatus> {
  try {
    const res = await sendNative({ action: "ping" });
    return {
      connected: true,
      helperVersion: res.helperVersion,
      ytdlpVersion: res.ytdlpVersion,
      ffmpegFound: res.ffmpegFound,
      extensionDir: res.extensionDir,
      downloadDir: res.downloadDir,
    };
  } catch (err) {
    return {
      connected: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function checkForUpdate(): Promise<UpdateInfo> {
  const currentVersion = chrome.runtime.getManifest().version;
  const fallback: UpdateInfo = {
    currentVersion,
    latestVersion: currentVersion,
    hasUpdate: false,
  };

  if (UPDATE_MANIFEST_URL.includes("example.com")) {
    await chrome.storage.local.set({ [STORAGE_UPDATE_KEY]: fallback });
    return fallback;
  }

  try {
    const res = await fetch(UPDATE_MANIFEST_URL, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as {
      version: string;
      downloadUrl: string;
      sha256: string;
      notes?: string;
    };
    const hasUpdate = compareSemver(data.version, currentVersion) > 0;
    const info: UpdateInfo = {
      currentVersion,
      latestVersion: data.version,
      hasUpdate,
      downloadUrl: data.downloadUrl,
      sha256: data.sha256,
      notes: data.notes,
    };
    await chrome.storage.local.set({ [STORAGE_UPDATE_KEY]: info });
    await chrome.action.setBadgeText({ text: hasUpdate ? "NEW" : "" });
    if (hasUpdate) {
      await chrome.action.setBadgeBackgroundColor({ color: "#E59A54" });
    }
    return info;
  } catch {
    return fallback;
  }
}

// Session-persisted passive sniffer for HLS/DASH manifests & direct video streams
chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    if (details.tabId < 0) return;
    if (details.statusCode < 200 || details.statusCode >= 300) return;

    const url = details.url;
    // Skip HLS/DASH media segments & non-video assets so master manifests stay on top
    if (/\.(ts|m4s|m4a|vtt|srt|key|png|jpg|jpeg|webp|gif|css|js)(?:\/|\?|$)/i.test(url)) {
      return;
    }
    if (/[/_-](seg|chunk|frag)[_-]?\d+/i.test(url)) return;

    const headers = details.responseHeaders ?? [];
    const ct =
      headers
        .find((h) => h.name.toLowerCase() === "content-type")
        ?.value?.toLowerCase() ?? "";

    // On 206 Partial Content probes, Content-Length is only the tiny byte slice;
    // read the true total file size from Content-Range ("bytes 0-16383/148293012") first!
    const crRaw = headers.find((h) => h.name.toLowerCase() === "content-range")?.value;
    const crMatch = crRaw?.match(/\/(\d+)\s*$/);
    const clRaw = headers.find((h) => h.name.toLowerCase() === "content-length")?.value;
    const contentLength = crMatch
      ? parseInt(crMatch[1], 10) || 0
      : clRaw
        ? parseInt(clRaw, 10) || 0
        : 0;

    const isManifest =
      ct.includes("mpegurl") ||
      ct.includes("dash+xml") ||
      /\.(m3u8|mpd)(?:\/|\?|$)/i.test(url);

    const isDirectVideo =
      ct.startsWith("video/") || /\.(mp4|webm|mov|mkv)(?:\/|\?|$)/i.test(url);

    if (!isManifest && !isDirectVideo) return;
    if (!isManifest && contentLength > 0 && contentLength < MIN_DIRECT_VIDEO_BYTES) {
      return;
    }

    let priority = 1;
    if (isManifest) {
      priority = /master|index|playlist/i.test(url) ? 4 : 3;
    } else if (/\.mp4(?:\/|\?|$)/i.test(url) || ct.includes("video/mp4")) {
      priority = 2;
    }

    void recordSniffedForTab(details.tabId, {
      url,
      mimeType: ct,
      priority,
      contentLength,
      detectedAt: Date.now(),
    });
  },
  { urls: ["http://*/*", "https://*/*"] },
  ["responseHeaders"]
);

chrome.tabs.onRemoved.addListener((tabId) => {
  tabPathMap.delete(tabId);
  void clearSniffedForTab(tabId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url) {
    try {
      const u = new URL(changeInfo.url);
      const nextKey = `${u.origin}${u.pathname}`;
      if (tabPathMap.get(tabId) !== nextKey) {
        tabPathMap.set(tabId, nextKey);
        void clearSniffedForTab(tabId);
      }
    } catch {
      void clearSniffedForTab(tabId);
    }
  }
});

chrome.runtime.onInstalled.addListener((details) => {
  chrome.alarms.create(UPDATE_ALARM_NAME, { periodInMinutes: 360 });
  if (details.reason === "install") {
    void chrome.tabs.create({ url: chrome.runtime.getURL("src/welcome/index.html") });
  }
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === UPDATE_ALARM_NAME) {
    void checkForUpdate();
  }
});

interface GenericCandidate {
  url: string;
  sniffed?: SniffedEntry;
}

async function buildGenericCandidates(
  targetUrl: string,
  mediaUrl: string | undefined,
  tabId: number | undefined
): Promise<GenericCandidate[]> {
  const sniffed = await getSniffedForTab(tabId);
  const byUrl = new Map<string, SniffedEntry>();
  for (const s of sniffed) {
    byUrl.set(s.url, s);
  }

  // Prefer final resolved 200/206 sniffed CDN/manifest streams BEFORE pre-redirect video.currentSrc
  const rawUrls = [...sniffed.slice(0, 4).map((s) => s.url), mediaUrl, targetUrl];
  const seen = new Set<string>();
  const out: GenericCandidate[] = [];
  for (const u of rawUrls) {
    if (u && /^https?:\/\//i.test(u) && !seen.has(u)) {
      seen.add(u);
      out.push({ url: u, sniffed: byUrl.get(u) });
    }
  }
  return out;
}

function buildFallbackDirectProbe(
  candidates: GenericCandidate[],
  fallbackTitle: string
): ProbeResult | null {
  const direct = candidates.filter((c) => isDirectSingleFileMedia(c.url, c.sniffed));
  if (direct.length === 0) return null;

  const primary = direct[0];
  const formats = direct.slice(0, 5).map((c, i) => {
    const ext = inferVideoExt(c.url, c.sniffed?.mimeType);
    const resMatch = c.url.match(/(?:^|[_/.-])(2160|1440|1080|720|480|360)p?(?:[_/.-]|$)/i);
    const label = resMatch
      ? `${resMatch[1]}p ${ext.toUpperCase()}`
      : i === 0
        ? `Direct ${ext.toUpperCase()}`
        : `Stream ${i + 1} (${ext.toUpperCase()})`;
    return {
      id: `direct:${c.url}`,
      label,
      ext,
      filesize: c.sniffed?.contentLength || undefined,
      hasVideo: true,
      hasAudio: true,
    };
  });

  return {
    title: fallbackTitle || "Video",
    webpageUrl: primary.url,
    formats,
  };
}

async function probeWithFallback(
  site: "youtube" | "x" | "known" | "generic" | undefined,
  targetUrl: string,
  mediaUrl: string | undefined,
  mediaId: string | undefined,
  playlistIndex: number | undefined,
  referer: string,
  tabId: number | undefined,
  tabTitle?: string,
  isPrefetch = false
): Promise<ProbeResult> {
  const genericCandidates =
    site === "generic"
      ? await buildGenericCandidates(targetUrl, mediaUrl, tabId)
      : [];

  // Fast path (0ms): on generic sites with a direct single-file MP4/WebM stream (not HLS/DASH),
  // expose the browser's detected stream(s) immediately without waiting for yt-dlp.
  if (
    site === "generic" &&
    genericCandidates.length > 0 &&
    isDirectSingleFileMedia(genericCandidates[0].url, genericCandidates[0].sniffed)
  ) {
    const instant = buildFallbackDirectProbe(
      genericCandidates,
      tabTitle || "Video"
    );
    if (instant) {
      return instant;
    }
  }

  const candidates =
    site === "generic"
      ? genericCandidates.map((c) => c.url)
      : [
          targetUrl,
          ...(mediaUrl && mediaUrl !== targetUrl ? [mediaUrl] : []),
          ...(await getSniffedForTab(tabId)).slice(0, 2).map((s) => s.url),
        ].filter((u, idx, arr) => Boolean(u) && arr.indexOf(u) === idx);

  const cacheKey = `${candidates[0] ?? targetUrl}#${mediaId ?? ""}:${playlistIndex ?? ""}`;
  const cached = probeCache.get(cacheKey);
  if (cached && Date.now() - cached.at < PROBE_CACHE_TTL_MS) {
    return cached.probe;
  }

  // Dedupe: if this exact video is already being probed (e.g. from hover prefetch), reuse it!
  const existing = probeInFlight.get(cacheKey);
  if (existing) {
    return existing;
  }

  if (isPrefetch && activePrefetchCount >= MAX_CONCURRENT_PREFETCHES) {
    throw new Error("Prefetch throttled");
  }

  const runProbe = (async (): Promise<ProbeResult> => {
    if (isPrefetch) activePrefetchCount++;
    try {
      let lastErr: Error = new Error("Unable to detect video formats");
      for (const candidateUrl of candidates) {
        const cookies = await getCookiesForUrls([candidateUrl, referer, targetUrl]);
        try {
          const res = await sendNative({
            action: "probe",
            url: candidateUrl,
            mediaId: candidateUrl === targetUrl ? mediaId : undefined,
            playlistIndex: candidateUrl === targetUrl ? playlistIndex : undefined,
            referer,
            userAgent: navigator.userAgent,
            cookies,
          });
          const probe: ProbeResult = res.probe ?? {
            title: tabTitle || "Video",
            webpageUrl: candidateUrl,
            mediaId,
            playlistIndex,
            formats: [],
          };
          if (!probe.webpageUrl) {
            probe.webpageUrl = candidateUrl;
          }
          probeCache.set(cacheKey, { at: Date.now(), probe });
          return probe;
        } catch (err) {
          lastErr = err instanceof Error ? err : new Error(String(err));
        }
      }

      // If yt-dlp couldn't probe (e.g. Cloudflare TLS check on same-domain media URL),
      // expose the browser's detected direct MP4/WebM stream(s) cleanly in the quality menu.
      if (site === "generic") {
        const synthetic = buildFallbackDirectProbe(
          genericCandidates,
          tabTitle || "Video"
        );
        if (synthetic) {
          probeCache.set(cacheKey, { at: Date.now(), probe: synthetic });
          return synthetic;
        }
      }

      throw lastErr;
    } finally {
      probeInFlight.delete(cacheKey);
      if (isPrefetch) activePrefetchCount = Math.max(0, activePrefetchCount - 1);
    }
  })();

  probeInFlight.set(cacheKey, runProbe);
  return runProbe;
}

chrome.runtime.onMessage.addListener(
  (request: ExtensionRequest, sender, sendResponse) => {
    void (async () => {
      try {
        switch (request.type) {
          case "PING_HELPER": {
            sendResponse(await pingHelper());
            return;
          }

          case "GET_STATE": {
            await rehydrateBrowserDownloads();
            await flushJobPatches();
            const [helper, jobs, settings, stored] = await Promise.all([
              pingHelper(),
              getJobs(),
              getSettings(),
              chrome.storage.local.get(STORAGE_UPDATE_KEY),
            ]);
            const currentVersion = chrome.runtime.getManifest().version;
            const update = (stored[STORAGE_UPDATE_KEY] as UpdateInfo | undefined) ?? {
              currentVersion,
              latestVersion: currentVersion,
              hasUpdate: false,
            };
            sendResponse({ helper, jobs, settings, update });
            return;
          }

          case "SET_SETTINGS": {
            const current = await getSettings();
            const next: UserSettings = { ...current, ...request.settings };
            await chrome.storage.local.set({ [STORAGE_SETTINGS_KEY]: next });
            sendResponse({ ok: true, settings: next });
            return;
          }

          case "PROBE_VIDEO": {
            const targetUrl = request.url || request.pageUrl || "";
            const referer = sender.tab?.url || request.pageUrl || targetUrl;
            const probe = await probeWithFallback(
              request.site,
              targetUrl,
              request.mediaUrl,
              request.mediaId,
              request.playlistIndex,
              referer,
              sender.tab?.id,
              sender.tab?.title,
              Boolean(request.prefetch)
            );
            sendResponse({ ok: true, probe });
            return;
          }

          case "START_DOWNLOAD": {
            let tabId = sender.tab?.id;
            let tabUrl = sender.tab?.url;
            let tabTitle = sender.tab?.title;
            if (tabId === undefined) {
              const [activeTab] = await chrome.tabs.query({
                active: true,
                currentWindow: true,
              });
              if (activeTab && (!request.url || activeTab.url === request.url)) {
                tabId = activeTab.id;
                tabUrl = activeTab.url;
                tabTitle = activeTab.title;
              }
            }

            const pageUrl = request.pageUrl || tabUrl || request.url || "";
            let targetUrl = request.url || pageUrl;
            let selectedSniffed: SniffedEntry | undefined;

            const settings = await getSettings();
            let formatId =
              request.formatId || qualityToFormatId(settings.defaultQuality);
            const qualityLabel =
              request.qualityLabel || qualityToLabel(settings.defaultQuality);

            // Handle synthetic direct-stream quality picker selections ("direct:https://...")
            let forcedDirect = false;
            if (formatId.startsWith("direct:")) {
              targetUrl = formatId.slice("direct:".length);
              formatId = "best";
              forcedDirect = true;
            }

            const isGenericSite =
              request.site === "generic" ||
              (request.site === undefined &&
                !/(^|\.)(youtube\.com|youtu\.be|x\.com|twitter\.com|tiktok\.com|instagram\.com|reddit\.com|redd\.it|vimeo\.com|twitch\.tv|facebook\.com|fb\.watch|bilibili\.com|dailymotion\.com|soundcloud\.com|loom\.com|streamable\.com)$/i.test(
                  (() => {
                    try {
                      return new URL(targetUrl).hostname;
                    } catch {
                      return "";
                    }
                  })()
                ));

            // On generic sites, prefer the resolved sniffed/direct media stream already playing in Chrome
            if (isGenericSite && !forcedDirect) {
              const candidates = await buildGenericCandidates(
                targetUrl,
                request.mediaUrl,
                tabId
              );
              if (candidates.length > 0) {
                targetUrl = candidates[0].url;
                selectedSniffed = candidates[0].sniffed;
              }
            }

            const title = request.title || tabTitle || "Video";

            // For direct single-file videos on generic sites (e.g. MP4/WebM behind Cloudflare),
            // download via Chrome's own browser stack (same session/TLS as playback) into Downloads/Snatch/.
            const wantsAudioOnly = formatId === "bestaudio/best";
            if (
              isGenericSite &&
              !wantsAudioOnly &&
              (forcedDirect || isDirectSingleFileMedia(targetUrl, selectedSniffed))
            ) {
              const jobId = makeId();
              const downloadId = await startBrowserDownload({
                jobId,
                url: targetUrl,
                pageUrl: tabUrl || pageUrl,
                title,
                formatId,
                qualityLabel,
                mimeType: selectedSniffed?.mimeType,
              });
              queueJobPatch(
                {
                  id: jobId,
                  browserDownloadId: downloadId,
                  url: targetUrl,
                  title,
                  formatId: "direct",
                  qualityLabel,
                  status: "downloading",
                  progress: 1,
                },
                true
              );
              sendResponse({ ok: true, jobId });
              return;
            }

            const cookies = await getCookiesForUrls([targetUrl, pageUrl, tabUrl]);

            const res = await sendNative({
              action: "download",
              url: targetUrl,
              formatId,
              mediaId: request.mediaId,
              playlistIndex: request.playlistIndex,
              referer: tabUrl || pageUrl || targetUrl,
              userAgent: navigator.userAgent,
              cookies,
            });
            const jobId = res.jobId ?? makeId();
            queueJobPatch(
              {
                id: jobId,
                url: targetUrl,
                title: request.title || "Preparing download...",
                formatId,
                qualityLabel,
                status: "downloading",
                progress: 0,
              },
              true
            );
            sendResponse({ ok: true, jobId });
            return;
          }

          case "CANCEL_DOWNLOAD": {
            const browserEntry = browserDownloadsByJob.get(request.jobId);
            if (browserEntry) {
              browserDownloadsByJob.delete(request.jobId);
              browserDownloadsByDlId.delete(browserEntry.downloadId);
              await chrome.downloads.cancel(browserEntry.downloadId).catch(() => {});
              queueJobPatch(
                { id: request.jobId, status: "cancelled", error: "Cancelled" },
                true
              );
              sendResponse({ ok: true });
              return;
            }
            const storedJobs = await getJobs();
            const storedMatch = storedJobs.find((j) => j.id === request.jobId);
            if (storedMatch?.browserDownloadId !== undefined) {
              await chrome.downloads.cancel(storedMatch.browserDownloadId).catch(() => {});
              queueJobPatch(
                { id: request.jobId, status: "cancelled", error: "Cancelled" },
                true
              );
              sendResponse({ ok: true });
              return;
            }
            let helperJobId = request.jobId;
            for (const [hId, uId] of nativeJobAlias.entries()) {
              if (uId === request.jobId) {
                helperJobId = hId;
                nativeJobAlias.delete(hId);
                break;
              }
            }
            await sendNative({ action: "cancel", jobId: helperJobId });
            queueJobPatch(
              { id: request.jobId, status: "cancelled", error: "Cancelled" },
              true
            );
            sendResponse({ ok: true });
            return;
          }

          case "REMOVE_JOB": {
            await flushJobPatches();
            const jobs = await getJobs();
            await saveJobs(jobs.filter((j) => j.id !== request.jobId));
            sendResponse({ ok: true });
            return;
          }

          case "REVEAL_FILE": {
            const path = request.path ?? "";
            const dlId = path ? completedBrowserDlIdByPath.get(path) : undefined;
            try {
              await sendNative({ action: "reveal", path });
            } catch {
              if (dlId !== undefined) {
                chrome.downloads.show(dlId);
              } else {
                throw new Error("Unable to reveal file");
              }
            }
            sendResponse({ ok: true });
            return;
          }

          case "CLEAR_COMPLETED": {
            await flushJobPatches();
            const jobs = await getJobs();
            await saveJobs(
              jobs.filter(
                (j) =>
                  j.status === "queued" ||
                  j.status === "downloading" ||
                  j.status === "merging"
              )
            );
            sendResponse({ ok: true });
            return;
          }

          case "CHECK_UPDATE": {
            sendResponse(await checkForUpdate());
            return;
          }

          case "APPLY_UPDATE": {
            const stored = await chrome.storage.local.get(STORAGE_UPDATE_KEY);
            const info = stored[STORAGE_UPDATE_KEY] as UpdateInfo | undefined;
            if (!info?.downloadUrl) {
              throw new Error("No update package available");
            }
            await sendNative({
              action: "update_extension",
              downloadUrl: info.downloadUrl,
              sha256: info.sha256,
            });
            sendResponse({ ok: true, reloading: true });
            setTimeout(() => chrome.runtime.reload(), 250);
            return;
          }

          case "UPDATE_YTDLP": {
            const res = await sendNative({ action: "update_ytdlp" });
            sendResponse({ ok: true, ytdlpVersion: res.ytdlpVersion });
            return;
          }
        }
      } catch (err) {
        const raw = err instanceof Error ? err.message : String(err);
        sendResponse({
          ok: false,
          error: friendlyErrorMessage(raw),
        });
      }
    })();

    return true;
  }
);

void rehydrateBrowserDownloads();
