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
  type SniffedMedia,
  type UpdateInfo,
  type UserSettings,
} from "../shared/protocol";
import { syncToolbarIcon } from "./toolbarIcon";

const UPDATE_ALARM_NAME = "snatch_check_update";
const PROBE_CACHE_TTL_MS = 2 * 60 * 1000;
const PROGRESS_FLUSH_MS = 120;

let nativePort: chrome.runtime.Port | null = null;
const pendingRequests = new Map<
  string,
  {
    resolve: (res: NativeResponse) => void;
    reject: (err: Error) => void;
  }
>();

const probeCache = new Map<string, { at: number; probe: ProbeResult }>();
const sniffedByTab = new Map<number, SniffedMedia[]>();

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
      jobs[idx] = {
        ...prev,
        ...patch,
        title: patch.title ? patch.title : prev.title,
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
  pendingJobPatches.set(patch.id, {
    ...(existing ?? {}),
    ...patch,
    title: patch.title || existing?.title,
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
      const status = msg.status ?? "downloading";
      const isTerminal =
        status === "done" ||
        status === "error" ||
        status === "cancelled" ||
        status === "merging";
      queueJobPatch(
        {
          id: msg.jobId,
          title: msg.title,
          status,
          progress: msg.progress ?? 0,
          speed: msg.speed,
          eta: msg.eta,
          outputPath: msg.outputPath,
          filesize: msg.filesize,
          error: msg.error,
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

async function getCookiesForUrl(url: string): Promise<CookieEntry[]> {
  try {
    const u = new URL(url);
    const urlsToQuery = [url];
    if (/(^|\.)(x|twitter)\.com$/i.test(u.hostname)) {
      urlsToQuery.push("https://x.com/", "https://twitter.com/");
    } else if (/(^|\.)youtube\.com$|(^|\.)youtu\.be$/i.test(u.hostname)) {
      urlsToQuery.push("https://www.youtube.com/");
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

chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    if (details.tabId < 0) return;
    const ct =
      details.responseHeaders
        ?.find((h) => h.name.toLowerCase() === "content-type")
        ?.value?.toLowerCase() ?? "";
    const url = details.url;
    const isMedia =
      ct.startsWith("video/") ||
      ct.includes("mpegurl") ||
      ct.includes("dash+xml") ||
      /\.(mp4|webm|m3u8|mpd)(\?|$)/i.test(url);

    if (!isMedia) return;
    const list = sniffedByTab.get(details.tabId) ?? [];
    if (!list.some((item) => item.url === url)) {
      list.unshift({ url, mimeType: ct, tabId: details.tabId, detectedAt: Date.now() });
      sniffedByTab.set(details.tabId, list.slice(0, 20));
    }
  },
  { urls: ["http://*/*", "https://*/*"] },
  ["responseHeaders"]
);

chrome.tabs.onRemoved.addListener((tabId) => {
  sniffedByTab.delete(tabId);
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

async function probeWithFallback(
  targetUrl: string,
  mediaUrl: string | undefined,
  mediaId: string | undefined,
  playlistIndex: number | undefined,
  pageUrl: string | undefined,
  tabId: number | undefined
): Promise<ProbeResult> {
  const cacheKey = `${targetUrl}#${mediaId ?? ""}:${playlistIndex ?? ""}`;
  const cached = probeCache.get(cacheKey);
  if (cached && Date.now() - cached.at < PROBE_CACHE_TTL_MS) {
    return cached.probe;
  }

  const cookies = await getCookiesForUrl(targetUrl);
  try {
    const res = await sendNative({
      action: "probe",
      url: targetUrl,
      mediaId,
      playlistIndex,
      referer: pageUrl ?? targetUrl,
      userAgent: navigator.userAgent,
      cookies,
    });
    const probe: ProbeResult = res.probe ?? {
      title: "Video",
      webpageUrl: targetUrl,
      mediaId,
      playlistIndex,
      formats: [],
    };
    probeCache.set(cacheKey, { at: Date.now(), probe });
    return probe;
  } catch (primaryErr) {
    const fallbackUrl =
      mediaUrl ?? (tabId !== undefined ? sniffedByTab.get(tabId)?.[0]?.url : undefined);
    if (!fallbackUrl || fallbackUrl === targetUrl) {
      throw primaryErr;
    }
    const res = await sendNative({
      action: "probe",
      url: fallbackUrl,
      referer: pageUrl ?? targetUrl,
      userAgent: navigator.userAgent,
      cookies,
    });
    const probe: ProbeResult = res.probe ?? {
      title: "Video",
      webpageUrl: fallbackUrl,
      formats: [],
    };
    probeCache.set(cacheKey, { at: Date.now(), probe });
    return probe;
  }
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
            const probe = await probeWithFallback(
              targetUrl,
              request.mediaUrl,
              request.mediaId,
              request.playlistIndex,
              request.pageUrl,
              sender.tab?.id
            );
            sendResponse({ ok: true, probe });
            return;
          }

          case "START_DOWNLOAD": {
            const targetUrl = request.url || request.pageUrl || "";
            const settings = await getSettings();
            const formatId =
              request.formatId || qualityToFormatId(settings.defaultQuality);
            const qualityLabel =
              request.qualityLabel || qualityToLabel(settings.defaultQuality);
            const cookies = await getCookiesForUrl(targetUrl);

            const res = await sendNative({
              action: "download",
              url: targetUrl,
              formatId,
              mediaId: request.mediaId,
              playlistIndex: request.playlistIndex,
              referer: request.pageUrl ?? targetUrl,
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
            await sendNative({ action: "cancel", jobId: request.jobId });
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
            await sendNative({ action: "reveal", path: request.path ?? "" });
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
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    })();

    return true;
  }
);
