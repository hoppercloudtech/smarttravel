import { prisma } from "@/lib/prisma";
import { getSettings } from "@/lib/videoDiscovery/settings";
import { recordUsage, usageToday } from "@/lib/videoDiscovery/usage";
import { bustFeedCache } from "@/lib/videoDiscovery/library";
import { classifyFormat, computeQuality } from "@/lib/videoDiscovery/normalize";
import { LOOKUP_CREDITS_PER_VIDEO, lookupBatch } from "@/lib/videoDiscovery/providers/shortsintel";
import { ProviderError } from "@/lib/videoDiscovery/types";

/** Re-checks stale videos (3 credits each, budget-limited). Unavailable videos leave the feed; places are never touched. */
export async function verifyLibrary(): Promise<{ checked: number; unavailable: number; skipped?: string }> {
  const s = await getSettings();
  if (!s.shortsIntelEnabled) return { checked: 0, unavailable: 0, skipped: "shortsintel_disabled" };
  const room = Math.floor((s.shortsIntelDailyCredits - (await usageToday("SHORTSINTEL"))) / LOOKUP_CREDITS_PER_VIDEO);
  const n = Math.min(s.verifyBatchSize, room, 100);
  if (n <= 0) return { checked: 0, unavailable: 0, skipped: "budget" };

  const cutoff = new Date(Date.now() - s.verifyEveryDays * 86_400_000);
  const vids = await prisma.libraryVideo.findMany({
    where: { status: "ACTIVE", OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lt: cutoff } }] },
    orderBy: [{ lastCheckedAt: { sort: "asc", nulls: "first" } }],
    take: n,
    select: { id: true, platform: true, sourceUrl: true, format: true },
  });
  if (vids.length === 0) return { checked: 0, unavailable: 0 };

  let res;
  try {
    res = await lookupBatch(vids.map((v) => v.sourceUrl));
  } catch (e) {
    await recordUsage("SHORTSINTEL", { failures: 1 });
    return { checked: 0, unavailable: 0, skipped: e instanceof ProviderError ? e.code : "error" };
  }
  await recordUsage("SHORTSINTEL", { units: res.credits });

  const byInput = new Map(res.items.map((i) => [i.input, i]));
  let checked = 0, unavailable = 0;
  const now = new Date();
  for (const v of vids) {
    const it = byInput.get(v.sourceUrl);
    if (!it) continue;
    if (it.status === "completed" && it.video) {
      const f = classifyFormat(v.platform, it.video, v.sourceUrl) ?? v.format;
      const e = it.video.engagement;
      await prisma.libraryVideo.update({
        where: { id: v.id },
        data: {
          format: f, durationSeconds: it.video.duration_seconds ?? undefined,
          thumbnailUrl: it.video.thumbnail_url?.startsWith("https://") ? it.video.thumbnail_url : undefined,
          engagement: e ?? undefined, qualityScore: computeQuality(e, it.video.posted_at ? new Date(it.video.posted_at) : null),
          verificationStatus: "VERIFIED", lastCheckedAt: now,
        },
      });
      checked++;
    } else if (it.errorCode === "not_found") {
      await prisma.libraryVideo.update({ where: { id: v.id }, data: { status: "UNAVAILABLE", verificationStatus: "FAILED", lastCheckedAt: now } });
      unavailable++; checked++;
    }
  }
  bustFeedCache();
  return { checked, unavailable };
}