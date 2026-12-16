// Wraps the EXISTING YouTube Data API integration (lib/youtube.ts) as a fallback provider.
import { prisma } from "@/lib/prisma";
import {
  SEARCH_COST, claimPlace, isFatalYouTubeError, markSearchFailed, quotaRemaining, quotaUsedToday,
  releaseLock, searchAndSaveVideos,
} from "@/lib/youtube";
import { syncLegacyForPlace } from "@/lib/videoDiscovery/library";
import { ProviderError, type PlaceQuery } from "@/lib/videoDiscovery/types";

export async function youtubeFallback(place: PlaceQuery): Promise<{ units: number; linked: number; created: number }> {
  if ((await quotaRemaining()) < SEARCH_COST) {
    throw new ProviderError({ provider: "YOUTUBE_DATA_API", code: "quota_budget", message: "Daily YouTube quota budget reached.", fatal: true });
  }
  const row = await prisma.place.findUnique({
    where: { id: place.placeId },
    select: { videoSearchAttempts: true, _count: { select: { videos: true } } },
  });
  if (!row) return { units: 0, linked: 0, created: 0 };
  if (!(await claimPlace(place.placeId))) return { units: 0, linked: 0, created: 0 };

  const before = await quotaUsedToday();
  try {
    await searchAndSaveVideos({
      id: place.placeId, name: place.name, slug: place.slug, category: place.category,
      cityName: place.cityName, countryName: place.countryName,
      videoCount: row._count.videos, attempts: row.videoSearchAttempts,
    });
  } catch (err) {
    await releaseLock(place.placeId);
    const msg = (err instanceof Error ? err.message : "unknown").slice(0, 200);
    if (isFatalYouTubeError(err)) throw new ProviderError({ provider: "YOUTUBE_DATA_API", code: "youtube_fatal", message: msg, fatal: true });
    await markSearchFailed(place.placeId, row._count.videos);
    throw new ProviderError({ provider: "YOUTUBE_DATA_API", code: "youtube_error", message: msg, retryable: true });
  }
  const units = Math.max(0, (await quotaUsedToday()) - before);
  const { linked, created } = await syncLegacyForPlace(place.placeId);
  return { units, linked, created };
}