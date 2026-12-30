import { useEffect, useState } from "react";
import {
  DEFAULT_SETTINGS,
  type DefaultQuality,
  type ExtensionState,
  type HelperStatus,
  type UserSettings,
} from "../shared/protocol";
import "./styles.css";

const QUALITY_OPTIONS: { value: DefaultQuality; label: string }[] = [
  { value: "best", label: "Best" },
  { value: "1080p", label: "1080p" },
  { value: "720p", label: "720p" },
  { value: "audio", label: "Audio" },
];

type DemoState = "idle" | "downloading" | "saved";

export function App() {
  const [status, setStatus] = useState<HelperStatus | null>(null);
  const [settings, setSettings] = useState<UserSettings>(DEFAULT_SETTINGS);
  const [videoHover, setVideoHover] = useState(false);
  const [pillHover, setPillHover] = useState(false);
  const [demoState, setDemoState] = useState<DemoState>("idle");
  const [demoPct, setDemoPct] = useState(0);

  async function refresh() {
    const res = (await chrome.runtime.sendMessage({
      type: "GET_STATE",
    })) as ExtensionState;
    setStatus(res.helper);
    if (res.settings) setSettings(res.settings);
  }

  useEffect(() => {
    void refresh();
  }, []);

  async function handleQuality(defaultQuality: DefaultQuality) {
    setSettings({ defaultQuality });
    await chrome.runtime.sendMessage({
      type: "SET_SETTINGS",
      settings: { defaultQuality },
    });
  }

  function runSampleSnatch() {
    if (demoState !== "idle") return;
    setDemoState("downloading");
    setDemoPct(0);

    // Trigger a real download of the bundled 5-second sample MP4 via browser download
    const sampleUrl = chrome.runtime.getURL("sample/demo.mp4");
    const a = document.createElement("a");
    a.href = sampleUrl;
    a.download = "snatch-sample.mp4";
    document.body.appendChild(a);
    a.click();
    a.remove();

    // Animate the morphing progress ring smoothly 0 -> 100 -> Saved
    const start = performance.now();
    const duration = 900;
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      setDemoPct(Math.round(eased * 100));
      if (t < 1) {
        requestAnimationFrame(step);
      } else {
        setDemoState("saved");
        setTimeout(() => {
          setDemoState("idle");
          setDemoPct(0);
        }, 3800);
      }
    };
    requestAnimationFrame(step);
  }

  const ringCirc = 2 * Math.PI * 6.5;
  const ringOffset = ringCirc * (1 - demoPct / 100);
  const pillVisible = videoHover || pillHover || demoState !== "idle";
  const pillExpanded = demoState === "idle" && pillHover;

  return (
    <main className="page">
      <div className="container">
        <header className="top">
          <div className="brand">
            <div className="logo">
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                <path
                  d="M8 2.25v7.5m0 0L4.75 6.5M8 9.75l3.25-3.25M3 13h10"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </div>
            <span className="brand-name">Snatch</span>
          </div>

          <div className={`status-chip ${status?.connected ? "ok" : "warn"}`}>
            <span className="dot" />
            <span>
              {status === null
                ? "Checking helper…"
                : status.connected
                  ? `Ready · yt-dlp ${status.ytdlpVersion ?? "ok"}`
                  : "Helper offline"}
            </span>
          </div>
        </header>

        <section className="hero">
          <h1>You're ready to grab any video.</h1>
          <p>
            Hover over the sample clip below to feel the Snatch pill — click{" "}
            <strong>↓</strong> for an instant 1-click save, or try it live on YouTube &amp; X.
          </p>
        </section>

        {/* Interactive 5-second Sample Video Card */}
        <section
          className="demo-card"
          onMouseEnter={() => setVideoHover(true)}
          onMouseLeave={() => setVideoHover(false)}
        >
          <video
            className="demo-video"
            src={chrome.runtime.getURL("sample/demo.mp4")}
            autoPlay
            loop
            muted
            playsInline
          />
          <div className="demo-caption">
            <span className="demo-badge">Try it now</span>
            <span>Hover top-right &amp; click ↓</span>
          </div>

          <div
            className={`demo-pill-wrap ${pillVisible ? "visible" : ""}`}
            onMouseEnter={() => setPillHover(true)}
            onMouseLeave={() => setPillHover(false)}
          >
            <div
              className={`demo-pill ${pillExpanded ? "expanded" : ""} mode-${demoState}`}
              style={{
                width:
                  demoState === "downloading"
                    ? 86
                    : demoState === "saved"
                      ? 96
                      : pillExpanded
                        ? 64
                        : 32,
              }}
            >
              <div className={`demo-layer ${demoState === "idle" ? "active" : ""}`}>
                <div className="demo-left">
                  <span className="demo-chev">▾</span>
                  <span className="demo-div" />
                </div>
                <button
                  type="button"
                  className="demo-btn"
                  onClick={runSampleSnatch}
                  title="Test 1-click download"
                >
                  <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
                    <path
                      d="M8 2.25v7.5m0 0L4.75 6.5M8 9.75l3.25-3.25M3 13h10"
                      stroke="currentColor"
                      strokeWidth="1.65"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </button>
              </div>

              <div className={`demo-layer ${demoState === "downloading" ? "active" : ""}`}>
                <div className="demo-inner">
                  <svg className="demo-ring" viewBox="0 0 16 16">
                    <circle cx="8" cy="8" r="6.5" className="demo-track" />
                    <circle
                      cx="8"
                      cy="8"
                      r="6.5"
                      className="demo-arc"
                      strokeDasharray={ringCirc}
                      strokeDashoffset={ringOffset}
                    />
                  </svg>
                  <span>{demoPct}%</span>
                </div>
              </div>

              <div className={`demo-layer ${demoState === "saved" ? "active" : ""}`}>
                <div className="demo-inner">
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                    <path
                      d="M3.2 8.4l3.1 3.1 6.5-6.8"
                      stroke="#6EE7B7"
                      strokeWidth="1.9"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                  <span>Saved</span>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Preferences & Quick Launch */}
        <section className="prefs-row">
          <div className="pref-card">
            <div className="pref-label">Default 1-click quality</div>
            <div className="segmented">
              {QUALITY_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={settings.defaultQuality === opt.value ? "seg active" : "seg"}
                  onClick={() => void handleQuality(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="links-row">
            <a className="launch-link" href="https://www.youtube.com" target="_blank" rel="noreferrer">
              Try on YouTube →
            </a>
            <a className="launch-link" href="https://x.com" target="_blank" rel="noreferrer">
              Try on X →
            </a>
            {status && !status.connected && (
              <button type="button" className="launch-link accent" onClick={() => void refresh()}>
                Re-check helper
              </button>
            )}
          </div>
        </section>
      </div>
    </main>
  );
}
