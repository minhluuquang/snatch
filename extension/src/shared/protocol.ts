export const NATIVE_HOST_NAME = "com.snatch.helper";

// Replace with your real GitHub Releases / CDN manifest URL when publishing
export const UPDATE_MANIFEST_URL = "https://example.com/snatch/latest.json";

export interface VideoFormat {
  id: string;
  label: string;
  ext: string;
  resolution?: string;
  filesize?: number;
  hasVideo: boolean;
  hasAudio: boolean;
}

export interface ProbeResult {
  title: string;
  webpageUrl: string;
  thumbnail?: string;
  duration?: number;
  formats: VideoFormat[];
}

export interface DownloadJob {
  id: string;
  url: string;
  title: string;
  formatId: string;
  status: "queued" | "downloading" | "merging" | "done" | "error";
  progress: number; // 0..100
  speed?: string;
  eta?: string;
  outputPath?: string;
  error?: string;
  createdAt: number;
}

export interface HelperStatus {
  connected: boolean;
  helperVersion?: string;
  ytdlpVersion?: string;
  ffmpegFound?: boolean;
  extensionDir?: string;
  error?: string;
}

export interface UpdateInfo {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  downloadUrl?: string;
  sha256?: string;
  notes?: string;
}

export interface SniffedMedia {
  url: string;
  mimeType?: string;
  tabId: number;
  detectedAt: number;
}

// Messages between extension UI/content <-> background service worker
export type ExtensionRequest =
  | { type: "PING_HELPER" }
  | { type: "PROBE_VIDEO"; url: string; pageUrl?: string }
  | { type: "START_DOWNLOAD"; url: string; title?: string; formatId?: string; pageUrl?: string }
  | { type: "GET_STATE" }
  | { type: "CLEAR_COMPLETED" }
  | { type: "CHECK_UPDATE" }
  | { type: "APPLY_UPDATE" }
  | { type: "UPDATE_YTDLP" };

export interface ExtensionState {
  helper: HelperStatus;
  jobs: DownloadJob[];
  update: UpdateInfo;
}

// Messages between background service worker <-> Go Native Messaging Helper
export interface NativeRequest {
  id: string;
  action: "ping" | "probe" | "download" | "update_extension" | "update_ytdlp";
  url?: string;
  formatId?: string;
  cookies?: string;
  referer?: string;
  userAgent?: string;
  downloadUrl?: string;
  sha256?: string;
}

export interface NativeResponse {
  id: string;
  event?: "result" | "progress" | "error";
  ok?: boolean;
  error?: string;
  // ping fields
  helperVersion?: string;
  ytdlpVersion?: string;
  ffmpegFound?: boolean;
  extensionDir?: string;
  // probe fields
  probe?: ProbeResult;
  // download progress / completion fields
  jobId?: string;
  status?: DownloadJob["status"];
  progress?: number;
  speed?: string;
  eta?: string;
  outputPath?: string;
}
