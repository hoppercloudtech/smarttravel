import { Prisma } from "@prisma/client";
import { revalidateTag } from "next/cache";
import { prisma } from "@/lib/prisma";
import type { Candidate } from "@/lib/videoDiscovery/types";

export function bustFeedCache() {
  try { revalidateTag("video-feed"); } catch { /* not in a Next request context (scripts) */ }
}

/** Creates the library record if new (race-safe), links it to the place, respects takedowns. */
export async function storeCandidate(placeId: string, c: Candidate): Promise<{ linked: boolean; created: boolean }> {
  let created = false;
  let video = await prisma.libraryVideo.findUnique({
    where: { platform_externalId: { platform: c.platform, externalId: c.externalId } },
    select: { id: true, status: true },
  });
  if (video && (video.status === "HIDDEN" || video.status === "REMOVED")) return { linked: false, created: false };

  if (!video) {
    try {
      video = await prisma.libraryVideo.create({
        data: {
          platform: c.platform, externalId: c.externalId, format: c.format, sourceUrl: c.sourceUrl, embedUrl: c.embedUrl,
          title: c.title, description: c.description, thumbnailUrl: c.thumbnailUrl, durationSeconds: c.durationSeconds,
          publishedAt: c.publishedAt, discoveryProvider: c.provider, creatorHandle: c.creatorHandle, creatorName: c.creatorName,
          language: c.language, keywords: c.keywords, qualityScore: c.quality,
          engagement: c.engagement ?? undefined, verificationStatus: "UNVERIFIED",
          stat: { create: {} },
        },
        select: { id: true, status: true },
      });
      created = true;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        video = await prisma.libraryVideo.findUnique({
          where: { platform_externalId: { platform: c.platform, externalId: c.externalId } },
          select: { id: true, status: true },
        });
        if (!video || video.status === "HIDDEN" || video.status === "REMOVED") return { linked: false, created: false };
      } else throw e;
    }
  }
  const res = await prisma.placeVideoLink.createMany({
    data: [{ placeId, videoId: video.id, relevanceScore: c.relevance }],
    skipDuplicates: true,
  });
  return { linked: res.count === 1, created };
}

type LegacyRow = { placeId: string; videoId: string; title: string; channelTitle: string | null; thumbnailUrl: string; fetchedAt: Date };

async function mirrorLegacy(row: LegacyRow): Promise<{ linked: boolean; created: boolean }> {
  if (!/^[\w-]{11}$/.test(row.videoId)) return { linked: false, created: false };
  const key = { platform_externalId: { platform: "YOUTUBE" as const, externalId: row.videoId } };
  let video = await prisma.libraryVideo.findUnique({ where: key, select: { id: true, status: true } });
  let created = false;
  if (!video) {
    try {
      video = await prisma.libraryVideo.create({
        data: {
          platform: "YOUTUBE", externalId: row.videoId,
          format: "LONG", // unknown until verified; the verification job corrects it from platform metadata
          sourceUrl: `https://www.youtube.com/watch?v=${row.videoId}`,
          embedUrl: `https://www.youtube-nocookie.com/embed/${row.videoId}`,
          title: row.title.slice(0, 150), thumbnailUrl: row.thumbnailUrl, creatorName: row.channelTitle?.slice(0, 100) ?? null,
          discoveryProvider: "YOUTUBE_DATA_API", discoveredAt: row.fetchedAt, qualityScore: 0.3,
          verificationStatus: "UNVERIFIED", stat: { create: {} },
        },
        select: { id: true, status: true },
      });
      created = true;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        video = await prisma.libraryVideo.findUnique({ where: key, select: { id: true, status: true } });
      } else throw e;
    }
  }
  if (!video || video.status === "HIDDEN" || video.status === "REMOVED") return { linked: false, created };
  const res = await prisma.placeVideoLink.createMany({
    data: [{ placeId: row.placeId, videoId: video.id, relevanceScore: 2.5 }], skipDuplicates: true,
  });
  return { linked: res.count === 1, created };
}

/** Mirrors the legacy PlaceVideo rows of one place into the library (idempotent, additive). */
export async function syncLegacyForPlace(placeId: string): Promise<{ linked: number; created: number }> {
  const rows = await prisma.placeVideo.findMany({ where: { placeId } });
  let linked = 0, created = 0;
  for (const r of rows) {
    const o = await mirrorLegacy(r);
    if (o.linked) linked++;
    if (o.created) created++;
  }
  if (linked || created) bustFeedCache();
  return { linked, created };
}

/** Backfill/maintenance: walks PlaceVideo in id order. Pass the returned lastId to continue. */
export async function syncLegacyBatch(afterId: string | null, take = 300): Promise<{ count: number; lastId: string | null; created: number }> {
  const rows = await prisma.placeVideo.findMany({ orderBy: { id: "asc" }, take, ...(afterId ? { cursor: { id: afterId }, skip: 1 } : {}) });
  let created = 0;
  for (const r of rows) if ((await mirrorLegacy(r)).created) created++;
  return { count: rows.length, lastId: rows.length ? rows[rows.length - 1].id : null, created };
}