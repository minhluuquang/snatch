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
    <main style={{ maxWidth: 560, margin: "64px auto", padding: 24 }}>
      <h1 style={{ fontSize: 28, marginBottom: 8 }}>Snatch is installed</h1>
      <p style={{ color: "#94a3b8", lineHeight: 1.5 }}>
        Open any video page and click the floating <b>Snatch</b> button in the top-right corner of the video.
      </p>

      <div
        style={{
          marginTop: 24,
          padding: 16,
          borderRadius: 12,
          background: "#1e293b",
          border: `1px solid ${status?.connected ? "#22c55e" : "#475569"}`,
        }}
      >
        <div style={{ fontWeight: 700, marginBottom: 6 }}>
          {status === null
            ? "Checking local helper..."
            : status.connected
              ? "Ready to go! Local helper connected."
              : "Local helper not connected yet"}
        </div>
        {status?.connected ? (
          <div style={{ fontSize: 13, color: "#cbd5e1" }}>
            Helper {status.helperVersion} · yt-dlp {status.ytdlpVersion ?? "not found"} · ffmpeg{" "}
            {status.ffmpegFound ? "ready" : "not found"}
          </div>
        ) : (
          <div style={{ fontSize: 13, color: "#cbd5e1" }}>
            {status?.error ?? "Run the Snatch helper installer, then click Re-check."}
          </div>
        )}

        <button
          onClick={check}
          style={{
            marginTop: 12,
            padding: "8px 14px",
            borderRadius: 8,
            border: "none",
            background: "#4f46e5",
            color: "#fff",
            fontWeight: 600,
            cursor: "pointer",
          }}
        >
          Re-check Connection
        </button>
      </div>
    </main>
  );
}
