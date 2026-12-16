import type { VideoFormat, VideoPlatform } from "@prisma/client";
import { buildEmbedUrl, isAllowedSourceUrl } from "@/lib/videoFeed/embed";
import type { Candidate, PlaceQuery } from "@/lib/videoDiscovery/types";
import type { SiVideo } from "@/lib/videoDiscovery/providers/shortsintel";

export function clean(s: string | null | undefined, max: number): string {
  return (s ?? "").replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

export function normalizeText(s: string): string {
  return s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
}

export function extractExternalId(platform: VideoPlatform, item: Pick<SiVideo, "id" | "url">): string | null {
  const url = item.url ?? "";
  if (platform === "YOUTUBE") {
    if (/^[\w-]{11}$/.test(item.id)) return item.id;
    return url.match(/(?:v=|youtu\.be\/|shorts\/)([\w-]{11})/)?.[1] ?? null;
  }
  if (platform === "TIKTOK") {
    if (/^\d{6,25}$/.test(item.id)) return item.id;
    return url.match(/video\/(\d{6,25})/)?.[1] ?? null;
  }
  const code = url.match(/\/(?:reel|reels|p|tv)\/([\w-]{5,20})/)?.[1];
  if (code) return code;
  return /^[\w-]{5,20}$/.test(item.id) ? item.id : null;
}

/** Format comes from platform metadata first; duration is only a fallback. Returns null when unknown/unsupported. */
export function classifyFormat(
  platform: VideoPlatform,
  item: Pick<SiVideo, "format" | "duration_seconds">,
  sourceUrl: string,
): VideoFormat | null {
  if (item.format === "photo" || item.format === "photo_carousel") return null;
  if (platform === "TIKTOK") return "SHORT";
  if (platform === "INSTAGRAM") {
    if (/\/reels?\//.test(sourceUrl) || item.format === "short") return "SHORT";
    if (item.format === "long") return "LONG";
    if (item.duration_seconds != null) return item.duration_seconds <= 90 ? "SHORT" : "LONG";
    return null;
  }
  if (item.format === "short") return "SHORT";
  if (item.format === "long") return "LONG";
  if (/\/shorts\//.test(sourceUrl)) return "SHORT";
  if (item.duration_seconds != null) return item.duration_seconds <= 60 ? "SHORT" : "LONG";
  return null;
}

const TRAVEL_WORDS = /\b(hotel|resort|lodge|inn|guest ?house|apartment|camp|campsite|restaurant|tour|review|room|stay|walkthrough|vlog|visit|travel)\b/;

/** Relevance of a result to a place, or null when it must not be associated. Scale ~1..8. */
export function scorePlaceMatch(
  item: Pick<SiVideo, "title" | "description" | "hashtags" | "creator" | "location">,
  place: Pick<PlaceQuery, "name" | "cityName">,
): number | null {
  const name = normalizeText(place.name);
  if (!name) return null;
  const title = normalizeText(item.title ?? "");
  const caption = normalizeText(item.description ?? "");
  const loc = normalizeText(item.location?.name ?? "");
  const tags = (item.hashtags ?? []).map(normalizeText);
  const hay = `${title} ${caption} ${loc} ${normalizeText(item.creator?.name ?? "")} ${tags.join(" ")}`;

  const tokens = name.split(" ");
  const words = new Set(hay.split(" "));
  const exact = hay.includes(name);
  const allWords = tokens.length >= 2 && tokens.every((t) => words.has(t));
  const collapsed = name.replace(/ /g, "");
  const hashHit = collapsed.length >= 5 && tags.some((t) => t.replace(/ /g, "").includes(collapsed));
  const locHit = loc !== "" && loc.includes(name);
  if (!exact && !allWords && !hashHit && !locHit) return null;

  const city = place.cityName ? normalizeText(place.cityName) : "";
  const cityHit = city !== "" && (hay.includes(city) || loc.includes(city));
  if (tokens.length <= 2 && city !== "" && !cityHit && !locHit) return null;

  let score = title.includes(name) || caption.includes(name) ? 3 : 2;
  if (cityHit) score += 2;
  if (locHit) score += 2;
  if (TRAVEL_WORDS.test(`${title} ${caption}`)) score += 1;
  return score;
}

export function computeQuality(
  e: { views: number | null; likes: number | null; comments: number | null; shares: number | null } | null,
  publishedAt: Date | null,
  now = Date.now(),
): number {
  const views = e?.views ?? 0;
  const reach = Math.min(1, Math.log10(views + 1) / 7);
  const inter = views > 0 ? ((e?.likes ?? 0) + (e?.comments ?? 0) + (e?.shares ?? 0)) / views : 0;
  const recency = publishedAt ? Math.pow(0.5, Math.max(0, now - publishedAt.getTime()) / 86_400_000 / 365) : 0.5;
  if (!e || e.views == null) return 0.3 * 0.6 + 0.15 * recency + 0.1;
  return Math.min(1, 0.6 * reach + 0.25 * Math.min(1, inter * 8) + 0.15 * recency);
}

export function toCandidate(item: SiVideo, platform: VideoPlatform, place: PlaceQuery): Candidate | null {
  if (item.platform?.toLowerCase() !== platform.toLowerCase()) return null;
  if (item.commerce?.is_ad) return null;
  const externalId = extractExternalId(platform, item);
  if (!externalId) return null;
  const sourceUrl = item.url ?? (platform === "YOUTUBE" ? `https://www.youtube.com/watch?v=${externalId}` : null);
  if (!sourceUrl || !isAllowedSourceUrl(platform, sourceUrl)) return null;
  const format = classifyFormat(platform, item, sourceUrl);
  if (!format) return null;
  const relevance = scorePlaceMatch(item, place);
  if (relevance === null) return null;

  const publishedAt = item.posted_at && !Number.isNaN(Date.parse(item.posted_at)) ? new Date(item.posted_at) : null;
  const description = clean(item.description, 2000) || null;
  const title = clean(item.title, 150) || clean(description?.split(/[.\n]/)[0], 120) || `${place.name} video`;
  const thumb = item.thumbnail_url && item.thumbnail_url.startsWith("https://") ? item.thumbnail_url.slice(0, 1000) : null;
  const engagement = item.engagement
    ? { views: item.engagement.views, likes: item.engagement.likes, comments: item.engagement.comments, shares: item.engagement.shares, saves: item.engagement.saves }
    : null;

  return {
    platform, externalId, format, sourceUrl,
    embedUrl: buildEmbedUrl(platform, externalId, sourceUrl),
    title, description, thumbnailUrl: thumb,
    durationSeconds: item.duration_seconds ?? null,
    publishedAt,
    creatorHandle: clean(item.creator?.handle, 60) || null,
    creatorName: clean(item.creator?.name, 100) || null,
    language: clean(item.language, 8) || null,
    keywords: (item.hashtags ?? []).slice(0, 15).map((h) => clean(h, 40)).filter(Boolean),
    engagement, provider: "SHORTSINTEL", relevance,
    quality: computeQuality(engagement, publishedAt),
  };
}