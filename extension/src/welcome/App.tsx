import { useEffect, useState } from "react";
import type { HelperStatus } from "../shared/protocol";

export function App() {
  const [status, setStatus] = useState<HelperStatus | null>(null);

  async function check() {
    const res = (await chrome.runtime.sendMessage({
      type: "PING_HELPER",
    })) as HelperStatus;
    setStatus(res);
  }

  useEffect(() => {
    void check();
  }, []);

  return (
    <main style={{ maxWidth: 520, margin: "80px auto", padding: "0 24px" }}>
      <div style={{ display: "inline-flex", alignItems: "center", gap: 10, marginBottom: 18 }}>
        <div
          style={{
            width: 34,
            height: 34,
            borderRadius: 10,
            background: "#1e1c1a",
            border: "1px solid rgba(245,243,239,0.12)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            color: "#e59a54",
          }}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
            <path
              d="M8 2.25v7.5m0 0L4.75 6.5M8 9.75l3.25-3.25M3 13h10"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </div>
        <span style={{ fontSize: 18, fontWeight: 600, letterSpacing: "-0.02em" }}>Snatch</span>
      </div>

      <h1 style={{ fontSize: 28, fontWeight: 600, letterSpacing: "-0.03em", margin: "0 0 10px" }}>
        Ready to grab any video.
      </h1>
      <p style={{ color: "#a8a29e", lineHeight: 1.6, margin: 0, fontSize: 14 }}>
        Hover over any video on YouTube or X to reveal the minimal Snatch pill. Click the arrow for
        an instant 1-click download, or the chevron to pick a resolution.
      </p>

      <div
        style={{
          marginTop: 28,
          padding: 16,
          borderRadius: 12,
          background: "#1e1c1a",
          border: `1px solid ${
            status?.connected ? "rgba(110, 231, 183, 0.28)" : "rgba(245, 243, 239, 0.1)"
          }`,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 600, fontSize: 14 }}>
          <span
            style={{
              width: 8,
              height: 8,
              borderRadius: "50%",
              background: status === null ? "#a8a29e" : status.connected ? "#6ee7b7" : "#f87171",
            }}
          />
          <span>
            {status === null
              ? "Checking local helper…"
              : status.connected
                ? "Local helper connected"
                : "Local helper not connected"}
          </span>
        </div>

        <div style={{ fontSize: 12.5, color: "#a8a29e", marginTop: 8 }}>
          {status?.connected
            ? `Helper v${status.helperVersion} · yt-dlp ${status.ytdlpVersion ?? "missing"} · ffmpeg ${status.ffmpegFound ? "ready" : "missing"}`
            : status?.error ?? "Run scripts/install-native-host.sh, then click Re-check."}
        </div>

        {!status?.connected && (
          <button
            onClick={check}
            style={{
              marginTop: 14,
              padding: "7px 14px",
              borderRadius: 8,
              border: "1px solid rgba(229, 154, 84, 0.35)",
              background: "rgba(229, 154, 84, 0.14)",
              color: "#e59a54",
              fontSize: 12.5,
              fontWeight: 500,
              cursor: "pointer",
            }}
          >
            Re-check connection
          </button>
        )}
      </div>
    </main>
  );
}
