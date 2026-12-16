import { z } from "zod";
import { prisma } from "@/lib/prisma";

// Likes/saves are recorded by the reaction endpoint, so clients never send them as events (no double counting).
export const CLIENT_EVENT_TYPES = [
  "VIDEO_IMPRESSION", "VIDEO_PLAY", "VIDEO_PAUSE", "VIDEO_COMPLETION", "WATCH_DURATION",
  "VIDEO_REPLAY", "VIDEO_SHARE", "PLACE_PROFILE_CLICK", "EXPLORE_PLACE_CLICK",
] as const;

export const eventsSchema = z.object({
  events: z.array(z.object({
    type: z.enum(CLIENT_EVENT_TYPES),
    videoId: z.string().min(10).max(40),
    durationMs: z.number().int().min(0).max(3_600_000).optional(),
    clientEventId: z.string().min(8).max(64).optional(),
  })).min(1).max(50),
});

const WEIGHT: Record<string, number> = {
  VIDEO_IMPRESSION: 0.05, VIDEO_PLAY: 0.3, VIDEO_PAUSE: 0, VIDEO_COMPLETION: 1.5, VIDEO_REPLAY: 1,
  VIDEO_SHARE: 2, PLACE_PROFILE_CLICK: 3, EXPLORE_PLACE_CLICK: 4,
};

export async function bumpAffinity(viewerKey: string, deltas: Map<string, number>) {
  if (deltas.size === 0) return;
  const keys = [...deltas.keys()].map((k) => { const [dimension, ...rest] = k.split("|"); return { dimension, key: rest.join("|") }; });
  const existing = await prisma.viewerAffinity.findMany({ where: { viewerKey, OR: keys } });
  const cur = new Map(existing.map((e) => [`${e.dimension}|${e.key}`, e.score]));
  await prisma.$transaction(keys.map(({ dimension, key }) => {
    const score = (cur.get(`${dimension}|${key}`) ?? 0) * 0.98 + (deltas.get(`${dimension}|${key}`) ?? 0); // slow decay
    return prisma.viewerAffinity.upsert({
      where: { viewerKey_dimension_key: { viewerKey, dimension, key } },
      update: { score }, create: { viewerKey, dimension, key, score },
    });
  }));
}

export async function videoContext(videoIds: string[]) {
  const links = await prisma.placeVideoLink.findMany({
    where: { videoId: { in: videoIds } }, orderBy: { relevanceScore: "desc" },
    select: { videoId: true, place: { select: { category: true, country: { select: { slug: true } } } }, video: { select: { platform: true } } },
  });
  const map = new Map<string, { category: string; country: string; platform: string }>();
  for (const l of links) if (!map.has(l.videoId)) map.set(l.videoId, { category: l.place.category, country: l.place.country.slug, platform: l.video.platform });
  return map;
}

export async function ingestEvents(viewerKey: string, events: z.infer<typeof eventsSchema>["events"]) {
  const ctx = await videoContext([...new Set(events.map((e) => e.videoId))]);
  const valid = events.filter((e) => ctx.has(e.videoId));

  const cids = valid.map((e) => e.clientEventId).filter((x): x is string => !!x);
  const dup = cids.length ? new Set((await prisma.videoEvent.findMany({ where: { viewerKey, clientEventId: { in: cids } }, select: { clientEventId: true } })).map((d) => d.clientEventId)) : new Set<string | null>();
  const fresh = valid.filter((e) => !e.clientEventId || !dup.has(e.clientEventId));
  if (fresh.length === 0) return { accepted: 0 };

  await prisma.videoEvent.createMany({
    data: fresh.map((e) => ({ viewerKey, videoId: e.videoId, type: e.type, durationMs: e.durationMs, clientEventId: e.clientEventId })),
    skipDuplicates: true,
  });

  type Agg = { impressions: number; plays: number; completions: number; watchSeconds: number; shares: number; placeClicks: number };
  const agg = new Map<string, Agg>();
  const deltas = new Map<string, number>();
  for (const e of fresh) {
    const a = agg.get(e.videoId) ?? { impressions: 0, plays: 0, completions: 0, watchSeconds: 0, shares: 0, placeClicks: 0 };
    if (e.type === "VIDEO_IMPRESSION") a.impressions++;
    if (e.type === "VIDEO_PLAY") a.plays++;
    if (e.type === "VIDEO_COMPLETION") a.completions++;
    if (e.type === "WATCH_DURATION") a.watchSeconds += Math.round((e.durationMs ?? 0) / 1000);
    if (e.type === "VIDEO_SHARE") a.shares++;
    if (e.type === "PLACE_PROFILE_CLICK" || e.type === "EXPLORE_PLACE_CLICK") a.placeClicks++;
    agg.set(e.videoId, a);

    const c = ctx.get(e.videoId)!;
    const w = e.type === "WATCH_DURATION" ? Math.min(2, (e.durationMs ?? 0) / 10_000) * 0.5 : WEIGHT[e.type] ?? 0;
    if (w > 0) for (const k of [`CATEGORY|${c.category}`, `COUNTRY|${c.country}`, `PLATFORM|${c.platform}`]) deltas.set(k, (deltas.get(k) ?? 0) + w);
  }

  const now = new Date();
  await prisma.$transaction([...agg.entries()].flatMap(([videoId, a]) => [
    prisma.videoStat.upsert({
      where: { videoId }, create: { videoId, ...a },
      update: { impressions: { increment: a.impressions }, plays: { increment: a.plays }, completions: { increment: a.completions }, watchSeconds: { increment: a.watchSeconds }, shares: { increment: a.shares }, placeClicks: { increment: a.placeClicks } },
    }),
    prisma.viewerVideoState.upsert({
      where: { viewerKey_videoId: { viewerKey, videoId } },
      create: { viewerKey, videoId, impressions: a.impressions, plays: a.plays, completions: a.completions, lastSeenAt: now },
      update: { impressions: { increment: a.impressions }, plays: { increment: a.plays }, completions: { increment: a.completions }, lastSeenAt: now },
    }),
  ]));
  await bumpAffinity(viewerKey, deltas);
  return { accepted: fresh.length };
}