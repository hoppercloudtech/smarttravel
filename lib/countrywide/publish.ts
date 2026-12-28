import { revalidatePath } from "next/cache";
import type { PlaceCategory } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { generateAndStoreSummary } from "@/lib/ai";
import { CATEGORY_CONFIG } from "@/lib/categories";
import { CW } from "./config";
import { publishGate } from "./rules";
import { writeAudit } from "./persist";

const revalidate = (category: PlaceCategory, slug: string) => {
  try { revalidatePath(`/${CATEGORY_CONFIG[category].slug}/${slug}`); } catch { /* refreshes on its normal cycle */ }
};

/** Publishes DRAFT places whose media is verified. Only touches places this engine created; never downgrades anything. */
export async function publishLane(notes: string[]) {
  const startOfDay = new Date();
  startOfDay.setUTCHours(0, 0, 0, 0);
  const publishedToday = await prisma.countryPlaceMeta.count({ where: { publishedAt: { gte: startOfDay } } });
  let budget = Math.min(CW.publishPerTick, CW.publishDailyCap - publishedToday);
  if (budget <= 0) { notes.push("publish_daily_cap_reached"); return; }

  const metas = await prisma.countryPlaceMeta.findMany({
    where: { autoPublish: true, publishedAt: null, flaggedAt: null, mediaStatus: { in: ["VERIFIED_IMAGE", "VERIFIED_VIDEO"] } },
    orderBy: { mediaVerifiedAt: "asc" },
    take: budget,
  });

  for (const meta of metas) {
    const p = await prisma.place.findUnique({
      where: { id: meta.placeId },
      select: {
        id: true, name: true, slug: true, category: true, status: true, countryId: true, latitude: true, longitude: true,
        address: true, website: true, description: true, amenities: true,
        _count: { select: { media: true, videos: true } },
      },
    });
    if (!p) continue;

    const gate = publishGate({
      status: p.status, name: p.name, category: p.category, geoConfidence: meta.geoConfidence, latitude: p.latitude,
      longitude: p.longitude, countryId: p.countryId, address: p.address, mediaCount: p._count.media, videoCount: p._count.videos,
    });
    if (!gate.ok) {
      await writeAudit(prisma, { action: "PUBLISH_BLOCKED", placeId: p.id, runId: meta.runId, detail: { reason: gate.reason } });
      await prisma.countryPlaceMeta.update({
        where: { id: meta.id },
        data: gate.reason === "no_verified_media"
          ? { mediaStatus: "RETRY", nextMediaAt: new Date() } // media vanished: search again
          : { flaggedAt: new Date() },                          // needs a human; stops being retried every tick
      });
      continue;
    }

    const done = await prisma.place.updateMany({ where: { id: p.id, status: "DRAFT" }, data: { status: "PUBLISHED" } });
    if (done.count !== 1) continue;
    await prisma.countryPlaceMeta.update({ where: { id: meta.id }, data: { publishedAt: new Date() } });
    await writeAudit(prisma, { action: "PUBLISH", placeId: p.id, runId: meta.runId, detail: { media: p._count.media, videos: p._count.videos } });
    budget--;

    // AI summary only when there are real facts to write from (avoids filler for name+coordinates-only places).
    const hasFacts = !!(p.address || p.website || p.description || (Array.isArray(p.amenities) && p.amenities.length > 0));
    if (hasFacts) {
      try {
        const out = await generateAndStoreSummary(p.id, "ingestion");
        if (out.content.startsWith("Unable to generate")) {
          await prisma.aISummary.updateMany({ where: { placeId: p.id, isCurrent: true }, data: { isCurrent: false } });
        }
      } catch { /* the place stays published without a summary */ }
    }
    revalidate(p.category, p.slug);
  }
}

/** Places this engine published that later lost ALL media (e.g. dead videos removed) go to NEEDS_REVIEW instead of showing a bare page. */
export async function sweepBrokenMedia(limit = 25) {
  const rows = await prisma.$queryRaw<{ placeId: string }[]>`
    SELECT m."placeId" FROM cw_place_meta m
    JOIN places p ON p.id = m."placeId"
    WHERE m."publishedAt" IS NOT NULL AND m."flaggedAt" IS NULL AND p.status = 'PUBLISHED'
      AND NOT EXISTS (SELECT 1 FROM place_media x WHERE x."placeId" = p.id)
      AND NOT EXISTS (SELECT 1 FROM place_videos v WHERE v."placeId" = p.id)
    LIMIT ${limit}`;
  for (const r of rows) {
    const p = await prisma.place.update({ where: { id: r.placeId }, data: { status: "NEEDS_REVIEW" }, select: { category: true, slug: true } });
    await prisma.countryPlaceMeta.update({ where: { placeId: r.placeId }, data: { flaggedAt: new Date(), mediaStatus: "RETRY", nextMediaAt: new Date() } });
    await writeAudit(prisma, { action: "FLAG_REVIEW", placeId: r.placeId, detail: { reason: "all_media_unavailable" } });
    revalidate(p.category, p.slug);
  }
}