import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  DEFAULT_SETTINGS,
  STORAGE_JOBS_KEY,
  STORAGE_SETTINGS_KEY,
  STORAGE_UPDATE_KEY,
  type DefaultQuality,
  type DownloadJob,
  type ExtensionState,
  type UpdateInfo,
  type UserSettings,
} from "../shared/protocol";

const QUALITY_OPTIONS: { value: DefaultQuality; label: string }[] = [
  { value: "best", label: "Best" },
  { value: "1080p", label: "1080p" },
  { value: "720p", label: "720p" },
  { value: "audio", label: "Audio" },
];

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)} GB`;
  if (mb >= 10) return `${Math.round(mb)} MB`;
  return `${mb.toFixed(1)} MB`;
}

function cleanTabTitle(title?: string): string {
  if (!title) return "Video";
  return title
    .replace(/\s*[-–—]\s*YouTube$/i, "")
    .replace(/^\(\d+\)\s*/, "")
    .replace(/\s*\/\s*X$/i, "")
    .trim();
}

function cleanDirectUrl(raw: string): string {
  try {
    const u = new URL(raw);
    if (/(^|\.)youtube\.com$/i.test(u.hostname) && u.pathname === "/watch") {
      const v = u.searchParams.get("v");
      if (v) return `https://www.youtube.com/watch?v=${v}`;
    }
    return raw;
  } catch {
    return raw;
  }
}

export function App() {
  const [state, setState] = useState<ExtensionState | null>(null);
  const [view, setView] = useState<"main" | "settings">("main");
  const [inputUrl, setInputUrl] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  async function loadInitialState() {
    const res = (await chrome.runtime.sendMessage({
      type: "GET_STATE",
    })) as ExtensionState;
    setState(res);
  }

  useEffect(() => {
    void loadInitialState();
    inputRef.current?.focus();

    // Event-driven updates — zero polling!
    const onStorageChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string
    ) => {
      if (area !== "local") return;
      setState((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          jobs: changes[STORAGE_JOBS_KEY]
            ? ((changes[STORAGE_JOBS_KEY].newValue as DownloadJob[]) ?? [])
            : prev.jobs,
          settings: changes[STORAGE_SETTINGS_KEY]
            ? ({
                ...DEFAULT_SETTINGS,
                ...(changes[STORAGE_SETTINGS_KEY].newValue as Partial<UserSettings>),
              })
            : prev.settings,
          update: changes[STORAGE_UPDATE_KEY]
            ? (changes[STORAGE_UPDATE_KEY].newValue as UpdateInfo)
            : prev.update,
        };
      });
    };

    chrome.storage.onChanged.addListener(onStorageChange);
    return () => chrome.storage.onChanged.removeListener(onStorageChange);
  }, []);

  async function handleCommandSubmit(e?: FormEvent) {
    e?.preventDefault();
    if (!state?.helper.connected || busy) return;

    setBusy("grab");
    setNotice(null);
    try {
      const trimmed = inputUrl.trim();
      let targetUrl = "";
      let title = "";

      if (trimmed) {
        if (!/^https?:\/\//i.test(trimmed)) {
          throw new Error("Paste a valid https:// video URL");
        }
        targetUrl = cleanDirectUrl(trimmed);
        title = "Fetching video…";
      } else {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab?.url || !/^https?:\/\//i.test(tab.url)) {
          throw new Error("Open a video page or paste a URL above");
        }
        targetUrl = cleanDirectUrl(tab.url);
        title = cleanTabTitle(tab.title);
      }

      const res = (await chrome.runtime.sendMessage({
        type: "START_DOWNLOAD",
        url: targetUrl,
        pageUrl: targetUrl,
        title,
      })) as { ok?: boolean; error?: string };

      if (!res?.ok) throw new Error(res?.error ?? "Download failed");
      setInputUrl("");
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  async function handleQualityChange(defaultQuality: DefaultQuality) {
    await chrome.runtime.sendMessage({
      type: "SET_SETTINGS",
      settings: { defaultQuality },
    });
  }

  async function handleCancel(jobId: string) {
    await chrome.runtime.sendMessage({ type: "CANCEL_DOWNLOAD", jobId });
  }

  async function handleRemove(jobId: string) {
    await chrome.runtime.sendMessage({ type: "REMOVE_JOB", jobId });
  }

  async function handleRetry(job: DownloadJob) {
    await chrome.runtime.sendMessage({
      type: "START_DOWNLOAD",
      url: job.url,
      pageUrl: job.url,
      title: job.title,
      formatId: job.formatId,
      qualityLabel: job.qualityLabel,
    });
  }

  async function handleReveal(path?: string) {
    await chrome.runtime.sendMessage({ type: "REVEAL_FILE", path });
  }

  async function handleClear() {
    await chrome.runtime.sendMessage({ type: "CLEAR_COMPLETED" });
  }

  async function handleUpdateYtDlp() {
    setBusy("ytdlp");
    setNotice(null);
    try {
      const res = (await chrome.runtime.sendMessage({ type: "UPDATE_YTDLP" })) as {
        ok?: boolean;
        ytdlpVersion?: string;
        error?: string;
      };
      if (!res?.ok) throw new Error(res?.error ?? "yt-dlp update failed");
      setNotice(`yt-dlp up to date (${res.ytdlpVersion ?? "latest"})`);
      await loadInitialState();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  async function handleCheckOrApplyUpdate() {
    if (state?.update.hasUpdate) {
      setBusy("update");
      setNotice("Applying update…");
      try {
        const res = (await chrome.runtime.sendMessage({ type: "APPLY_UPDATE" })) as {
          ok?: boolean;
          error?: string;
        };
        if (!res?.ok) throw new Error(res?.error ?? "Update failed");
      } catch (err) {
        setNotice(err instanceof Error ? err.message : String(err));
        setBusy(null);
      }
      return;
    }

    setBusy("check");
    setNotice(null);
    try {
      const info = (await chrome.runtime.sendMessage({
        type: "CHECK_UPDATE",
      })) as UpdateInfo;
      setNotice(
        info.hasUpdate
          ? `v${info.latestVersion} is ready to install`
          : `You're on the latest version (v${info.currentVersion})`
      );
    } finally {
      setBusy(null);
    }
  }

  const version = chrome.runtime.getManifest().version;
  const helper = state?.helper;
  const jobs = state?.jobs ?? [];
  const settings = state?.settings ?? DEFAULT_SETTINGS;
  const update = state?.update;
  const hasFinished = jobs.some(
    (j) => j.status === "done" || j.status === "error" || j.status === "cancelled"
  );

  if (view === "settings") {
    return (
      <div className="shell">
        <header className="sub-header">
          <button
            className="icon-btn"
            onClick={() => {
              setNotice(null);
              setView("main");
            }}
            aria-label="Back to downloads"
          >
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
              <path
                d="M10 3.5L5.5 8l4.5 4.5"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
          <span className="sub-title">Settings</span>
          <span className="ver-tag">v{version}</span>
        </header>

        <div className="settings-body">
          <div className="setting-block">
            <div className="setting-label">Default 1-click quality</div>
            <div className="segmented" role="radiogroup" aria-label="Default quality">
              {QUALITY_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={settings.defaultQuality === opt.value}
                  className={
                    settings.defaultQuality === opt.value ? "seg-btn active" : "seg-btn"
                  }
                  onClick={() => void handleQualityChange(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="setting-block">
            <div className="setting-label">Save location</div>
            <div className="info-row">
              <span className="mono-path" title={helper?.downloadDir ?? "~/Downloads/Snatch"}>
                {helper?.downloadDir?.replace(/^\/Users\/[^/]+/, "~") ?? "~/Downloads/Snatch"}
              </span>
              <button
                type="button"
                className="subtle-btn"
                disabled={!helper?.connected}
                onClick={() => void handleReveal("")}
              >
                Open
              </button>
            </div>
          </div>

          <div className="setting-block">
            <div className="setting-label">Engine & updates</div>
            <div className="engine-card">
              <div className="engine-row">
                <span className="engine-key">Local helper</span>
                <span className={helper?.connected ? "engine-val ok" : "engine-val err"}>
                  {helper?.connected ? `v${helper.helperVersion}` : "Offline"}
                </span>
              </div>
              <div className="engine-row">
                <span className="engine-key">yt-dlp</span>
                <div className="engine-right">
                  <span className="engine-val">{helper?.ytdlpVersion ?? "missing"}</span>
                  <button
                    type="button"
                    className="subtle-btn"
                    disabled={!helper?.connected || busy !== null}
                    onClick={() => void handleUpdateYtDlp()}
                  >
                    {busy === "ytdlp" ? "Updating…" : "Update"}
                  </button>
                </div>
              </div>
              <div className="engine-row">
                <span className="engine-key">ffmpeg</span>
                <span className={helper?.ffmpegFound ? "engine-val ok" : "engine-val err"}>
                  {helper?.ffmpegFound ? "Ready" : "Missing"}
                </span>
              </div>
              <div className="engine-row">
                <span className="engine-key">Snatch extension</span>
                <div className="engine-right">
                  <span className="engine-val">v{version}</span>
                  <button
                    type="button"
                    className={update?.hasUpdate ? "accent-btn" : "subtle-btn"}
                    disabled={busy !== null}
                    onClick={() => void handleCheckOrApplyUpdate()}
                  >
                    {busy === "update"
                      ? "Updating…"
                      : busy === "check"
                        ? "Checking…"
                        : update?.hasUpdate
                          ? `Install v${update.latestVersion}`
                          : "Check"}
                  </button>
                </div>
              </div>
            </div>
          </div>

          {notice && <div className="toast-line">{notice}</div>}
        </div>
      </div>
    );
  }

  return (
    <div className="shell">
      <form className="cmd-bar" onSubmit={handleCommandSubmit}>
        <svg className="cmd-icon" width="15" height="15" viewBox="0 0 16 16" fill="none">
          <path
            d="M8 2.25v7.5m0 0L4.75 6.5M8 9.75l3.25-3.25M3 13h10"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        <input
          ref={inputRef}
          className="cmd-input"
          type="text"
          value={inputUrl}
          onChange={(e) => setInputUrl(e.target.value)}
          placeholder="Paste video URL or press ↵ for this tab"
          disabled={!helper?.connected}
          aria-label="Paste video URL or press Enter to download current tab"
        />
        <button
          type="submit"
          className="kbd-btn"
          disabled={!helper?.connected || busy !== null}
          title={inputUrl.trim() ? "Download URL" : "Download current tab"}
        >
          {busy === "grab" ? "…" : "↵"}
        </button>

        <div className="bar-sep" />

        <span
          className={`status-dot ${helper?.connected ? "ok" : "err"}`}
          title={
            helper?.connected
              ? `Helper v${helper.helperVersion} · yt-dlp ${helper.ytdlpVersion}`
              : helper?.error ?? "Helper offline"
          }
        />

        <button
          type="button"
          className="icon-btn"
          onClick={() => {
            setNotice(null);
            setView("settings");
          }}
          aria-label="Settings"
          title="Settings"
        >
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
            <path
              d="M6.8 2.1h2.4l.4 1.5c.35.12.68.3.98.52l1.48-.44 1.2 2.08-1.12 1.04c.04.23.06.46.06.7s-.02.47-.06.7l1.12 1.04-1.2 2.08-1.48-.44c-.3.22-.63.4-.98.52l-.4 1.5H6.8l-.4-1.5a4.6 4.6 0 0 1-.98-.52l-1.48.44-1.2-2.08 1.12-1.04A4.7 4.7 0 0 1 3.8 7.5c0-.24.02-.47.06-.7L2.74 5.76l1.2-2.08 1.48.44c.3-.22.63-.4.98-.52l.4-1.5Z"
              stroke="currentColor"
              strokeWidth="1.25"
              strokeLinejoin="round"
            />
            <circle cx="8" cy="7.5" r="1.75" stroke="currentColor" strokeWidth="1.25" />
          </svg>
        </button>
      </form>

      {helper && !helper.connected && (
        <div className="banner danger">
          <span>Local helper offline — run <code>make install-host</code></span>
        </div>
      )}

      {update?.hasUpdate && (
        <div className="banner accent">
          <span>Snatch v{update.latestVersion} available</span>
          <button
            type="button"
            className="accent-btn"
            disabled={busy !== null}
            onClick={() => void handleCheckOrApplyUpdate()}
          >
            {busy === "update" ? "Updating…" : "Update"}
          </button>
        </div>
      )}

      {notice && <div className="toast-line main-toast">{notice}</div>}

      <section className="queue-section">
        <div className="queue-head">
          <span>Downloads</span>
          {hasFinished && (
            <button type="button" className="text-btn" onClick={() => void handleClear()}>
              Clear
            </button>
          )}
        </div>

        {jobs.length === 0 ? (
          <div className="empty-state">
            <p className="empty-primary">No downloads yet</p>
            <p className="empty-sub">
              Hover any video on YouTube or X to Snatch, or press <kbd>↵</kbd> above.
            </p>
          </div>
        ) : (
          <ul className="job-list">
            {jobs.map((job) => {
              const active =
                job.status === "queued" ||
                job.status === "downloading" ||
                job.status === "merging";
              const metaParts =
                job.status === "error" || job.status === "cancelled"
                  ? [job.error ?? "Failed"]
                  : job.status === "done"
                    ? [job.qualityLabel, formatBytes(job.filesize), "Saved"].filter(Boolean)
                    : [
                        job.qualityLabel,
                        job.status === "merging"
                          ? "Merging…"
                          : `${Math.round(job.progress)}%`,
                        job.speed,
                        job.eta ? `${job.eta}` : "",
                      ].filter(Boolean);

              return (
                <li key={job.id} className="job-row">
                  <div className="job-icon">
                    {active ? (
                      <span className="mini-spinner" />
                    ) : job.status === "done" ? (
                      <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                        <path
                          d="M3.5 8.5l3 3 6-6.5"
                          stroke="#6EE7B7"
                          strokeWidth="1.75"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    ) : (
                      <span className="dot-err" />
                    )}
                  </div>

                  <div className="job-main">
                    <div className="job-title" title={job.title}>
                      {job.title}
                    </div>
                    <div className="job-meta">{metaParts.join(" · ")}</div>
                    {active && (
                      <div className="progress-track">
                        <div
                          className="progress-fill"
                          style={{ width: `${Math.max(3, Math.min(100, job.progress))}%` }}
                        />
                      </div>
                    )}
                  </div>

                  <div className="job-actions">
                    {active && (
                      <button
                        type="button"
                        className="row-btn"
                        onClick={() => void handleCancel(job.id)}
                        title="Cancel"
                      >
                        Cancel
                      </button>
                    )}
                    {job.status === "done" && job.outputPath && (
                      <button
                        type="button"
                        className="row-btn accent"
                        onClick={() => void handleReveal(job.outputPath)}
                      >
                        Show
                      </button>
                    )}
                    {(job.status === "error" || job.status === "cancelled") && (
                      <button
                        type="button"
                        className="row-btn accent"
                        onClick={() => void handleRetry(job)}
                      >
                        Retry
                      </button>
                    )}
                    {!active && (
                      <button
                        type="button"
                        className="row-x"
                        onClick={() => void handleRemove(job.id)}
                        aria-label="Remove"
                        title="Remove"
                      >
                        ×
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
