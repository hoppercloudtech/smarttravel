import { Prisma } from "@prisma/client";
import type { CountryIngestionRun, CountryPlaceCandidate } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { toSlug } from "@/lib/utils";
import { OSM_SOURCE } from "./config";
import { evaluateMatch, type Existing, type MatchResult } from "./dedup";
import type { PlaceData } from "./osmTags";

type Db = Prisma.TransactionClient;

export async function writeAudit(
  db: Db,
  a: { action: string; placeId?: string | null; runId?: string | null; provider?: string; externalId?: string; detail?: unknown; actor?: string | null }
) {
  await db.placeAuditLog.create({
    data: {
      action: a.action,
      placeId: a.placeId ?? null,
      runId: a.runId ?? null,
      provider: a.provider,
      externalId: a.externalId,
      detail: (a.detail ?? undefined) as Prisma.InputJsonValue | undefined,
      actor: a.actor ?? null,
    },
  });
}

// ---- field cleaning (never fabricate: invalid values are dropped, not repaired) ----
export function cleanWebsite(w?: string | null): string | undefined {
  let u = (w ?? "").trim();
  if (!u) return undefined;
  if (!/^https?:\/\//i.test(u)) u = `https://${u}`;
  try {
    const url = new URL(u);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    if (url.username || url.password || !url.hostname.includes(".")) return undefined;
    return url.toString().slice(0, 300);
  } catch {
    return undefined;
  }
}
export function cleanEmail(e?: string | null): string | undefined {
  const v = (e ?? "").trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) && v.length <= 120 ? v : undefined;
}
export function cleanPhone(p?: string | null): string | undefined {
  const v = (p ?? "").trim();
  return v.replace(/\D/g, "").length >= 6 && v.length <= 40 ? v : undefined;
}
const blank = (v?: string | null) => !v || !v.trim();

export async function resolveCountryId(run: CountryIngestionRun): Promise<string> {
  if (run.countryId) return run.countryId;
  const names = ((run.countryNames as string[] | null) ?? []).concat(run.countryName);
  const slugs = [...new Set(names.map(toSlug).filter(Boolean))];
  let country = await prisma.country.findFirst({ where: { slug: { in: slugs } } });
  if (!country) {
    country = await prisma.country.upsert({
      where: { slug: toSlug(run.countryName) },
      update: {},
      create: { name: run.countryName, slug: toSlug(run.countryName) },
    });
  }
  await prisma.countryIngestionRun.update({ where: { id: run.id }, data: { countryId: country.id } });
  return country.id;
}

export async function ensureCity(countryId: string, name?: string | null, lat?: number | null, lon?: number | null) {
  if (!name) return null;
  const slug = toSlug(name);
  if (!slug) return null;
  const city = await prisma.city.upsert({
    where: { countryId_slug: { countryId, slug } },
    update: {},
    create: { name, slug, countryId, latitude: lat ?? null, longitude: lon ?? null },
  });
  return city.id;
}

async function pickSlug(name: string, attempt: number): Promise<string> {
  const base = toSlug(name) || "place";
  const rand = attempt > 0 ? `-${Math.random().toString(36).slice(2, 6)}` : "";
  let n = 1;
  for (;;) {
    const slug = (n === 1 ? base : `${base}-${n}`) + rand;
    if (!(await prisma.place.findUnique({ where: { slug }, select: { id: true } }))) return slug;
    n++;
  }
}

// Margin of 0.01° keeps lock cells overlapping for any two places within the 2 km dedup radius.
function cellKeys(lat: number, lon: number): number[] {
  const set = new Set<number>();
  for (const a of [-0.01, 0.01]) for (const b of [-0.01, 0.01]) {
    set.add((Math.floor((lat + a) * 20) + 2000) * 10000 + (Math.floor((lon + b) * 20) + 4000));
  }
  return [...set].sort((x, y) => x - y); // sorted lock order avoids deadlocks
}

export type CreateResult =
  | { kind: "created"; placeId: string }
  | { kind: "matched"; placeId: string; tier: number; reason: string }
  | { kind: "review"; match: MatchResult };

/**
 * The ONLY place this engine inserts into `places`. Spatially locked + re-checked inside the
 * transaction, so two concurrent runs (or this engine vs. a just-finished old batch) can't both create the same place.
 */
export async function createPlaceLocked(
  run: CountryIngestionRun,
  cand: CountryPlaceCandidate,
  countryId: string,
  opts: { force?: boolean; actor?: string | null } = {}
): Promise<CreateResult> {
  const data = cand.data as unknown as PlaceData;
  const cityId = await ensureCity(countryId, cand.cityName, cand.cityLat, cand.cityLon);
  const keys = cellKeys(cand.latitude, cand.longitude);

  for (let attempt = 0; attempt < 5; attempt++) {
    const slug = await pickSlug(cand.name, attempt);
    try {
      return await prisma.$transaction(
        async (tx) => {
          for (const k of keys) await tx.$executeRaw`SELECT pg_advisory_xact_lock(${k}::bigint)`;

          const ident = await tx.placeSourceIdentity.findUnique({
            where: { provider_externalId: { provider: cand.provider, externalId: cand.externalId } },
          });
          if (ident && (await tx.place.findUnique({ where: { id: ident.placeId }, select: { id: true } }))) {
            return { kind: "matched", placeId: ident.placeId, tier: 1, reason: "same_source_id" } as CreateResult;
          }
          const legacy = await tx.place.findFirst({ where: { sourceRef: cand.externalId }, select: { id: true } });
          if (legacy) return { kind: "matched", placeId: legacy.id, tier: 1, reason: "same_source_ref" } as CreateResult;

          if (!opts.force) {
            const near = await tx.place.findMany({
              where: {
                latitude: { gte: cand.latitude - 0.02, lte: cand.latitude + 0.02 },
                longitude: { gte: cand.longitude - 0.02, lte: cand.longitude + 0.02 },
              },
              select: { id: true, name: true, category: true, latitude: true, longitude: true, phone: true, website: true },
            });
            const sep = await tx.placeDedupReview.findMany({
              where: { provider: cand.provider, externalId: cand.externalId, status: "SEPARATE" },
              select: { placeId: true },
            });
            const skip = new Set(sep.map((s) => s.placeId));
            const m = evaluateMatch(
              { name: cand.name, category: cand.category, latitude: cand.latitude, longitude: cand.longitude, phone: data.phone, website: data.website },
              near.filter((p) => !skip.has(p.id)) as Existing[]
            );
            if (m && m.tier <= 3) return { kind: "matched", placeId: m.place.id, tier: m.tier, reason: m.reason } as CreateResult;
            if (m) return { kind: "review", match: m } as CreateResult;
          }

          const place = await tx.place.create({
            data: {
              name: cand.name,
              slug,
              category: cand.category,
              status: "DRAFT",
              countryId,
              cityId,
              district: (cand.districtName ?? data.district) || null,
              address: data.address || null,
              latitude: cand.latitude,
              longitude: cand.longitude,
              website: cleanWebsite(data.website) ?? null,
              phone: cleanPhone(data.phone) ?? null,
              email: cleanEmail(data.email) ?? null,
              amenities: (data.amenities ?? []) as Prisma.InputJsonValue,
              description: data.description || null,
              source: OSM_SOURCE,
              sourceRef: cand.externalId, // same format the old engine uses
              coordinatesSource: "osm",
            },
          });
          await tx.placeSourceIdentity.create({
            data: { placeId: place.id, provider: cand.provider, externalId: cand.externalId, runId: run.id },
          });
          await tx.countryPlaceMeta.create({
            data: {
              placeId: place.id,
              runId: run.id,
              provider: cand.provider,
              externalId: cand.externalId,
              geoConfidence: cand.geoConfidence,
              autoPublish: run.autoPublish,
              wikimediaCommons: data.wikimediaCommons ?? null,
              wikidata: data.wikidata ?? null,
            },
          });
          await writeAudit(tx, {
            action: "CREATE", placeId: place.id, runId: run.id, provider: cand.provider, externalId: cand.externalId,
            actor: opts.actor, detail: { category: cand.category, geoConfidence: cand.geoConfidence },
          });
          return { kind: "created", placeId: place.id } as CreateResult;
        },
        { timeout: 20_000, maxWait: 10_000 }
      );
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") continue; // slug/identity race: retry
      throw e;
    }
  }
  throw new Error("CREATE_RETRY_EXHAUSTED");
}

/** Fill-blank enrichment only: never overwrites existing values, never changes status. Returns the changed fields. */
export async function enrichPlace(
  placeId: string,
  cand: { data: unknown; latitude: number; longitude: number },
  ctx: { runId?: string | null; actor?: string | null; provider?: string; externalId?: string }
): Promise<string[]> {
  const p = await prisma.place.findUnique({ where: { id: placeId } });
  if (!p) return [];
  const d = cand.data as PlaceData;
  const upd: Prisma.PlaceUncheckedUpdateInput = {};
  const changed: string[] = [];
  const put = <K extends keyof Prisma.PlaceUncheckedUpdateInput>(k: K, v: Prisma.PlaceUncheckedUpdateInput[K]) => {
    upd[k] = v;
    changed.push(String(k));
  };

  if (blank(p.address) && d.address) put("address", d.address);
  if (blank(p.district) && d.district) put("district", d.district);
  const web = cleanWebsite(d.website); if (blank(p.website) && web) put("website", web);
  const ph = cleanPhone(d.phone); if (blank(p.phone) && ph) put("phone", ph);
  const em = cleanEmail(d.email); if (blank(p.email) && em) put("email", em);
  if (blank(p.description) && d.description) put("description", d.description);
  const noAmen = p.amenities == null || (Array.isArray(p.amenities) && p.amenities.length === 0);
  if (noAmen && d.amenities?.length) put("amenities", d.amenities as Prisma.InputJsonValue);
  if (p.latitude == null || p.longitude == null) {
    put("latitude", cand.latitude);
    put("longitude", cand.longitude);
    if (!p.coordinatesSource) put("coordinatesSource", "osm");
  }
  if (changed.length === 0) return [];

  await prisma.place.update({ where: { id: placeId }, data: upd });
  await writeAudit(prisma, { action: "ENRICH", placeId, runId: ctx.runId, provider: ctx.provider, externalId: ctx.externalId, actor: ctx.actor, detail: { filled: changed } });
  return changed;
}

/** Records this provider's ID on an existing place and enriches blanks. */
export async function linkAndEnrich(
  placeId: string,
  cand: CountryPlaceCandidate,
  ctx: { runId: string; actor?: string | null; tier: number; reason: string }
) {
  const existing = await prisma.placeSourceIdentity.findUnique({
    where: { provider_externalId: { provider: cand.provider, externalId: cand.externalId } },
  });
  if (!existing) {
    await prisma.placeSourceIdentity.create({
      data: { placeId, provider: cand.provider, externalId: cand.externalId, runId: ctx.runId },
    });
    await writeAudit(prisma, {
      action: "MATCH", placeId, runId: ctx.runId, provider: cand.provider, externalId: cand.externalId, actor: ctx.actor,
      detail: { tier: ctx.tier, reason: ctx.reason },
    });
  }
  await enrichPlace(placeId, cand, { runId: ctx.runId, actor: ctx.actor, provider: cand.provider, externalId: cand.externalId });
}