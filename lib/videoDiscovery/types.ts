import type { DiscoveryProvider, PlaceCategory, VideoFormat, VideoPlatform } from "@prisma/client";

export const ALL_PLATFORMS: VideoPlatform[] = ["TIKTOK", "INSTAGRAM", "YOUTUBE"];

export type DiscoveryMode = "ALL" | "ZERO" | "MORE" | "RETRY_UNAVAILABLE" | "PENDING" | "SCHEDULED";
export const ADMIN_MODES: DiscoveryMode[] = ["ALL", "ZERO", "MORE", "RETRY_UNAVAILABLE", "PENDING"];

export const MODE_LABEL: Record<string, string> = {
  ALL: "Ingest all places",
  ZERO: "Places without videos",
  MORE: "Find more videos",
  RETRY_UNAVAILABLE: "Retry unavailable",
  PENDING: "Process pending",
  SCHEDULED: "Scheduled (cron)",
  PLACE_RETRY: "Retry place",
};

export type PlaceQuery = {
  placeId: string;
  name: string;
  slug: string;
  category: PlaceCategory;
  cityName: string | null;
  countryName: string;
  attempts: number;
  count: number; // ACTIVE library videos already linked for this platform
};

export type Candidate = {
  platform: VideoPlatform;
  externalId: string;
  format: VideoFormat;
  sourceUrl: string;
  embedUrl: string | null;
  title: string;
  description: string | null;
  thumbnailUrl: string | null;
  durationSeconds: number | null;
  publishedAt: Date | null;
  creatorHandle: string | null;
  creatorName: string | null;
  language: string | null;
  keywords: string[];
  engagement: { views: number | null; likes: number | null; comments: number | null; shares: number | null; saves: number | null } | null;
  provider: DiscoveryProvider;
  relevance: number;
  quality: number;
};

export class ProviderError extends Error {
  provider: DiscoveryProvider;
  code: string;
  status: number;
  fatal: boolean;
  retryable: boolean;
  retryAfterSeconds?: number;
  constructor(o: { provider: DiscoveryProvider; code: string; message: string; status?: number; fatal?: boolean; retryable?: boolean; retryAfterSeconds?: number }) {
    super(o.message);
    this.provider = o.provider;
    this.code = o.code;
    this.status = o.status ?? 0;
    this.fatal = o.fatal ?? false;
    this.retryable = o.retryable ?? false;
    this.retryAfterSeconds = o.retryAfterSeconds;
  }
}

export type RunSnapshot = {
  id: string; name: string; mode: string; platforms: string[]; status: string;
  totalQueued: number; processed: number; placesFound: number; videosDiscovered: number; videosAdded: number;
  duplicatesSkipped: number; unavailableCount: number; failedCount: number;
  shortsIntelCredits: number; youtubeUnits: number;
  stopReason: string | null; initiatedBy: string | null; startedAt: string; finishedAt: string | null;
};