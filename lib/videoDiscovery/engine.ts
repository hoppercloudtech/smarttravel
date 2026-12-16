// Queue + runs + locking for multi-platform discovery.
import { Prisma } from "@prisma/client";
import type { DiscoveryProvider, VideoDiscoveryRun, VideoPlatform } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { CATEGORY_CONFIG } from "@/lib/categories";
import { getSettings, type Settings } from "@/lib/videoDiscovery/settings";
import { recordUsage, usageToday } from "@/lib/videoDiscovery/usage";
import { bustFeedCache, storeCandidate } from "@/lib/videoDiscovery/library";
import { toCandidate } from "@/lib/videoDiscovery/normalize";
import { searchVideos, SEARCH_CREDITS_PER_PLATFORM } from "@/lib/videoDiscovery/providers/shortsintel";
import { youtubeFallback } from "@/lib/videoDiscovery/providers/youtubeData";
import {
  ALL_PLATFORMS, MODE_LABEL, ProviderError,
  type Candidate, type DiscoveryMode, type PlaceQuery, type RunSnapshot,
} from "@/lib/videoDiscovery/types";

const STALE_MS = 3 * 60 * 1000;
const PAIR_LOCK_MS = 5 * 60 * 1000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000);
const addHours = (d: Date, n: number) => new Date(d.getTime() + n * 3_600_000);

type Pair = PlaceQuery & { platform: VideoPlatform };
type RunCtx = { disabled: Set<DiscoveryProvider>; errors: Record<string, number> };
type PairResult = {
  outcome: "FOUND" | "NO_NEW" | "NONE_FOUND" | "FAILED";
  discovered: number; added: number; linked: number; duplicates: number; credits: number; units: number; message: string;
};

export function toSnapshot(r: VideoDiscoveryRun): RunSnapshot {
  return {
    id: r.id, name: r.name, mode: r.mode, platforms: r.platforms, status: r.status,
    totalQueued: r.totalQueued, processed: r.processed, placesFound: r.placesFound,
    videosDiscovered: r.videosDiscovered, videosAdded: r.videosAdded, duplicatesSkipped: r.duplicatesSkipped,
    unavailableCount: r.unavailableCount, failedCount: r.failedCount,
    shortsIntelCredits: r.shortsIntelCredits, youtubeUnits: r.youtubeUnits,
    stopReason: r.stopReason, initiatedBy: r.initiatedBy,
    startedAt: r.startedAt.toISOString(), finishedAt: r.finishedAt?.toISOString() ?? null,
  };
}

// ---------------------------------------------------------------------------
// Queue selection (one row per place x platform)
// ---------------------------------------------------------------------------

function pairFrom(mode: DiscoveryMode, platforms: VideoPlatform[], s: Settings, o: { runStartedAt?: Date | null; exclude?: string[] }) {
  const now = new Date();
  const conds: Prisma.Sql[] = [
    Prisma.sql`p.status = 'PUBLISHED'`,
    Prisma.sql`(s."lockedUntil" IS NULL OR s."lockedUntil" < ${now})`,
    Prisma.sql`k.cnt < ${s.targetPerPlatform}`,
    Prisma.sql`(p.id || ':' || pl.platform) <> ALL(${o.exclude ?? []}::text[])`,
  ];
  if (o.runStartedAt) conds.push(Prisma.sql`(s."lastAttemptAt" IS NULL OR s."lastAttemptAt" < ${o.runStartedAt})`);
  const open = Prisma.sql`(s.status IS NULL OR s.status IN ('PENDING','FAILED','FOUND'))`;
  switch (mode) {
    case "SCHEDULED":
      conds.push(Prisma.sql`(s.id IS NULL OR s."nextSearchAt" IS NULL OR s."nextSearchAt" <= ${now})`);
      break;
    case "ALL": conds.push(open); break;
    case "ZERO": conds.push(open, Prisma.sql`k.cnt = 0`); break;
    case "MORE": conds.push(open, Prisma.sql`k.cnt >= 1`); break;
    case "RETRY_UNAVAILABLE": conds.push(Prisma.sql`s.status = 'NONE_FOUND'`); break;
    case "PENDING": conds.push(Prisma.sql`(s.status IS NULL OR s.status = 'PENDING')`); break;
  }
  const from = Prisma.sql`
    FROM places p
    JOIN countries co ON co.id = p."countryId"
    LEFT JOIN cities c ON c.id = p."cityId"
    CROSS JOIN (SELECT unnest(${platforms}::text[]) AS platform) pl
    LEFT JOIN video_discovery_states s ON s."placeId" = p.id AND s.platform::text = pl.platform
    LEFT JOIN LATERAL (
      SELECT COUNT(*)::int AS cnt
      FROM place_video_links l JOIN library_videos v ON v.id = l."videoId"
      WHERE l."placeId" = p.id AND v.platform::text = pl.platform AND v.status = 'ACTIVE'
    ) k ON true`;
  return { from, where: Prisma.join(conds, " AND ") };
}

type PickRow = { placeId: string; platform: string; name: string; slug: string; category: string; cityName: string | null; countryName: string; attempts: number; count: number };

export async function pickPairs(mode: DiscoveryMode, platforms: VideoPlatform[], s: Settings, o: { limit: number; runStartedAt?: Date | null; exclude?: string[] }): Promise<Pair[]> {
  if (platforms.length === 0) return [];
  const { from, where } = pairFrom(mode, platforms, s, o);
  const rows = await prisma.$queryRaw<PickRow[]>(Prisma.sql`
    SELECT p.id AS "placeId", pl.platform AS platform, p.name, p.slug, p.category::text AS category,
           c.name AS "cityName", co.name AS "countryName", COALESCE(s.attempts, 0)::int AS attempts, k.cnt AS count
    ${from} WHERE ${where}
    ORDER BY p."viewCount" DESC, p."createdAt" ASC
    LIMIT ${o.limit}`);
  return rows.map((r) => ({ ...r, platform: r.platform as VideoPlatform, category: r.category as PlaceQuery["category"] }));
}

export async function countPairs(mode: DiscoveryMode, platforms: VideoPlatform[], s: Settings, runStartedAt: Date | null = null): Promise<number> {
  if (platforms.length === 0) return 0;
  const { from, where } = pairFrom(mode, platforms, s, { runStartedAt });
  const rows = await prisma.$queryRaw<{ count: number }[]>(Prisma.sql`SELECT COUNT(*)::int AS count FROM (SELECT 1 ${from} WHERE ${where}) q`);
  return rows[0]?.count ?? 0;
}

// ---------------------------------------------------------------------------
// Runs + DB-enforced locking (one row per platform in video_discovery_locks)
// ---------------------------------------------------------------------------

async function cleanupStale() {
  const cutoff = new Date(Date.now() - STALE_MS);
  await prisma.videoDiscoveryRun.updateMany({
    where: { status: "RUNNING", heartbeatAt: { lt: cutoff } },
    data: { status: "STOPPED", stopReason: "Stopped automatically: no activity for several minutes", finishedAt: new Date() },
  });
  await prisma.videoDiscoveryLock.deleteMany({ where: { heartbeatAt: { lt: cutoff } } });
}

async function createRunWithLocks(mode: string, scope: VideoPlatform[], by: string, total: number, label?: string) {
  await cleanupStale();
  return prisma.$transaction(async (tx) => {
    const run = await tx.videoDiscoveryRun.create({
      data: {
        name: `${label ?? MODE_LABEL[mode] ?? mode} · ${scope.length === 3 ? "All platforms" : scope.join(", ")}`,
        mode, platforms: scope, status: "RUNNING", totalQueued: total, initiatedBy: by,
      },
    });
    await tx.videoDiscoveryLock.createMany({ data: scope.map((platform) => ({ platform, runId: run.id })) }); // P2002 => whole tx rolls back
    return run;
  });
}

export async function getActiveRun(): Promise<RunSnapshot | null> {
  await cleanupStale();
  const run = await prisma.videoDiscoveryRun.findFirst({ where: { status: "RUNNING" }, orderBy: { startedAt: "desc" } });
  return run ? toSnapshot(run) : null;
}

export type StartResult =
  | { ok: true; run: RunSnapshot }
  | { ok: false; reason: "already_running"; run: RunSnapshot | null }
  | { ok: false; reason: "nothing_to_do" | "no_platforms" };

export async function startRun(mode: DiscoveryMode, platform: VideoPlatform | "ALL", by: string): Promise<StartResult> {
  const s = await getSettings();
  const scope = (platform === "ALL" ? ALL_PLATFORMS : [platform]).filter((p) => s.enabledPlatforms.includes(p));
  const active = activePlatforms(scope, s, new Set());
  if (active.length === 0) return { ok: false, reason: "no_platforms" };
  const total = await countPairs(mode, active, s);
  if (total === 0) return { ok: false, reason: "nothing_to_do" };
  try {
    const run = await createRunWithLocks(mode, active, by, total);
    return { ok: true, run: toSnapshot(run) };
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return { ok: false, reason: "already_running", run: await getActiveRun() };
    throw e;
  }
}

export async function finishRun(runId: string, status: "COMPLETED" | "STOPPED" | "FAILED" | "PARTIALLY_COMPLETED", reason: string | null): Promise<RunSnapshot> {
  await prisma.videoDiscoveryRun.updateMany({ where: { id: runId, status: "RUNNING" }, data: { status, stopReason: reason, finishedAt: new Date() } });
  await prisma.videoDiscoveryLock.deleteMany({ where: { runId } });
  bustFeedCache();
  return toSnapshot(await prisma.videoDiscoveryRun.findUniqueOrThrow({ where: { id: runId } }));
}

export const stopRun = (runId: string) => finishRun(runId, "STOPPED", "Stopped by admin");

// ---------------------------------------------------------------------------
// Provider availability
// ---------------------------------------------------------------------------

function activePlatforms(scope: VideoPlatform[], s: Settings, disabled: Set<DiscoveryProvider>): VideoPlatform[] {
  const si = s.shortsIntelEnabled && !disabled.has("SHORTSINTEL");
  const yt = s.youtubeFallbackEnabled && !disabled.has("YOUTUBE_DATA_API");
  return scope.filter((p) => (p === "YOUTUBE" ? si || yt : si));
}

const noteError = (ctx: RunCtx, code: string) => { ctx.errors[code] = (ctx.errors[code] ?? 0) + 1; };

function buildQuery(p: PlaceQuery): string {
  const label = CATEGORY_CONFIG[p.category].label.toLowerCase();
  const parts = p.attempts === 0 ? [p.name, p.cityName ?? p.countryName] : [p.name, label, p.cityName, p.countryName];
  const seen = new Set<string>();
  return parts.filter((x): x is string => !!x && !seen.has(x.toLowerCase()) && !!seen.add(x.toLowerCase())).join(" ").slice(0, 200);
}

async function searchWithRetry(query: string, platform: VideoPlatform) {
  try {
    return await searchVideos({ query, platform });
  } catch (e) {
    if (e instanceof ProviderError && e.code === "rate_limit_exceeded" && (e.retryAfterSeconds ?? 5) <= 15) {
      await sleep((e.retryAfterSeconds ?? 5) * 1000);
      return await searchVideos({ query, platform });
    }
    throw e;
  }
}

// ---------------------------------------------------------------------------
// One place x platform
// ---------------------------------------------------------------------------

async function processPair(pair: Pair, s: Settings, ctx: RunCtx): Promise<PairResult> {
  const need = Math.max(0, s.targetPerPlatform - pair.count);
  const r = { discovered: 0, added: 0, linked: 0, duplicates: 0, credits: 0, units: 0 };
  let searchedOk = false;
  let retryableErr: ProviderError | null = null;
  let lastMsg = "";

  if (s.shortsIntelEnabled && !ctx.disabled.has("SHORTSINTEL")) {
    if ((await usageToday("SHORTSINTEL")) + SEARCH_CREDITS_PER_PLATFORM > s.shortsIntelDailyCredits) {
      ctx.disabled.add("SHORTSINTEL");
      noteError(ctx, "daily_credit_budget");
      lastMsg = "ShortsIntel daily credit budget reached.";
    } else {
      try {
        const res = await searchWithRetry(buildQuery(pair), pair.platform);
        await recordUsage("SHORTSINTEL", { units: res.credits });
        searchedOk = true;
        const seen = new Set<string>();
        const cands = res.items
          .map((i) => toCandidate(i, pair.platform, pair))
          .filter((c): c is Candidate => !!c && c.relevance >= s.minRelevance && !seen.has(c.externalId) && !!seen.add(c.externalId))
          .sort((a, b) => b.relevance - a.relevance || b.quality - a.quality);
        r.credits = res.credits;
        r.discovered = cands.length;
        for (const c of cands) {
          if (r.linked >= need) break;
          const o = await storeCandidate(pair.placeId, c);
          if (o.linked) r.linked++; else r.duplicates++;
          if (o.created) r.added++;
        }
        lastMsg = `ShortsIntel: ${res.items.length} results, ${cands.length} relevant${res.coverage === "partial" ? " (partial coverage)" : ""}.`;
      } catch (e) {
        const pe = e instanceof ProviderError ? e : new ProviderError({ provider: "SHORTSINTEL", code: "unexpected", message: "Unexpected provider error.", retryable: true });
        await recordUsage("SHORTSINTEL", { failures: 1 });
        noteError(ctx, pe.code);
        lastMsg = `ShortsIntel: ${pe.code}`;
        if (pe.fatal) ctx.disabled.add("SHORTSINTEL"); else retryableErr = pe;
      }
    }
  }

  if (pair.platform === "YOUTUBE" && r.linked < need && s.youtubeFallbackEnabled && !ctx.disabled.has("YOUTUBE_DATA_API")) {
    try {
      const yt = await youtubeFallback(pair);
      await recordUsage("YOUTUBE_DATA_API", { units: yt.units });
      searchedOk = true;
      retryableErr = null;
      r.units = yt.units; r.linked += yt.linked; r.added += yt.created; r.discovered += yt.linked;
      lastMsg += ` YouTube API: ${yt.linked} linked.`;
    } catch (e) {
      const pe = e instanceof ProviderError ? e : new ProviderError({ provider: "YOUTUBE_DATA_API", code: "unexpected", message: "Unexpected error.", retryable: true });
      await recordUsage("YOUTUBE_DATA_API", { failures: 1 });
      noteError(ctx, pe.code);
      lastMsg += ` YouTube API: ${pe.code}.`;
      if (pe.fatal) ctx.disabled.add("YOUTUBE_DATA_API"); else retryableErr = retryableErr ?? pe;
    }
  }

  const now = new Date();
  const total = pair.count + r.linked;
  const key = { placeId_platform: { placeId: pair.placeId, platform: pair.platform } };

  if (searchedOk) {
    let data: Prisma.VideoDiscoveryStateUpdateInput;
    let outcome: PairResult["outcome"] = r.linked > 0 ? "FOUND" : "NO_NEW";
    if (total >= s.targetPerPlatform) data = { status: "FOUND", nextSearchAt: null, attempts: 0 };
    else if (total > 0) data = { status: "FOUND", nextSearchAt: addDays(now, s.topupRetryDays), attempts: 0 };
    else {
      const attempts = pair.attempts + 1;
      const none = attempts >= s.missesBeforeNoneFound;
      data = { status: none ? "NONE_FOUND" : "PENDING", attempts, nextSearchAt: addDays(now, none ? s.noneFoundRetryDays : s.firstMissRetryDays) };
      if (none) outcome = "NONE_FOUND";
    }
    await prisma.videoDiscoveryState.update({ where: key, data: { ...data, failCount: 0, lastSearchedAt: now, lastAttemptAt: now, lockedUntil: null } });
    return { outcome, ...r, message: lastMsg.trim() };
  }

  if (retryableErr) {
    const st = await prisma.videoDiscoveryState.findUnique({ where: key, select: { failCount: true } });
    const fails = (st?.failCount ?? 0) + 1;
    await prisma.videoDiscoveryState.update({
      where: key,
      data: { failCount: fails, lastAttemptAt: now, lockedUntil: null, nextSearchAt: addHours(now, Math.min(168, 2 ** fails)), ...(total === 0 ? { status: "FAILED" } : {}) },
    });
  } else {
    await prisma.videoDiscoveryState.update({ where: key, data: { lastAttemptAt: now, lockedUntil: null } });
  }
  return { outcome: "FAILED", ...r, message: lastMsg.trim() || "No provider available." };
}

async function claimPair(placeId: string, platform: VideoPlatform): Promise<boolean> {
  await prisma.videoDiscoveryState.createMany({ data: [{ placeId, platform }], skipDuplicates: true });
  const now = new Date();
  const res = await prisma.videoDiscoveryState.updateMany({
    where: { placeId, platform, OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] },
    data: { lockedUntil: new Date(now.getTime() + PAIR_LOCK_MS) },
  });
  return res.count === 1;
}

async function runPair(runId: string, pair: Pair, s: Settings, ctx: RunCtx): Promise<PairResult | null> {
  if (!(await claimPair(pair.placeId, pair.platform))) return null;
  let r: PairResult;
  try {
    r = await processPair(pair, s, ctx);
  } catch (e) {
    await prisma.videoDiscoveryState.updateMany({ where: { placeId: pair.placeId, platform: pair.platform }, data: { lockedUntil: null, lastAttemptAt: new Date() } });
    noteError(ctx, "internal");
    console.error("[VideoDiscovery] pair failed:", e instanceof Error ? e.message : "unknown");
    r = { outcome: "FAILED", discovered: 0, added: 0, linked: 0, duplicates: 0, credits: 0, units: 0, message: "Internal error (see server logs)." };
  }
  await prisma.$transaction([
    prisma.videoDiscoveryRunItem.create({
      data: { runId, placeId: pair.placeId, placeName: pair.name.slice(0, 120), platform: pair.platform, outcome: r.outcome, discovered: r.discovered, added: r.added, credits: r.credits, message: r.message.slice(0, 300) },
    }),
    prisma.videoDiscoveryRun.update({
      where: { id: runId },
      data: {
        processed: { increment: 1 }, placesFound: { increment: r.linked > 0 ? 1 : 0 }, videosDiscovered: { increment: r.discovered },
        videosAdded: { increment: r.added }, duplicatesSkipped: { increment: r.duplicates },
        unavailableCount: { increment: r.outcome === "NONE_FOUND" ? 1 : 0 }, failedCount: { increment: r.outcome === "FAILED" ? 1 : 0 },
        shortsIntelCredits: { increment: r.credits }, youtubeUnits: { increment: r.units }, heartbeatAt: new Date(),
      },
    }),
    prisma.videoDiscoveryLock.updateMany({ where: { runId }, data: { heartbeatAt: new Date() } }),
  ]);
  return r;
}

function readCtx(run: VideoDiscoveryRun): RunCtx {
  const e = (run.errorSummary ?? {}) as { counts?: Record<string, number>; disabled?: DiscoveryProvider[] };
  return { errors: { ...(e.counts ?? {}) }, disabled: new Set(e.disabled ?? []) };
}
const writeCtx = (runId: string, ctx: RunCtx) =>
  prisma.videoDiscoveryRun.update({ where: { id: runId }, data: { errorSummary: { counts: ctx.errors, disabled: [...ctx.disabled] } } });

function resolveFinal(run: VideoDiscoveryRun, ctx: RunCtx): "COMPLETED" | "FAILED" | "PARTIALLY_COMPLETED" {
  if (run.processed > 0 && run.failedCount === run.processed) return "FAILED";
  if (run.failedCount > 0 || ctx.disabled.size > 0) return "PARTIALLY_COMPLETED";
  return "COMPLETED";
}

/** Processes pairs until maxPairs or the time budget. The admin page (or cron) calls this repeatedly. */
export async function processRun(runId: string, opts: { maxPairs: number; budgetMs: number }): Promise<{ done: boolean; run: RunSnapshot }> {
  let run = await prisma.videoDiscoveryRun.findUnique({ where: { id: runId } });
  if (!run) throw new Error("Run not found.");
  if (run.status !== "RUNNING") return { done: true, run: toSnapshot(run) };

  const s = await getSettings();
  const ctx = readCtx(run);
  const scope = run.platforms as VideoPlatform[];
  const started = Date.now();
  const skip: string[] = [];
  let processed = 0;

  while (processed < opts.maxPairs && Date.now() - started < opts.budgetMs) {
    const live = await prisma.videoDiscoveryRun.findUnique({ where: { id: runId }, select: { status: true } });
    if (live?.status !== "RUNNING") break;

    const active = activePlatforms(scope, s, ctx.disabled);
    if (active.length === 0) {
      await writeCtx(runId, ctx);
      run = await prisma.videoDiscoveryRun.findUniqueOrThrow({ where: { id: runId } });
      return { done: true, run: await finishRun(runId, run.processed > 0 ? "PARTIALLY_COMPLETED" : "FAILED", `Providers unavailable: ${[...ctx.disabled].join(", ") || "none enabled"}.`) };
    }
    const [pair] = await pickPairs(run.mode as DiscoveryMode, active, s, { limit: 1, runStartedAt: run.startedAt, exclude: skip });
    if (!pair) {
      await writeCtx(runId, ctx);
      run = await prisma.videoDiscoveryRun.findUniqueOrThrow({ where: { id: runId } });
      return { done: true, run: await finishRun(runId, resolveFinal(run, ctx), null) };
    }
    const res = await runPair(runId, pair, s, ctx);
    if (res === null) skip.push(`${pair.placeId}:${pair.platform}`);
    else processed++;
  }

  await writeCtx(runId, ctx);
  run = await prisma.videoDiscoveryRun.findUniqueOrThrow({ where: { id: runId } });
  if (run.status !== "RUNNING") return { done: true, run: toSnapshot(run) };
  return { done: false, run: toSnapshot(run) };
}

// ---------------------------------------------------------------------------
// Retry one place (recorded as its own short run)
// ---------------------------------------------------------------------------

export async function retryPlace(placeId: string, platforms: VideoPlatform[] | undefined, by: string): Promise<{ ok: boolean; message: string }> {
  const s = await getSettings();
  const place = await prisma.place.findFirst({
    where: { id: placeId, status: "PUBLISHED" },
    select: { id: true, name: true, slug: true, category: true, city: { select: { name: true } }, country: { select: { name: true } } },
  });
  if (!place) return { ok: false, message: "Place not found or not published." };

  const scope = (platforms?.length ? platforms : s.enabledPlatforms).filter((p) => s.enabledPlatforms.includes(p));
  const ctx: RunCtx = { disabled: new Set(), errors: {} };
  const active = activePlatforms(scope, s, ctx.disabled);
  if (active.length === 0) return { ok: false, message: "No enabled provider for the selected platforms." };

  let run: VideoDiscoveryRun;
  try {
    run = await createRunWithLocks("PLACE_RETRY", active, by, active.length, `Retry ${place.name.slice(0, 40)}`);
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return { ok: false, message: "A discovery run is using these platforms. Try again when it finishes." };
    throw e;
  }

  let linked = 0;
  try {
    for (const platform of active) {
      const [st, count] = await Promise.all([
        prisma.videoDiscoveryState.findUnique({ where: { placeId_platform: { placeId, platform } }, select: { attempts: true } }),
        prisma.placeVideoLink.count({ where: { placeId, video: { platform, status: "ACTIVE" } } }),
      ]);
      if (count >= s.targetPerPlatform) continue;
      const pair: Pair = {
        placeId, platform, name: place.name, slug: place.slug, category: place.category,
        cityName: place.city?.name ?? null, countryName: place.country.name, attempts: st?.attempts ?? 0, count,
      };
      const r = await runPair(run.id, pair, s, ctx);
      if (r) linked += r.linked;
    }
  } finally {
    await writeCtx(run.id, ctx);
    const fresh = await prisma.videoDiscoveryRun.findUniqueOrThrow({ where: { id: run.id } });
    await finishRun(run.id, resolveFinal(fresh, ctx), null);
  }
  return { ok: true, message: linked > 0 ? `Linked ${linked} new video${linked === 1 ? "" : "s"}.` : "No new relevant videos found." };
}