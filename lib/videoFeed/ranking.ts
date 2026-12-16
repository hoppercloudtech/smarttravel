export type FeedWeights = {
  relevance: number;
  interest: number;
  freshness: number;
  quality: number;
  engagement: number;
  repeatPenalty: number;
  explore: number;
};

export const DEFAULT_WEIGHTS: FeedWeights = {
  relevance: 1.0, interest: 1.2, freshness: 0.5, quality: 0.6, engagement: 0.8, repeatPenalty: 1.5, explore: 0.4,
};

export type Stat = { impressions: number; plays: number; completions: number; likes: number; saves: number; shares: number; placeClicks: number };

export type PoolItem = {
  id: string;
  placeId: string;
  category: string;
  countrySlug: string;
  cityId: string | null;
  platform: string;
  format: string;
  relevance: number; // 0..8 scale from discovery scoring
  quality: number; // 0..1
  publishedAt: string | null;
  discoveredAt: string;
  stat: Stat;
};

export type ViewerContext = {
  affinity: { CATEGORY: Record<string, number>; COUNTRY: Record<string, number>; PLATFORM: Record<string, number> };
  prefs: Set<string>; // e.g. "CATEGORY:HOTEL", "COUNTRY:uganda"
  seen: Record<string, { impressions: number; lastSeenAt: number }>;
};

export const EMPTY_CONTEXT: ViewerContext = {
  affinity: { CATEGORY: {}, COUNTRY: {}, PLATFORM: {} }, prefs: new Set(), seen: {},
};

const clamp = (n: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, n));

function norm(map: Record<string, number>, key: string): number {
  const max = Math.max(0, ...Object.values(map));
  return max > 0 ? clamp((map[key] ?? 0) / max) : 0;
}

export function engagementScore(s: Stat): number {
  const completion = (s.completions + 1) / (s.plays + 4);
  const action = (s.likes + 2 * s.saves + 2 * s.shares + 3 * s.placeClicks + 0.5) / (s.impressions + 10);
  return clamp(0.6 * completion + 0.4 * Math.min(1, action * 5));
}

export function scoreItem(item: PoolItem, ctx: ViewerContext, w: FeedWeights, now = Date.now()): number {
  const ref = new Date(item.publishedAt ?? item.discoveredAt).getTime();
  const ageDays = Math.max(0, (now - ref) / 86_400_000);
  const freshness = Math.pow(0.5, ageDays / 60);

  const catKey = `CATEGORY:${item.category}`;
  const ctryKey = `COUNTRY:${item.countrySlug}`;
  const cat = Math.max(norm(ctx.affinity.CATEGORY, item.category), ctx.prefs.has(catKey) ? 0.9 : 0);
  const ctry = Math.max(norm(ctx.affinity.COUNTRY, item.countrySlug), ctx.prefs.has(ctryKey) ? 0.9 : 0);
  const plat = norm(ctx.affinity.PLATFORM, item.platform);
  const interest = 0.5 * cat + 0.35 * ctry + 0.15 * plat;

  const seen = ctx.seen[item.id];
  let repeat = 0;
  if (seen) {
    repeat = Math.min(1, seen.impressions / 2);
    if (now - seen.lastSeenAt < 86_400_000) repeat = Math.min(1, repeat + 0.3);
  }
  const explore = item.stat.impressions < 30 ? 1 - item.stat.impressions / 30 : 0;

  return (
    w.relevance * clamp(item.relevance / 8) +
    w.interest * interest +
    w.freshness * freshness +
    w.quality * clamp(item.quality) +
    w.engagement * engagementScore(item.stat) +
    w.explore * explore -
    w.repeatPenalty * repeat
  );
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Greedy selection: best score minus penalties for being too similar to what was just chosen. */
export function rankAndDiversify(
  pool: PoolItem[], ctx: ViewerContext, w: FeedWeights,
  opts: { limit: number; seed: number; now?: number },
): PoolItem[] {
  const rnd = mulberry32(opts.seed);
  const scored = pool.map((item) => ({ item, score: scoreItem(item, ctx, w, opts.now) + (rnd() - 0.5) * 0.06 }));
  const chosen: PoolItem[] = [];
  const remaining = [...scored];

  while (chosen.length < opts.limit && remaining.length > 0) {
    const recent = chosen.slice(-3);
    let bestIdx = 0;
    let bestVal = -Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const it = remaining[i].item;
      let penalty = 0;
      for (const r of recent) {
        if (r.placeId === it.placeId) penalty += 0.6;
        else if (r.cityId && r.cityId === it.cityId) penalty += 0.15;
        if (r.category === it.category) penalty += 0.08;
        if (r.platform === it.platform) penalty += 0.06;
        if (r.countrySlug === it.countrySlug) penalty += 0.03;
      }
      const val = remaining[i].score - penalty;
      if (val > bestVal) { bestVal = val; bestIdx = i; }
    }
    chosen.push(remaining[bestIdx].item);
    remaining.splice(bestIdx, 1);
  }
  return chosen;
}