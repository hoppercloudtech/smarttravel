import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { quotaUsedToday, DAILY_QUOTA_BUDGET } from "@/lib/youtube";
import { getSettings } from "@/lib/videoDiscovery/settings";
import { countPairs } from "@/lib/videoDiscovery/engine";
import { usageToday, utcDay } from "@/lib/videoDiscovery/usage";
import { getBalance } from "@/lib/videoDiscovery/providers/shortsintel";
import { ADMIN_MODES, type DiscoveryMode } from "@/lib/videoDiscovery/types";

export async function getDashboard() {
  const s = await getSettings();
  const cutoff = new Date(Date.now() - s.verifyEveryDays * 86_400_000);

  const [byPlatform, byFormat, byProvider, totalVideos, hist, pairStatus, needVerify, siToday, ytUsed, balance, week, eligibleArr] = await Promise.all([
    prisma.libraryVideo.groupBy({ by: ["platform"], where: { status: "ACTIVE" }, _count: true }),
    prisma.libraryVideo.groupBy({ by: ["format"], where: { status: "ACTIVE" }, _count: true }),
    prisma.libraryVideo.groupBy({ by: ["discoveryProvider"], where: { status: "ACTIVE" }, _count: true }),
    prisma.libraryVideo.count({ where: { status: "ACTIVE" } }),
    prisma.$queryRaw<{ total: number; zero: number; one: number; two: number; three_plus: number }[]>(Prisma.sql`
      WITH pc AS (
        SELECT p.id, COUNT(v.id)::int AS cnt FROM places p
        LEFT JOIN place_video_links l ON l."placeId" = p.id
        LEFT JOIN library_videos v ON v.id = l."videoId" AND v.status = 'ACTIVE'
        WHERE p.status = 'PUBLISHED' GROUP BY p.id)
      SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE cnt = 0)::int AS zero, COUNT(*) FILTER (WHERE cnt = 1)::int AS one,
             COUNT(*) FILTER (WHERE cnt = 2)::int AS two, COUNT(*) FILTER (WHERE cnt >= 3)::int AS three_plus FROM pc`),
    prisma.videoDiscoveryState.groupBy({ by: ["status"], _count: true }),
    prisma.libraryVideo.count({ where: { status: "ACTIVE", OR: [{ verificationStatus: "UNVERIFIED" }, { lastCheckedAt: { lt: cutoff } }] } }),
    usageToday("SHORTSINTEL"),
    quotaUsedToday(),
    getBalance(),
    prisma.providerUsageDay.findMany({ where: { day: { gte: utcDay(-6) } } }),
    Promise.all(ADMIN_MODES.map((m) => countPairs(m, s.enabledPlatforms, s))),
  ]);

  const count = <T extends { _count: number }>(rows: T[], pick: (r: T) => string, key: string) => rows.find((r) => pick(r) === key)?._count ?? 0;
  const st = (k: string) => count(pairStatus as { status: string; _count: number }[], (r) => r.status, k);
  const eligible = Object.fromEntries(ADMIN_MODES.map((m, i) => [m, eligibleArr[i]])) as Record<DiscoveryMode, number>;
  const h = hist[0] ?? { total: 0, zero: 0, one: 0, two: 0, three_plus: 0 };

  const weekFor = (p: string) => week.filter((w) => w.provider === p).reduce((a, w) => ({ calls: a.calls + w.calls, failures: a.failures + w.failures, units: a.units + w.units }), { calls: 0, failures: 0, units: 0 });

  return {
    settings: s, eligible, totalVideos, places: h,
    platform: { TIKTOK: count(byPlatform, (r) => r.platform, "TIKTOK"), INSTAGRAM: count(byPlatform, (r) => r.platform, "INSTAGRAM"), YOUTUBE: count(byPlatform, (r) => r.platform, "YOUTUBE") },
    format: { SHORT: count(byFormat, (r) => r.format, "SHORT"), LONG: count(byFormat, (r) => r.format, "LONG") },
    provider: { SHORTSINTEL: count(byProvider, (r) => r.discoveryProvider, "SHORTSINTEL"), YOUTUBE_DATA_API: count(byProvider, (r) => r.discoveryProvider, "YOUTUBE_DATA_API") },
    pairs: { pending: eligible.PENDING, found: st("FOUND"), unavailable: st("NONE_FOUND"), failed: st("FAILED") },
    needVerify,
    usage: {
      shortsIntel: { today: siToday, budget: s.shortsIntelDailyCredits, balance, week: weekFor("SHORTSINTEL") },
      youtube: { today: ytUsed, budget: DAILY_QUOTA_BUDGET, week: weekFor("YOUTUBE_DATA_API") },
    },
  };
}

export type PlaceTableFilter = "" | "zero" | "has" | "unavailable" | "failed";

export async function getPlaceTable(o: { q: string; filter: PlaceTableFilter; platform: string; page: number; pageSize: number }) {
  const and: Prisma.PlaceWhereInput[] = [{ status: "PUBLISHED" }];
  if (o.q) and.push({ OR: [{ name: { contains: o.q, mode: "insensitive" } }, { city: { name: { contains: o.q, mode: "insensitive" } } }, { country: { name: { contains: o.q, mode: "insensitive" } } }] });
  const plat = ["TIKTOK", "INSTAGRAM", "YOUTUBE"].includes(o.platform) ? (o.platform as "TIKTOK" | "INSTAGRAM" | "YOUTUBE") : null;
  const activeVideo: Prisma.LibraryVideoWhereInput = { status: "ACTIVE", ...(plat ? { platform: plat } : {}) };
  if (o.filter === "zero") and.push({ videoLinks: { none: { video: activeVideo } } });
  if (o.filter === "has") and.push({ videoLinks: { some: { video: activeVideo } } });
  if (o.filter === "unavailable") and.push({ videoDiscoveryStates: { some: { status: "NONE_FOUND", ...(plat ? { platform: plat } : {}) } } });
  if (o.filter === "failed") and.push({ videoDiscoveryStates: { some: { status: "FAILED", ...(plat ? { platform: plat } : {}) } } });
  const where: Prisma.PlaceWhereInput = { AND: and };

  const [total, rows] = await Promise.all([
    prisma.place.count({ where }),
    prisma.place.findMany({
      where, orderBy: { updatedAt: "desc" }, skip: (o.page - 1) * o.pageSize, take: o.pageSize,
      select: {
        id: true, name: true, city: { select: { name: true } }, country: { select: { name: true } },
        videoLinks: { where: { video: { status: "ACTIVE" } }, select: { video: { select: { platform: true, format: true } } } },
        videoDiscoveryStates: { select: { platform: true, status: true, lastSearchedAt: true, nextSearchAt: true } },
      },
    }),
  ]);
  return { total, rows };
}