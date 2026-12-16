export type PlatformName = "TIKTOK" | "INSTAGRAM" | "YOUTUBE";

export const PLATFORM_LABEL: Record<PlatformName, string> = {
  TIKTOK: "TikTok",
  INSTAGRAM: "Instagram",
  YOUTUBE: "YouTube",
};

const SOURCE_HOSTS: Record<PlatformName, string[]> = {
  TIKTOK: ["tiktok.com"],
  INSTAGRAM: ["instagram.com"],
  YOUTUBE: ["youtube.com", "youtu.be"],
};
const EMBED_HOSTS = ["www.youtube-nocookie.com", "www.tiktok.com", "www.instagram.com"];

function parseHttps(url: string): URL | null {
  try {
    const u = new URL(url);
    return u.protocol === "https:" ? u : null;
  } catch {
    return null;
  }
}

export function isAllowedSourceUrl(platform: PlatformName, url: string): boolean {
  const u = parseHttps(url);
  if (!u) return false;
  return SOURCE_HOSTS[platform].some((h) => u.hostname === h || u.hostname.endsWith("." + h));
}

export function isAllowedEmbedUrl(url: string): boolean {
  const u = parseHttps(url);
  return !!u && EMBED_HOSTS.includes(u.hostname);
}

/** Canonical embed URL stored in the database (no playback parameters). */
export function buildEmbedUrl(platform: PlatformName, externalId: string, sourceUrl: string): string | null {
  if (platform === "YOUTUBE") return /^[\w-]{11}$/.test(externalId) ? `https://www.youtube-nocookie.com/embed/${externalId}` : null;
  if (platform === "TIKTOK") return /^\d{6,25}$/.test(externalId) ? `https://www.tiktok.com/player/v1/${externalId}` : null;
  if (!/^[\w-]{5,20}$/.test(externalId)) return null;
  const kind = /\/p\//.test(sourceUrl) ? "p" : "reel";
  return `https://www.instagram.com/${kind}/${externalId}/embed`;
}

/** Adds playback parameters at render time. Returns null for anything off the allowlist. */
export function buildPlayerSrc(platform: PlatformName, embedUrl: string | null, origin: string): string | null {
  if (!embedUrl || !isAllowedEmbedUrl(embedUrl)) return null;
  if (platform === "YOUTUBE") {
    const id = embedUrl.split("/").pop() ?? "";
    const p = new URLSearchParams({
      autoplay: "1", mute: "1", controls: "0", playsinline: "1", rel: "0",
      loop: "1", playlist: id, enablejsapi: "1", origin,
    });
    return `${embedUrl}?${p}`;
  }
  if (platform === "TIKTOK") {
    return `${embedUrl}?${new URLSearchParams({ autoplay: "1", muted: "1", loop: "1", rel: "0", description: "0", music_info: "0" })}`;
  }
  return embedUrl; // Instagram: no autoplay control; the visitor taps play inside the official embed
}

export type YouTubeCommand = "playVideo" | "pauseVideo" | "mute" | "unMute";
export function youtubeCommand(func: YouTubeCommand): string {
  return JSON.stringify({ event: "command", func, args: [] });
}