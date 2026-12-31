export type ResolvedSiteKind = "youtube" | "x" | "known" | "generic";

export interface ResolvedVideoTarget {
  site: ResolvedSiteKind;
  url: string;
  mediaUrl?: string;
  mediaId?: string;
  playlistIndex?: number;
  titleHint?: string;
}

const KNOWN_YTDLP_HOST_RE =
  /(^|\.)(tiktok\.com|instagram\.com|reddit\.com|redd\.it|vimeo\.com|twitch\.tv|facebook\.com|fb\.watch|bilibili\.com|dailymotion\.com|soundcloud\.com|loom\.com|streamable\.com)$/i;

export function cleanYouTubeUrl(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl, window.location.origin);
    if (!/(^|\.)youtube\.com$|(^|\.)youtu\.be$/i.test(u.hostname)) return null;

    if (u.hostname.endsWith("youtu.be")) {
      const id = u.pathname.split("/").filter(Boolean)[0];
      return id ? `https://www.youtube.com/watch?v=${id}` : null;
    }

    if (u.pathname === "/watch") {
      const v = u.searchParams.get("v");
      return v ? `https://www.youtube.com/watch?v=${v}` : null;
    }

    const shortsMatch = u.pathname.match(/^\/shorts\/([A-Za-z0-9_-]+)/);
    if (shortsMatch) {
      return `https://www.youtube.com/shorts/${shortsMatch[1]}`;
    }

    const liveMatch = u.pathname.match(/^\/live\/([A-Za-z0-9_-]+)/);
    if (liveMatch) {
      return `https://www.youtube.com/watch?v=${liveMatch[1]}`;
    }

    const embedMatch = u.pathname.match(/^\/embed\/([A-Za-z0-9_-]+)/);
    if (embedMatch) {
      return `https://www.youtube.com/watch?v=${embedMatch[1]}`;
    }

    return null;
  } catch {
    return null;
  }
}

export function cleanXStatusUrl(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl, window.location.origin);
    if (!/(^|\.)(x|twitter)\.com$/i.test(u.hostname)) return null;
    const m = u.pathname.match(/^\/([^/]+)\/status\/(\d+)/);
    if (m) {
      return `https://x.com/${m[1]}/status/${m[2]}`;
    }
    const iStatus = u.pathname.match(/^\/i\/status\/(\d+)/);
    if (iStatus) {
      return `https://x.com/i/status/${iStatus[1]}`;
    }
    return null;
  } catch {
    return null;
  }
}

function extractDirectMediaUrl(video: HTMLVideoElement): string | undefined {
  const candidates: string[] = [];
  if (video.currentSrc) candidates.push(video.currentSrc);
  if (video.src) candidates.push(video.src);
  video.querySelectorAll<HTMLSourceElement>("source[src]").forEach((srcEl) => {
    if (srcEl.src) candidates.push(srcEl.src);
  });

  for (const raw of candidates) {
    if (/^https?:\/\//i.test(raw)) {
      return raw;
    }
  }
  return undefined;
}

function extractXMediaId(video: HTMLVideoElement): string | undefined {
  const regex =
    /\/(?:amplify_video_thumb|ext_tw_video_thumb|tweet_video_thumb|amplify_video|ext_tw_video|tweet_video)\/(\d+)\//i;

  const candidates: string[] = [];
  if (video.poster) candidates.push(video.poster);
  if (video.currentSrc) candidates.push(video.currentSrc);
  if (video.src) candidates.push(video.src);

  const playerRoot = video.closest(
    '[data-testid="videoPlayer"], [data-testid="videoComponent"], [data-testid="previewInterstitial"]'
  );
  if (playerRoot) {
    playerRoot.querySelectorAll<HTMLImageElement>("img[src]").forEach((img) => {
      if (img.src) candidates.push(img.src);
    });
  }

  for (const url of candidates) {
    const m = url.match(regex);
    if (m?.[1]) return m[1];
  }
  return undefined;
}

function extractXVideoIndex(
  video: HTMLVideoElement,
  container: Element | null
): number | undefined {
  const urlMatch = window.location.pathname.match(/\/status\/\d+\/video\/(\d+)/);
  if (urlMatch?.[1]) {
    const n = parseInt(urlMatch[1], 10);
    if (n >= 1) return n;
  }

  if (container) {
    const videos = Array.from(container.querySelectorAll("video"));
    const idx = videos.indexOf(video);
    if (idx >= 0) return idx + 1;
  }

  return 1;
}

function cleanPageTitle(): string {
  return document.title
    .replace(/\s*[-–—]\s*YouTube$/i, "")
    .replace(/^\(\d+\)\s*/, "")
    .replace(/\s*\/\s*X$/i, "")
    .trim();
}

function resolveYouTubeVideo(video: HTMLVideoElement): ResolvedVideoTarget | null {
  const previewContainer = video.closest(
    "ytd-video-preview, ytd-rich-item-renderer, ytd-video-renderer, ytd-compact-video-renderer, ytd-reel-video-renderer"
  );
  if (previewContainer) {
    const link = previewContainer.querySelector<HTMLAnchorElement>(
      'a[href*="/watch?v="], a[href*="/shorts/"]'
    );
    if (link?.href) {
      const cleaned = cleanYouTubeUrl(link.href);
      if (cleaned) {
        const titleEl = previewContainer.querySelector("#video-title");
        return {
          site: "youtube",
          url: cleaned,
          titleHint: titleEl?.textContent?.trim() || "YouTube Video",
        };
      }
    }
  }

  const fromLocation = cleanYouTubeUrl(window.location.href);
  if (fromLocation) {
    return {
      site: "youtube",
      url: fromLocation,
      titleHint: cleanPageTitle() || "YouTube Video",
    };
  }

  return null;
}

function resolveXVideo(video: HTMLVideoElement): ResolvedVideoTarget | null {
  const mediaId = extractXMediaId(video);

  const quoteCard = video.closest('[role="link"]');
  if (quoteCard) {
    const qLinks = quoteCard.querySelectorAll<HTMLAnchorElement>('a[href*="/status/"]');
    for (const a of qLinks) {
      const cleaned = cleanXStatusUrl(a.href);
      if (cleaned) {
        const text = quoteCard.querySelector('[data-testid="tweetText"]')?.textContent?.trim();
        return {
          site: "x",
          url: cleaned,
          mediaId,
          playlistIndex: extractXVideoIndex(video, quoteCard),
          titleHint: text?.slice(0, 72) || "X Video",
        };
      }
    }
  }

  const article = video.closest('article[data-testid="tweet"], article');
  if (article) {
    const tweetText = article.querySelector('[data-testid="tweetText"]')?.textContent?.trim();
    const playlistIndex = extractXVideoIndex(video, article);
    const timeLink = article
      .querySelector<HTMLAnchorElement>('a[href*="/status/"] time')
      ?.closest("a");
    if (timeLink?.href) {
      const cleaned = cleanXStatusUrl(timeLink.href);
      if (cleaned) {
        return {
          site: "x",
          url: cleaned,
          mediaId,
          playlistIndex,
          titleHint: tweetText?.slice(0, 72) || "X Video",
        };
      }
    }

    const anyStatus = article.querySelectorAll<HTMLAnchorElement>('a[href*="/status/"]');
    for (const a of anyStatus) {
      const cleaned = cleanXStatusUrl(a.href);
      if (cleaned) {
        return {
          site: "x",
          url: cleaned,
          mediaId,
          playlistIndex,
          titleHint: tweetText?.slice(0, 72) || "X Video",
        };
      }
    }
  }

  const fromLocation = cleanXStatusUrl(window.location.href);
  if (fromLocation) {
    return {
      site: "x",
      url: fromLocation,
      mediaId,
      playlistIndex: extractXVideoIndex(video, document.body),
      titleHint: cleanPageTitle() || "X Video",
    };
  }

  return null;
}

export function resolveVideoTarget(video: HTMLVideoElement): ResolvedVideoTarget {
  const host = window.location.hostname.toLowerCase();
  const mediaUrl = extractDirectMediaUrl(video);

  if (/(^|\.)youtube\.com$|(^|\.)youtu\.be$/.test(host)) {
    const yt = resolveYouTubeVideo(video);
    if (yt) return { ...yt, mediaUrl };
  }

  if (/(^|\.)(x|twitter)\.com$/.test(host)) {
    const x = resolveXVideo(video);
    if (x) return { ...x, mediaUrl };
  }

  if (KNOWN_YTDLP_HOST_RE.test(host)) {
    return {
      site: "known",
      url: window.location.href,
      mediaUrl,
      titleHint: cleanPageTitle() || "Video",
    };
  }

  return {
    site: "generic",
    url: window.location.href,
    mediaUrl,
    titleHint: cleanPageTitle() || "Video",
  };
}
