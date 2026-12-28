import type { CountryGeoTask, CountryIngestionRun, CountryPlaceCandidate, Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { CW, PROVIDER_OSM } from "./config";
import { evaluateMatch, type Existing } from "./dedup";
import { haversineM, inCountry, type MultiPoly } from "./geometry";
import { safeError } from "./guards";
import type { ParsedPlace, PlaceData, Settlement } from "./osmTags";
import { createPlaceLocked, linkAndEnrich, resolveCountryId, writeAudit } from "./persist";
import { nameValid } from "./rules";

function locality(p: ParsedPlace, settlements: Settlement[]) {
  let city: Settlement | null = null, local: Settlement | null = null;
  let cd = CW.settlementCityKm * 1000, ld = CW.settlementLocalKm * 1000;
  for (const s of settlements) {
    const d = haversineM(p.latitude, p.longitude, s.lat, s.lon);
    if ((s.type === "city" || s.type === "town") && d < cd) { city = s; cd = d; }
    else if (s.type !== "city" && s.type !== "town" && d < ld) { local = s; ld = d; }
  }
  return {
    cityName: p.data.city ?? city?.name ?? null,
    cityLat: p.data.city ? null : city?.lat ?? null,
    cityLon: p.data.city ? null : city?.lon ?? null,
    districtName: p.data.district ?? local?.name ?? null,
  };
}

const clip = (v: string | undefined, n: number) =>
  v ? v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n) || undefined : undefined;

/** Untrusted OSM text: strip control chars, bound lengths, validate IDs before it is stored or reaches the AI prompt. */
function clipData(d: PlaceData): PlaceData {
  return {
    ...d,
    address: clip(d.address, 300),
    district: clip(d.district, 100),
    city: clip(d.city, 100),
    website: clip(d.website, 300),
    phone: clip(d.phone, 40),
    email: clip(d.email, 120),
    description: clip(d.description, 1000),
    amenities: (d.amenities ?? []).slice(0, 30).map((a) => a.slice(0, 80)),
    wikimediaCommons: clip(d.wikimediaCommons, 300),
    wikidata: d.wikidata && /^Q\d{1,12}$/.test(d.wikidata) ? d.wikidata : undefined,
  };
}

/** Stage a tile's places (inside the country polygon only). Duplicate elements across tiles are dropped by the unique key. */
export async function stageTile(
  run: CountryIngestionRun,
  task: CountryGeoTask,
  parsed: { places: ParsedPlace[]; settlements: Settlement[] }
) {
  const mp = (run.boundary as unknown as { multi: MultiPoly }).multi;
  let outside = 0;
  const rows: Prisma.CountryPlaceCandidateCreateManyInput[] = [];
  for (const p of parsed.places) {
    if (!inCountry(p.latitude, p.longitude, mp)) { outside++; continue; }
    rows.push({
      runId: run.id, taskId: task.id, provider: PROVIDER_OSM, externalId: p.externalId,
      name: p.name.slice(0, 200), category: p.category, latitude: p.latitude, longitude: p.longitude,
      data: clipData(p.data) as unknown as Prisma.InputJsonValue, geoConfidence: p.geoConfidence, ...locality(p, parsed.settlements),
    });
  }
  const res = rows.length ? await prisma.countryPlaceCandidate.createMany({ data: rows, skipDuplicates: true }) : { count: 0 };
  return { elements: parsed.places.length, inserted: res.count, duplicates: rows.length - res.count, outside };
}

type Decision = { outcome: string; placeId?: string | null; tier?: number; reason?: string };

/** Decides + (unless dry run) applies. Never throws past the caller's try/catch. */
export async function processCandidates(run: CountryIngestionRun, deadline: number): Promise<number> {
  let processed = 0;
  let countryId = run.countryId;
  if (!run.dryRun && !countryId) countryId = await resolveCountryId(run);

  while (Date.now() < deadline - 3000) {
    const first = await prisma.countryPlaceCandidate.findFirst({
      where: { runId: run.id, outcome: "STAGED" }, orderBy: { createdAt: "asc" }, select: { taskId: true },
    });
    if (!first) break;
    const batch = await prisma.countryPlaceCandidate.findMany({
      where: { runId: run.id, outcome: "STAGED", taskId: first.taskId }, orderBy: { id: "asc" }, take: CW.candidateBatch,
    });
    if (batch.length === 0) break;

    // Preload everything for this batch in a few queries (no per-candidate lookups).
    const ids = batch.map((c) => c.externalId);
    const pad = 0.03;
    const minLat = Math.min(...batch.map((c) => c.latitude)) - pad, maxLat = Math.max(...batch.map((c) => c.latitude)) + pad;
    const minLon = Math.min(...batch.map((c) => c.longitude)) - pad, maxLon = Math.max(...batch.map((c) => c.longitude)) + pad;

    const [nearby, idents, legacy, seps, virtual] = await Promise.all([
      prisma.place.findMany({
        where: { latitude: { gte: minLat, lte: maxLat }, longitude: { gte: minLon, lte: maxLon } },
        select: { id: true, name: true, category: true, latitude: true, longitude: true, phone: true, website: true },
      }),
      prisma.placeSourceIdentity.findMany({ where: { provider: PROVIDER_OSM, externalId: { in: ids } } }),
      prisma.place.findMany({ where: { sourceRef: { in: ids } }, select: { id: true, sourceRef: true } }),
      prisma.placeDedupReview.findMany({ where: { provider: PROVIDER_OSM, externalId: { in: ids }, status: "SEPARATE" }, select: { externalId: true, placeId: true } }),
      run.dryRun
        ? prisma.countryPlaceCandidate.findMany({
            where: { runId: run.id, outcome: "WOULD_CREATE", latitude: { gte: minLat, lte: maxLat }, longitude: { gte: minLon, lte: maxLon } },
            select: { id: true, name: true, category: true, latitude: true, longitude: true, data: true },
          })
        : Promise.resolve([]),
    ]);

    const identPlaceIds = idents.map((i) => i.placeId);
    const alive = new Set(
      identPlaceIds.length ? (await prisma.place.findMany({ where: { id: { in: identPlaceIds } }, select: { id: true } })).map((p) => p.id) : []
    );
    const known = new Map<string, string>();
    for (const i of idents) if (alive.has(i.placeId)) known.set(i.externalId, i.placeId);
    for (const l of legacy) if (l.sourceRef && !known.has(l.sourceRef)) known.set(l.sourceRef, l.id);
    const separate = new Map<string, Set<string>>();
    for (const s of seps) (separate.get(s.externalId) ?? separate.set(s.externalId, new Set()).get(s.externalId)!).add(s.placeId);

    const pool: Existing[] = [
      ...(nearby as Existing[]),
      ...virtual.map((v) => ({
        id: `virtual:${v.id}`, name: v.name, category: v.category, latitude: v.latitude, longitude: v.longitude,
        phone: (v.data as unknown as PlaceData).phone ?? null, website: (v.data as unknown as PlaceData).website ?? null,
      })),
    ];

    for (const cand of batch) {
      if (Date.now() > deadline - 3000) return processed;
      let d: Decision;
      try {
        d = await decide(run, cand, { countryId, pool, known, separate });
      } catch (e) {
        d = { outcome: "FAILED", reason: safeError(e) };
      }
      await prisma.countryPlaceCandidate.update({
        where: { id: cand.id },
        data: { outcome: d.outcome, placeId: d.placeId ?? null, matchTier: d.tier ?? null, reason: d.reason ?? null, processedAt: new Date() },
      });
      processed++;
    }
  }
  return processed;
}

async function decide(
  run: CountryIngestionRun,
  cand: CountryPlaceCandidate,
  ctx: { countryId: string | null; pool: Existing[]; known: Map<string, string>; separate: Map<string, Set<string>> }
): Promise<Decision> {
  const data = cand.data as unknown as PlaceData;
  if (!nameValid(cand.name)) return { outcome: "REJECTED", reason: "invalid_name" };
  if (!(run.categories as string[]).includes(cand.category)) return { outcome: "REJECTED", reason: "category_disabled" };

  // Tier 1: same provider id (new identity table or the old engine's sourceRef)
  const knownPlace = ctx.known.get(cand.externalId);
  if (knownPlace) {
    if (run.dryRun) return { outcome: "WOULD_MATCH", placeId: knownPlace, tier: 1, reason: "same_source_id" };
    await linkAndEnrich(knownPlace, cand, { runId: run.id, tier: 1, reason: "same_source_id" });
    return { outcome: "MATCHED", placeId: knownPlace, tier: 1, reason: "same_source_id" };
  }

  const skip = ctx.separate.get(cand.externalId);
  const m = evaluateMatch(
    { name: cand.name, category: cand.category, latitude: cand.latitude, longitude: cand.longitude, phone: data.phone, website: data.website },
    skip ? ctx.pool.filter((p) => !skip.has(p.id)) : ctx.pool
  );
  const real = (id: string) => (id.startsWith("virtual:") ? null : id);

  if (m && m.tier <= 3) {
    if (run.dryRun) return { outcome: "WOULD_MATCH", placeId: real(m.place.id), tier: m.tier, reason: m.reason };
    await linkAndEnrich(m.place.id, cand, { runId: run.id, tier: m.tier, reason: m.reason });
    return { outcome: "MATCHED", placeId: m.place.id, tier: m.tier, reason: m.reason };
  }
  if (m) {
    if (run.dryRun) return { outcome: "WOULD_REVIEW", placeId: real(m.place.id), tier: 4, reason: `${m.reason} (${m.distanceM} m, sim ${m.similarity})` };
    return queueReview(run, cand, m);
  }

  if (run.dryRun) {
    ctx.pool.push({
      id: `virtual:${cand.id}`, name: cand.name, category: cand.category, latitude: cand.latitude, longitude: cand.longitude,
      phone: data.phone ?? null, website: data.website ?? null,
    });
    return { outcome: "WOULD_CREATE" };
  }

  const res = await createPlaceLocked(run, cand, ctx.countryId!);
  if (res.kind === "created") {
    ctx.pool.push({
      id: res.placeId, name: cand.name, category: cand.category, latitude: cand.latitude, longitude: cand.longitude,
      phone: data.phone ?? null, website: data.website ?? null,
    });
    return { outcome: "CREATED", placeId: res.placeId };
  }
  if (res.kind === "matched") {
    await linkAndEnrich(res.placeId, cand, { runId: run.id, tier: res.tier, reason: res.reason });
    return { outcome: "MATCHED", placeId: res.placeId, tier: res.tier, reason: res.reason };
  }
  return queueReview(run, cand, res.match);
}

async function queueReview(run: CountryIngestionRun, cand: CountryPlaceCandidate, m: NonNullable<ReturnType<typeof evaluateMatch>>): Promise<Decision> {
  await prisma.placeDedupReview.upsert({
    where: { provider_externalId_placeId: { provider: cand.provider, externalId: cand.externalId, placeId: m.place.id } },
    update: {},
    create: {
      runId: run.id, candidateId: cand.id, placeId: m.place.id, provider: cand.provider, externalId: cand.externalId,
      score: { distanceM: m.distanceM, similarity: m.similarity, reason: m.reason, tier: m.tier },
    },
  });
  await writeAudit(prisma, { action: "REVIEW_QUEUED", placeId: m.place.id, runId: run.id, provider: cand.provider, externalId: cand.externalId, detail: { reason: m.reason } });
  return { outcome: "REVIEW", placeId: m.place.id, tier: 4, reason: m.reason };
}