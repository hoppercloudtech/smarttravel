import type { CountryPlaceMeta } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { uploadImageFromUrl } from "@/lib/cloudinary";
import {
  DAILY_QUOTA_BUDGET, SEARCH_COST, claimPlace, isFatalYouTubeError, markSearchFailed, quotaRemaining,
  releaseLock as releaseVideoLock, searchAndSaveVideos,
} from "@/lib/youtube";
import { CW, userAgent } from "./config";
import { normalizeName } from "./dedup";
import { haversineM } from "./geometry";
import { imageLooksUsable, licenseOk, nameEvidence } from "./rules";
import { releaseLock, takeLock, waitForSlot } from "./throttle";
import { writeAudit } from "./persist";

const COMMONS = "https://commons.wikimedia.org/w/api.php";
const WIKIDATA = "https://www.wikidata.org/w/api.php";
const day = 86_400_000;

async function jget(base: string, params: Record<string, string>): Promise<any> {
  const slot = await waitForSlot("commons", CW.commonsGapMs, 50_000, 8000);
  if (!slot.ok) throw new Error("COMMONS_THROTTLED");
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 15_000);
  try {
    const res = await fetch(`${base}?${new URLSearchParams({ ...params, format: "json", origin: "*" })}`, {
      headers: { "User-Agent": userAgent() }, signal: ctrl.signal, cache: "no-store",
    });
    if (!res.ok) throw new Error(`COMMONS_${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

const strip = (v?: string) => (v ? v.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() : "");

type Found = {
  title: string; thumbUrl: string; descUrl: string; licenseSlug: string; artist: string;
  hay: string; lat: number | null; lon: number | null;
};

async function fileInfos(titles: string[]): Promise<Found[]> {
  if (titles.length === 0) return [];
  const data = await jget(COMMONS, {
    action: "query", titles: titles.slice(0, 20).join("|"), prop: "imageinfo|coordinates|categories",
    iiprop: "url|extmetadata|size|mime", iiurlwidth: "1600", cllimit: "max",
  });
  const out: Found[] = [];
  for (const pg of Object.values(data?.query?.pages ?? {}) as any[]) {
    const ii = pg.imageinfo?.[0];
    if (!ii) continue;
    const em = ii.extmetadata ?? {};
    // Cloudinary fetches this URL server-side: only ever accept Wikimedia's own image host.
    if (!/^https:\/\/upload\.wikimedia\.org\//.test(String(ii.thumburl ?? ii.url ?? ""))) continue;
    const licenseSlug = licenseOk(em.LicenseShortName?.value, em.NonFree?.value);
    if (!licenseSlug) continue;
    const cats: string[] = (pg.categories ?? []).map((c: any) => String(c.title));
    if (!imageLooksUsable({ title: pg.title, mime: ii.mime ?? "", width: ii.width ?? 0, categories: cats })) continue;
    out.push({
      title: pg.title,
      thumbUrl: ii.thumburl ?? ii.url,
      descUrl: ii.descriptionurl,
      licenseSlug,
      artist: strip(em.Artist?.value),
      hay: `${pg.title} ${strip(em.ImageDescription?.value)} ${strip(em.ObjectName?.value)} ${cats.join(" ")}`,
      lat: pg.coordinates?.[0]?.lat ?? null,
      lon: pg.coordinates?.[0]?.lon ?? null,
    });
  }
  return out;
}

type Subject = { name: string; lat: number | null; lon: number | null; city: string | null; district: string | null };

/** Tier A: OSM itself links the file/Wikidata. B: geotag <=100 m AND name in the file text. C: name search AND (geotag <=3 km OR locality in text). */
async function findImage(s: Subject, meta: CountryPlaceMeta): Promise<{ f: Found; tier: "A" | "B" | "C" } | null> {
  // A
  const titles: string[] = [];
  const wc = meta.wikimediaCommons?.trim();
  if (wc?.startsWith("File:")) titles.push(wc);
  else if (wc?.startsWith("Category:")) {
    const d = await jget(COMMONS, { action: "query", list: "categorymembers", cmtitle: wc, cmtype: "file", cmlimit: "8" });
    titles.push(...(d?.query?.categorymembers ?? []).map((m: any) => m.title));
  }
  if (meta.wikidata && /^Q\d+$/.test(meta.wikidata)) {
    const d = await jget(WIKIDATA, { action: "wbgetclaims", entity: meta.wikidata, property: "P18" });
    for (const c of d?.claims?.P18 ?? []) {
      const v = c?.mainsnak?.datavalue?.value;
      if (typeof v === "string") titles.push(`File:${v}`);
    }
  }
  if (titles.length) {
    const f = (await fileInfos(titles))[0];
    if (f) return { f, tier: "A" };
  }
  // B
  if (s.lat != null && s.lon != null) {
    const g = await jget(COMMONS, { action: "query", list: "geosearch", gscoord: `${s.lat}|${s.lon}`, gsradius: "100", gsnamespace: "6", gslimit: "10" });
    const infos = await fileInfos((g?.query?.geosearch ?? []).map((r: any) => r.title));
    const f = infos.find((i) => nameEvidence(s.name, i.hay));
    if (f) return { f, tier: "B" };
  }
  // C
  const q = [s.name, s.city].filter(Boolean).join(" ");
  const r = await jget(COMMONS, { action: "query", list: "search", srsearch: q, srnamespace: "6", srlimit: "8" });
  const infos = await fileInfos((r?.query?.search ?? []).map((x: any) => x.title));
  const locs = [s.city, s.district].filter(Boolean).map((l) => normalizeName(l!));
  const f = infos.find((i) => {
    if (!nameEvidence(s.name, i.hay)) return false;
    const near = s.lat != null && s.lon != null && i.lat != null && i.lon != null && haversineM(s.lat, s.lon, i.lat, i.lon) <= 3000;
    const hay = normalizeName(i.hay);
    return near || locs.some((l) => l && hay.includes(l));
  });
  return f ? { f, tier: "C" } : null;
}

async function youtubeAllowed(): Promise<boolean> {
  const left = await quotaRemaining();
  if (left - SEARCH_COST < CW.youtubeReserve) return false;
  const cap = Math.floor((DAILY_QUOTA_BUDGET * CW.youtubeShare) / SEARCH_COST);
  const used = await prisma.countryPlaceMeta.count({ where: { videoSearchedAt: { gte: new Date(Date.now() - day) } } });
  return used < cap;
}

const MISS_DELAYS_DAYS = [1, 7, 30];
async function recordMiss(meta: CountryPlaceMeta) {
  const attempts = meta.mediaAttempts + 1;
  const exhausted = attempts > MISS_DELAYS_DAYS.length;
  await prisma.countryPlaceMeta.update({
    where: { id: meta.id },
    data: {
      mediaAttempts: attempts,
      mediaStatus: exhausted ? "NONE_FOUND" : "RETRY",
      nextMediaAt: new Date(Date.now() + (exhausted ? 90 : MISS_DELAYS_DAYS[attempts - 1]) * day),
    },
  });
}

/** Finds + verifies media for DRAFT places created by this engine. Publishing is a separate step (publish.ts). */
export async function processMediaLane(deadline: number, notes: string[]) {
  if (!(await takeLock("media-lane", 120_000))) { notes.push("media_lane_busy"); return; }
  try {
    const metas = await prisma.countryPlaceMeta.findMany({
      where: { mediaStatus: { in: ["PENDING", "RETRY", "NONE_FOUND"] }, nextMediaAt: { lte: new Date() } },
      orderBy: { nextMediaAt: "asc" },
      take: CW.mediaPerTick,
    });
    let youtubeStopped = false;

    for (const meta of metas) {
      if (Date.now() > deadline - 6000) break;
      const place = await prisma.place.findUnique({
        where: { id: meta.placeId },
        select: {
          id: true, name: true, slug: true, category: true, status: true, latitude: true, longitude: true, district: true,
          videoSearchAttempts: true, city: { select: { name: true } }, country: { select: { name: true } },
          _count: { select: { media: true, videos: true } },
        },
      });
      if (!place) { await prisma.countryPlaceMeta.delete({ where: { id: meta.id } }).catch(() => {}); continue; }
      if (place.status !== "DRAFT") { await prisma.countryPlaceMeta.update({ where: { id: meta.id }, data: { mediaStatus: "SKIPPED" } }); continue; }

      const verified = (status: string, source: string) =>
        prisma.countryPlaceMeta.update({ where: { id: meta.id }, data: { mediaStatus: status, mediaSource: source, mediaVerifiedAt: new Date() } });

      if (place._count.media > 0) { await verified("VERIFIED_IMAGE", "existing"); continue; }
      if (place._count.videos > 0) { await verified("VERIFIED_VIDEO", "existing"); continue; }

      try {
        // 1) images (skipped if checked in the last 7 days)
        const imageFresh = meta.imageCheckedAt && Date.now() - meta.imageCheckedAt.getTime() < 7 * day;
        if (!imageFresh) {
          const hit = await findImage(
            { name: place.name, lat: place.latitude, lon: place.longitude, city: place.city?.name ?? null, district: place.district },
            meta
          );
          await prisma.countryPlaceMeta.update({ where: { id: meta.id }, data: { imageCheckedAt: new Date() } });
          if (hit) {
            const up = await uploadImageFromUrl(hit.f.thumbUrl, place.slug);
            await prisma.placeMedia.create({
              data: {
                placeId: place.id, cloudinaryId: up.cloudinaryId, url: up.url, width: up.width, height: up.height,
                altText: place.name, order: 0, isHero: true,
                license: `wikimedia-${hit.f.licenseSlug}`, // "wikimedia-" prefix makes the existing photo carousel show credit
                sourceUrl: hit.f.descUrl,
              },
            });
            await prisma.place.update({ where: { id: place.id }, data: { imageStatus: "COMPLETE" } });
            await verified("VERIFIED_IMAGE", `commons-tier-${hit.tier}`);
            await writeAudit(prisma, {
              action: "MEDIA", placeId: place.id, runId: meta.runId,
              detail: { type: "image", tier: hit.tier, file: hit.f.descUrl, license: hit.f.licenseSlug, author: hit.f.artist || null },
            });
            continue;
          }
        }

        // 2) video (existing pipeline; shared quota, capped share, reserve left for the old pipeline)
        if (youtubeStopped || !(await youtubeAllowed())) {
          await prisma.countryPlaceMeta.update({ where: { id: meta.id }, data: { mediaStatus: "RETRY", nextMediaAt: new Date(Date.now() + 6 * 3600_000) } });
          continue;
        }
        if (!(await claimPlace(place.id))) continue;
        await prisma.countryPlaceMeta.update({ where: { id: meta.id }, data: { videoSearchedAt: new Date() } });
        try {
          const out = await searchAndSaveVideos({
            id: place.id, name: place.name, slug: place.slug, category: place.category,
            cityName: place.city?.name ?? null, countryName: place.country.name, videoCount: 0, attempts: place.videoSearchAttempts,
          });
          if (out.total > 0) {
            await verified("VERIFIED_VIDEO", "youtube");
            await writeAudit(prisma, { action: "MEDIA", placeId: place.id, runId: meta.runId, detail: { type: "video", count: out.total } });
          } else {
            await recordMiss(meta);
          }
        } catch (e) {
          if (isFatalYouTubeError(e)) { await releaseVideoLock(place.id); youtubeStopped = true; notes.push("youtube_stopped"); }
          else await markSearchFailed(place.id, 0);
        }
      } catch (e) {
        // Commons / Cloudinary hiccup: retry with exponential backoff, give up after 8 attempts.
        console.error("[CW media]", e instanceof Error ? e.message.slice(0, 120) : "error");
        const attempts = meta.mediaAttempts + 1;
        const giveUp = attempts >= 8;
        const delayMs = giveUp ? 30 * day : Math.min(7 * day, 6 * 3600_000 * 2 ** (attempts - 1)); // 6h, 12h, 24h … capped at 7 days
        await prisma.countryPlaceMeta.update({
          where: { id: meta.id },
          data: { mediaAttempts: attempts, mediaStatus: giveUp ? "NONE_FOUND" : "RETRY", nextMediaAt: new Date(Date.now() + delayMs) },
        });
      }
    }
  } finally {
    await releaseLock("media-lane");
  }
}