import { unstable_cache } from "next/cache";
import { prisma } from "@/lib/prisma";
import { CATEGORY_CONFIG } from "@/lib/categories";
import { getSettings } from "@/lib/videoDiscovery/settings";
import { EMPTY_CONTEXT, rankAndDiversify, type PoolItem, type ViewerContext } from "@/lib/videoFeed/ranking";
import type { FeedVideo } from "@/lib/videoFeed/types";
import { isAllowedEmbedUrl, type PlatformName } from "@/lib/videoFeed/embed";

type PoolEntry = PoolItem & { payload: Omit<FeedVideo, "liked" | "saved"> };
export type FeedFilters = { category?: string; country?: string; platform?: string; format?: string };

const PLACE_SELECT = {
  id: true, name: true, slug: true, category: true,
  city: { select: { id: true, name: true } },
  country: { select: { slug: true, name: true } },
  media: { orderBy: [{ isHero: "desc" as const }, { order: "asc" as const }], take: 1, select: { url: true } },
};

function toEntry(l: {
  relevanceScore: number;
  video: {
    id: string; platform: string; format: string; title: string; sourceUrl: string; embedUrl: string | null; thumbnailUrl: string | null;
    durationSeconds: number | null; creatorHandle: string | null; qualityScore: number; publishedAt: Date | null; discoveredAt: Date;
    stat: { impressions: number; plays: number; completions: number; likes: number; saves: number; shares: number; placeClicks: number } | null;
  };
  place: { id: string; name: string; slug: string; category: keyof typeof CATEGORY_CONFIG; city: { id: string; name: string } | null; country: { slug: string; name: string }; media: { url: string }[] };
}): PoolEntry {
  const v = l.video, p = l.place;
  const cfg = CATEGORY_CONFIG[p.category];
  return {
    id: v.id, placeId: p.id, category: p.category, countrySlug: p.country.slug, cityId: p.city?.id ?? null,
    platform: v.platform, format: v.format, relevance: l.relevanceScore, quality: v.qualityScore,
    publishedAt: v.publishedAt?.toISOString() ?? null, discoveredAt: v.discoveredAt.toISOString(),
    stat: v.stat ?? { impressions: 0, plays: 0, completions: 0, likes: 0, saves: 0, shares: 0, placeClicks: 0 },
    payload: {
      id: v.id, platform: v.platform as PlatformName, format: v.format as "SHORT" | "LONG", title: v.title,
      sourceUrl: v.sourceUrl, embedUrl: v.embedUrl && isAllowedEmbedUrl(v.embedUrl) ? v.embedUrl : null,
      thumbnailUrl: v.thumbnailUrl, durationSeconds: v.durationSeconds, attribution: v.creatorHandle,
      place: {
        id: p.id, name: p.name, slug: p.slug, categoryLabel: cfg.label, city: p.city?.name ?? null, country: p.country.name,
        imageUrl: p.media[0]?.url ?? null, href: `/${cfg.slug}/${p.slug}`, // existing place route
      },
    },
  };
}

const loadPool = unstable_cache(
  async (category: string, country: string, platform: string, format: string): Promise<PoolEntry[]> => {
    const where = {
      video: { status: "ACTIVE" as const, ...(platform ? { platform: platform as "TIKTOK" } : {}), ...(format ? { format: format as "SHORT" } : {}) },
      place: { status: "PUBLISHED" as const, ...(category ? { category: category as "HOTEL" } : {}), ...(country ? { country: { slug: country } } : {}) },
    };
    const include = { video: { include: { stat: true } }, place: { select: PLACE_SELECT } };
    // Top by quality plus the newest: new videos always get a chance to be discovered.
    const [top, fresh] = await Promise.all([
      prisma.placeVideoLink.findMany({ where, include, orderBy: { video: { qualityScore: "desc" } }, take: 250 }),
      prisma.placeVideoLink.findMany({ where, include, orderBy: { video: { discoveredAt: "desc" } }, take: 150 }),
    ]);
    const best = new Map<string, PoolEntry>();
    for (const l of [...top, ...fresh]) {
      const e = toEntry(l as Parameters<typeof toEntry>[0]);
      const cur = best.get(e.id);
      if (!cur || e.relevance > cur.relevance) best.set(e.id, e);
    }
    return [...best.values()];
  },
  ["video-feed-pool"],
  { revalidate: 120, tags: ["video-feed"] },
);

async function loadContext(viewerKey: string | null, ids: string[]): Promise<ViewerContext> {
  if (!viewerKey) return EMPTY_CONTEXT;
  const [aff, seen] = await Promise.all([
    prisma.viewerAffinity.findMany({ where: { viewerKey } }),
    prisma.viewerVideoState.findMany({ where: { viewerKey, videoId: { in: ids } }, select: { videoId: true, impressions: true, lastSeenAt: true } }),
  ]);
  const ctx: ViewerContext = { affinity: { CATEGORY: {}, COUNTRY: {}, PLATFORM: {} }, prefs: new Set(), seen: {} };
  for (const a of aff) {
    if (a.dimension === "PREF") ctx.prefs.add(a.key);
    else if (a.dimension in ctx.affinity) ctx.affinity[a.dimension as "CATEGORY"][a.key] = a.score;
  }
  for (const s of seen) ctx.seen[s.videoId] = { impressions: s.impressions, lastSeenAt: s.lastSeenAt.getTime() };
  return ctx;
}

async function withReactions(viewerKey: string | null, entries: PoolEntry[]): Promise<FeedVideo[]> {
  const rx = viewerKey && entries.length
    ? await prisma.viewerReaction.findMany({ where: { viewerKey, videoId: { in: entries.map((e) => e.id) } }, select: { videoId: true, kind: true } })
    : [];
  const liked = new Set(rx.filter((r) => r.kind === "LIKE").map((r) => r.videoId));
  const saved = new Set(rx.filter((r) => r.kind === "SAVE").map((r) => r.videoId));
  return entries.map((e) => ({ ...e.payload, liked: liked.has(e.id), saved: saved.has(e.id) }));
}

export async function getFeed(o: { viewerKey: string | null; limit: number; exclude: string[]; filters?: FeedFilters; seed?: number }) {
  const f = o.filters ?? {};
  const pool = await loadPool(f.category ?? "", f.country ?? "", f.platform ?? "", f.format ?? "");
  if (pool.length === 0) return { items: [] as FeedVideo[], hasMore: false, recycled: false };

  const ex = new Set(o.exclude);
  let candidates = pool.filter((p) => !ex.has(p.id));
  let recycled = false;
  if (candidates.length === 0) { candidates = pool; recycled = true; } // small library: loop instead of dead-ending

  const [ctx, settings] = await Promise.all([loadContext(o.viewerKey, candidates.map((c) => c.id)), getSettings()]);
  const ranked = rankAndDiversify(candidates, ctx, settings.feedWeights, { limit: o.limit, seed: o.seed ?? Date.now() });
  const byId = new Map(pool.map((p) => [p.id, p]));
  const items = await withReactions(o.viewerKey, ranked.map((r) => byId.get(r.id) as PoolEntry));
  return { items, hasMore: true, recycled };
}

export async function getVideoById(id: string, viewerKey: string | null): Promise<FeedVideo | null> {
  const link = await prisma.placeVideoLink.findFirst({
    where: { videoId: id, video: { status: "ACTIVE" }, place: { status: "PUBLISHED" } },
    orderBy: { relevanceScore: "desc" },
    include: { video: { include: { stat: true } }, place: { select: PLACE_SELECT } },
  });
  if (!link) return null;
  return (await withReactions(viewerKey, [toEntry(link as Parameters<typeof toEntry>[0])]))[0];
}

export async function getPlaceVideos(slug: string, viewerKey: string | null, limit = 12): Promise<FeedVideo[]> {
  const links = await prisma.placeVideoLink.findMany({
    where: { place: { slug, status: "PUBLISHED" }, video: { status: "ACTIVE" } },
    orderBy: [{ relevanceScore: "desc" }, { video: { qualityScore: "desc" } }],
    take: Math.min(limit, 24),
    include: { video: { include: { stat: true } }, place: { select: PLACE_SELECT } },
  });
  return withReactions(viewerKey, links.map((l) => toEntry(l as Parameters<typeof toEntry>[0])));
}

export async function getSaved(viewerKey: string, limit = 30): Promise<FeedVideo[]> {
  const rx = await prisma.viewerReaction.findMany({ where: { viewerKey, kind: "SAVE" }, orderBy: { createdAt: "desc" }, take: limit, select: { videoId: true } });
  const out: FeedVideo[] = [];
  for (const r of rx) { const v = await getVideoById(r.videoId, viewerKey); if (v) out.push(v); }
  return out;
}