import { prisma } from "@/lib/prisma";
import type { AdminPathItem } from "./tiles";

export async function getProgress(runId: string) {
  const [tasks, staged] = await Promise.all([
    prisma.countryGeoTask.groupBy({ by: ["status"], where: { runId }, _count: true }),
    prisma.countryPlaceCandidate.count({ where: { runId, outcome: "STAGED" } }),
  ]);
  const c = (s: string) => tasks.find((t) => t.status === s)?._count ?? 0;
  const total = tasks.reduce((a, t) => a + (t.status === "SPLIT" ? 0 : t._count), 0);
  return { done: c("DONE"), failed: c("FAILED"), total, staged };
}

export async function getRunStats(runId: string) {
  const [tasks, outcomes, byCat, metaStatus, published, metaTotal, dup, pendingReviews] = await Promise.all([
    prisma.countryGeoTask.groupBy({ by: ["status"], where: { runId }, _count: true }),
    prisma.countryPlaceCandidate.groupBy({ by: ["outcome"], where: { runId }, _count: true }),
    prisma.countryPlaceCandidate.groupBy({ by: ["category", "outcome"], where: { runId }, _count: true }),
    prisma.countryPlaceMeta.groupBy({ by: ["mediaStatus"], where: { runId }, _count: true }),
    prisma.countryPlaceMeta.count({ where: { runId, publishedAt: { not: null } } }),
    prisma.countryPlaceMeta.count({ where: { runId } }),
    prisma.countryGeoTask.aggregate({ where: { runId }, _sum: { duplicateCount: true, outsideCount: true } }),
    prisma.placeDedupReview.count({ where: { runId, status: "PENDING" } }),
  ]);
  const t = (s: string) => tasks.find((x) => x.status === s)?._count ?? 0;
  const o = (s: string) => outcomes.find((x) => x.outcome === s)?._count ?? 0;
  const m = (s: string[]) => metaStatus.filter((x) => s.includes(x.mediaStatus)).reduce((a, x) => a + x._count, 0);

  const areasTotal = tasks.reduce((a, x) => a + (x.status === "SPLIT" ? 0 : x._count), 0);
  const candidatesTotal = outcomes.reduce((a, x) => a + x._count, 0);
  const dupInRun = dup._sum.duplicateCount ?? 0;

  const cats = new Map<string, Record<string, number>>();
  for (const r of byCat) {
    const row = cats.get(r.category) ?? {};
    row[r.outcome] = r._count;
    cats.set(r.category, row);
  }

  return {
    areas: { total: areasTotal, processed: t("DONE"), remaining: t("PENDING") + t("PROCESSING"), failed: t("FAILED"), split: t("SPLIT") },
    candidates: {
      total: candidatesTotal,
      created: o("CREATED"), wouldCreate: o("WOULD_CREATE"),
      matched: o("MATCHED"), wouldMatch: o("WOULD_MATCH"),
      review: o("REVIEW"), wouldReview: o("WOULD_REVIEW"),
      rejected: o("REJECTED"), failed: o("FAILED"), staged: o("STAGED"),
      duplicatesPrevented: o("MATCHED") + o("WOULD_MATCH") + dupInRun,
      outsideBorder: dup._sum.outsideCount ?? 0,
    },
    places: {
      awaitingMedia: m(["PENDING", "RETRY"]),
      mediaVerified: m(["VERIFIED_IMAGE", "VERIFIED_VIDEO"]),
      noMediaFound: m(["NONE_FOUND"]),
      published,
      remainingDraft: metaTotal - published,
    },
    pendingReviews,
    byCategory: [...cats.entries()].map(([category, row]) => ({ category, row })),
  };
}

/** Places created by this run that still have no verified image/video. */
export async function getAwaitingMedia(runId: string) {
  const metas = await prisma.countryPlaceMeta.findMany({
    where: { runId, mediaStatus: { in: ["PENDING", "RETRY", "NONE_FOUND"] } },
    orderBy: { discoveredAt: "desc" },
    take: 20,
  });
  const places = await prisma.place.findMany({
    where: { id: { in: metas.map((x) => x.placeId) } },
    select: { id: true, name: true, status: true },
  });
  return metas.flatMap((x) => {
    const p = places.find((q) => q.id === x.placeId);
    return p ? [{ placeId: p.id, name: p.name, status: p.status, mediaStatus: x.mediaStatus, attempts: x.mediaAttempts, nextMediaAt: x.nextMediaAt }] : [];
  });
}

export type CoverageNode = { name: string; total: number; done: number; failed: number; children: CoverageNode[] };

export async function getCoverage(runId: string): Promise<CoverageNode[]> {
  const tasks = await prisma.countryGeoTask.findMany({ where: { runId, status: { not: "SPLIT" } }, select: { status: true, adminPath: true } });
  type N = { name: string; total: number; done: number; failed: number; kids: Map<string, N> };
  const root = new Map<string, N>();
  for (const t of tasks) {
    const path = ((t.adminPath as AdminPathItem[] | null) ?? []).map((p) => p.name);
    let level = root;
    for (const name of path.length ? path : ["Unattributed (no admin data)"]) {
      let n = level.get(name);
      if (!n) { n = { name, total: 0, done: 0, failed: 0, kids: new Map() }; level.set(name, n); }
      n.total++;
      if (t.status === "DONE") n.done++;
      if (t.status === "FAILED") n.failed++;
      level = n.kids;
    }
  }
  const conv = (m: Map<string, N>): CoverageNode[] =>
    [...m.values()].sort((a, b) => a.name.localeCompare(b.name)).map((n) => ({ name: n.name, total: n.total, done: n.done, failed: n.failed, children: conv(n.kids) }));
  return conv(root);
}