export const NATIVE_HOST_NAME = "com.snatch.helper";

// GitHub Releases auto-update manifest for 1-click updates
export const UPDATE_MANIFEST_URL =
  "https://github.com/minhluuquang/snatch/releases/latest/download/latest.json";

export const STORAGE_JOBS_KEY = "snatch_jobs";
export const STORAGE_SETTINGS_KEY = "snatch_settings";
export const STORAGE_UPDATE_KEY = "snatch_update";

export type DefaultQuality = "best" | "1080p" | "720p" | "audio";

export interface UserSettings {
  defaultQuality: DefaultQuality;
}

export const DEFAULT_SETTINGS: UserSettings = {
  defaultQuality: "best",
};

export function qualityToFormatId(q: DefaultQuality): string {
  switch (q) {
    case "1080p":
      return "bestvideo[height<=1080]+bestaudio/best[height<=1080]/best";
    case "720p":
      return "bestvideo[height<=720]+bestaudio/best[height<=720]/best";
    case "audio":
      return "bestaudio/best";
    case "best":
    default:
      return "bestvideo+bestaudio/best";
  }
}

export function qualityToLabel(q: DefaultQuality): string {
  switch (q) {
    case "1080p":
      return "1080p";
    case "720p":
      return "720p";
    case "audio":
      return "Audio";
    case "best":
    default:
      return "Best";
  }
}

export interface CookieEntry {
  domain: string;
  path: string;
  secure: boolean;
  expirationDate?: number;
  name: string;
  value: string;
}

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
  mediaId?: string;
  playlistIndex?: number;
  formats: VideoFormat[];
}

export interface DownloadJob {
  id: string;
  url: string;
  title: string;
  formatId: string;
  qualityLabel?: string;
  status: "queued" | "downloading" | "merging" | "done" | "error" | "cancelled";
  progress: number; // 0..100
  speed?: string;
  eta?: string;
  downloadedBytes?: number;
  browserDownloadId?: number;
  outputPath?: string;
  filesize?: number;
  error?: string;
  createdAt: number;
}

export interface HelperStatus {
  connected: boolean;
  helperVersion?: string;
  ytdlpVersion?: string;
  ffmpegFound?: boolean;
  extensionDir?: string;
  downloadDir?: string;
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

export type ExtensionRequest =
  | { type: "PING_HELPER" }
  | {
      type: "PROBE_VIDEO";
      site?: "youtube" | "x" | "known" | "generic";
      url: string;
      mediaUrl?: string;
      mediaId?: string;
      playlistIndex?: number;
      pageUrl?: string;
      prefetch?: boolean;
    }
  | {
      type: "START_DOWNLOAD";
      site?: "youtube" | "x" | "known" | "generic";
      url: string;
      mediaUrl?: string;
      mediaId?: string;
      playlistIndex?: number;
      title?: string;
      formatId?: string;
      qualityLabel?: string;
      pageUrl?: string;
    }
  | { type: "CANCEL_DOWNLOAD"; jobId: string }
  | { type: "REMOVE_JOB"; jobId: string }
  | { type: "REVEAL_FILE"; path?: string }
  | { type: "GET_STATE" }
  | { type: "SET_SETTINGS"; settings: Partial<UserSettings> }
  | { type: "CLEAR_COMPLETED" }
  | { type: "CHECK_UPDATE" }
  | { type: "APPLY_UPDATE" }
  | { type: "UPDATE_YTDLP" };

export interface ExtensionState {
  helper: HelperStatus;
  jobs: DownloadJob[];
  settings: UserSettings;
  update: UpdateInfo;
}

export interface NativeRequest {
  id: string;
  action:
    | "ping"
    | "probe"
    | "download"
    | "cancel"
    | "reveal"
    | "update_extension"
    | "update_ytdlp";
  url?: string;
  formatId?: string;
  mediaId?: string;
  playlistIndex?: number;
  jobId?: string;
  cookies?: CookieEntry[];
  referer?: string;
  userAgent?: string;
  path?: string;
  downloadUrl?: string;
  sha256?: string;
}

export interface NativeResponse {
  id: string;
  event?: "result" | "progress" | "error";
  ok?: boolean;
  error?: string;
  helperVersion?: string;
  ytdlpVersion?: string;
  ffmpegFound?: boolean;
  extensionDir?: string;
  downloadDir?: string;
  probe?: ProbeResult;
  jobId?: string;
  title?: string;
  status?: DownloadJob["status"];
  progress?: number;
  speed?: string;
  eta?: string;
  downloadedBytes?: number;
  outputPath?: string;
  filesize?: number;
}
