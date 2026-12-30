import { useEffect, useState } from "react";
import type { ExtensionState } from "../shared/protocol";

export function App() {
  const [state, setState] = useState<ExtensionState | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function refresh() {
    const res = (await chrome.runtime.sendMessage({
      type: "GET_STATE",
    })) as ExtensionState;
    setState(res);
  }

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 1000);
    return () => clearInterval(timer);
  }, []);

  async function handleGrabCurrentTab() {
    setBusy("grab");
    setNotice(null);
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.url) throw new Error("No active tab URL");
      const res = (await chrome.runtime.sendMessage({
        type: "START_DOWNLOAD",
        url: tab.url,
        pageUrl: tab.url,
        title: tab.title ?? "Video",
      })) as { ok?: boolean; error?: string };
      if (!res?.ok) throw new Error(res?.error ?? "Download failed");
      await refresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  async function handleUpdateExtension() {
    setBusy("update");
    setNotice("Downloading and applying update...");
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
  }

  async function handleUpdateYtDlp() {
    setBusy("ytdlp");
    setNotice("Updating yt-dlp...");
    try {
      const res = (await chrome.runtime.sendMessage({ type: "UPDATE_YTDLP" })) as {
        ok?: boolean;
        ytdlpVersion?: string;
        error?: string;
      };
      if (!res?.ok) throw new Error(res?.error ?? "yt-dlp update failed");
      setNotice(`yt-dlp updated (${res.ytdlpVersion ?? "latest"})`);
      await refresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  async function handleReveal(path: string) {
    await chrome.runtime.sendMessage({ type: "REVEAL_FILE", path });
  }

  async function handleClear() {
    await chrome.runtime.sendMessage({ type: "CLEAR_COMPLETED" });
    await refresh();
  }

  const version = chrome.runtime.getManifest().version;
  const helper = state?.helper;
  const jobs = state?.jobs ?? [];
  const update = state?.update;

  return (
    <div className="popup">
      <header className="header">
        <div className="brand">
          <span className="title">Snatch</span>
          <span className="ver">v{version}</span>
        </div>
        <span className={`pill ${helper?.connected ? "ok" : "err"}`}>
          {helper?.connected ? "Helper Connected" : "Helper Offline"}
        </span>
      </header>

      {!helper?.connected && (
        <div className="card warn">
          <strong>Local helper not detected.</strong>
          <p>{helper?.error ?? "Run make install-host to connect Snatch."}</p>
        </div>
      )}

      {update?.hasUpdate && (
        <div className="card update">
          <div>
            <strong>Update available: v{update.latestVersion}</strong>
            {update.notes && <p>{update.notes}</p>}
          </div>
          <button
            className="btn primary"
            disabled={busy !== null}
            onClick={handleUpdateExtension}
          >
            {busy === "update" ? "Updating..." : "1-Click Update"}
          </button>
        </div>
      )}

      <div className="actions">
        <button
          className="btn primary"
          disabled={!helper?.connected || busy !== null}
          onClick={handleGrabCurrentTab}
        >
          {busy === "grab" ? "Starting..." : "Download Current Page"}
        </button>
        <button
          className="btn ghost"
          disabled={!helper?.connected || busy !== null}
          onClick={handleUpdateYtDlp}
          title="Update yt-dlp binary"
        >
          {busy === "ytdlp" ? "..." : "Update yt-dlp"}
        </button>
      </div>

      {notice && <div className="notice">{notice}</div>}

      <section className="section">
        <div className="section-head">
          <span>Downloads ({jobs.length})</span>
          {jobs.length > 0 && (
            <button className="link" onClick={handleClear}>
              Clear finished
            </button>
          )}
        </div>

        {jobs.length === 0 ? (
          <div className="empty">
            Open YouTube, X, or any video page and click the floating <b>Snatch</b> icon on the top-right.
          </div>
        ) : (
          <ul className="jobs">
            {jobs.map((job) => (
              <li key={job.id} className="job">
                <div className="job-row">
                  <span className="job-title" title={job.title}>
                    {job.title}
                  </span>
                  <span className="job-pct">
                    {job.status === "done"
                      ? "Done"
                      : job.status === "error"
                        ? "Failed"
                        : `${Math.round(job.progress)}%`}
                  </span>
                </div>
                <div className="bar">
                  <div
                    className={`bar-fill ${job.status}`}
                    style={{ width: `${Math.min(100, Math.max(0, job.progress))}%` }}
                  />
                </div>
                <div className="job-row">
                  <span className="job-sub">
                    {job.error
                      ? job.error
                      : [job.status, job.speed, job.eta ? `ETA ${job.eta}` : ""]
                          .filter(Boolean)
                          .join(" · ")}
                  </span>
                  {job.status === "done" && job.outputPath && (
                    <button
                      className="link"
                      onClick={() => handleReveal(job.outputPath!)}
                    >
                      Show file
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {helper?.connected && (
        <footer className="footer">
          <span>helper {helper.helperVersion}</span>
          <span>yt-dlp {helper.ytdlpVersion ?? "missing"}</span>
          <span>ffmpeg {helper.ffmpegFound ? "ok" : "missing"}</span>
        </footer>
      )}
    </div>
  );
}
