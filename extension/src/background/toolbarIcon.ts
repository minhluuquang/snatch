import type { DownloadJob } from "../shared/protocol";

const DEFAULT_ICONS = {
  16: "icons/icon16.png",
  48: "icons/icon48.png",
  128: "icons/icon128.png",
};

let lastRenderedKey = "idle";
let doneResetTimer: ReturnType<typeof setTimeout> | null = null;
let hadActiveDownloads = false;

function drawRoundedRect(
  ctx: OffscreenCanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function renderIconSize(
  size: number,
  mode: "progress" | "done",
  percent: number
): ImageData {
  const canvas = new OffscreenCanvas(size, size);
  const ctx = canvas.getContext("2d")!;
  const s = size / 32;

  ctx.clearRect(0, 0, size, size);

  // Warm charcoal squircle base
  drawRoundedRect(ctx, 1 * s, 1 * s, 30 * s, 30 * s, 7.5 * s);
  ctx.fillStyle = "#1B1917";
  ctx.fill();
  ctx.lineWidth = Math.max(1, 1.2 * s);
  ctx.strokeStyle = mode === "done" ? "rgba(110, 231, 183, 0.45)" : "#3A3531";
  ctx.stroke();

  const cx = 16 * s;
  const cy = 16 * s;
  const radius = 10.2 * s;
  const ringWidth = Math.max(1.8, 2.8 * s);

  if (mode === "progress") {
    // Subtle circular track
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(245, 243, 239, 0.16)";
    ctx.lineWidth = ringWidth;
    ctx.stroke();

    // Warm amber active progress arc
    const clamped = Math.max(3, Math.min(100, percent));
    const startAngle = -Math.PI / 2;
    const endAngle = startAngle + (Math.PI * 2 * clamped) / 100;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, startAngle, endAngle);
    ctx.strokeStyle = "#E59A54";
    ctx.lineWidth = ringWidth;
    ctx.lineCap = "round";
    ctx.stroke();

    // Tiny crisp center download arrow
    ctx.beginPath();
    ctx.moveTo(cx, cy - 4 * s);
    ctx.lineTo(cx, cy + 3.4 * s);
    ctx.moveTo(cx - 3.4 * s, cy + 0.4 * s);
    ctx.lineTo(cx, cy + 3.8 * s);
    ctx.lineTo(cx + 3.4 * s, cy + 0.4 * s);
    ctx.strokeStyle = "#F5F3EF";
    ctx.lineWidth = Math.max(1.4, 2 * s);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.stroke();
  } else {
    // Soft sage completed ring + checkmark
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(110, 231, 183, 0.92)";
    ctx.lineWidth = ringWidth;
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(cx - 4.4 * s, cy + 0.4 * s);
    ctx.lineTo(cx - 1.1 * s, cy + 3.8 * s);
    ctx.lineTo(cx + 5.0 * s, cy - 3.4 * s);
    ctx.strokeStyle = "#6EE7B7";
    ctx.lineWidth = Math.max(1.6, 2.4 * s);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.stroke();
  }

  return ctx.getImageData(0, 0, size, size);
}

function setRenderedIcon(mode: "progress" | "done", percent: number): void {
  const imageData = {
    16: renderIconSize(16, mode, percent),
    32: renderIconSize(32, mode, percent),
  };
  void chrome.action.setIcon({ imageData });
}

export function resetToolbarIcon(): void {
  if (doneResetTimer) {
    clearTimeout(doneResetTimer);
    doneResetTimer = null;
  }
  if (lastRenderedKey === "idle") return;
  lastRenderedKey = "idle";
  void chrome.action.setIcon({ path: DEFAULT_ICONS });
  void chrome.action.setTitle({ title: "Snatch" });
}

export function syncToolbarIcon(jobs: DownloadJob[]): void {
  const active = jobs.filter(
    (j) =>
      j.status === "queued" ||
      j.status === "downloading" ||
      j.status === "merging"
  );

  if (active.length > 0) {
    hadActiveDownloads = true;
    if (doneResetTimer) {
      clearTimeout(doneResetTimer);
      doneResetTimer = null;
    }

    const totalPct = active.reduce((sum, j) => sum + Math.max(0, Math.min(100, j.progress || 0)), 0);
    const avgPct = totalPct / active.length;
    const quantized = Math.round(avgPct / 2) * 2;
    const key = `p:${quantized}`;

    if (key !== lastRenderedKey) {
      lastRenderedKey = key;
      setRenderedIcon("progress", avgPct);
      const label =
        active.length === 1
          ? `Snatch — Downloading ${Math.round(avgPct)}%`
          : `Snatch — ${active.length} downloads (${Math.round(avgPct)}%)`;
      void chrome.action.setTitle({ title: label });
    }
    return;
  }

  // Transitioned from active -> all finished
  if (hadActiveDownloads) {
    hadActiveDownloads = false;
    const latestDone = jobs[0]?.status === "done";
    if (latestDone) {
      lastRenderedKey = "done";
      setRenderedIcon("done", 100);
      void chrome.action.setTitle({ title: "Snatch — Download complete" });
      if (doneResetTimer) clearTimeout(doneResetTimer);
      doneResetTimer = setTimeout(() => {
        doneResetTimer = null;
        resetToolbarIcon();
      }, 3500);
      return;
    }
  }

  if (lastRenderedKey !== "done") {
    resetToolbarIcon();
  }
}
