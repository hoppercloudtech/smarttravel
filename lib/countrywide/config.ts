import type { PlaceCategory } from "@prisma/client";

const num = (v: string | undefined, d: number) => {
  if (v === undefined || v === "") return d;
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
};

const DEFAULT_OVERPASS = "https://overpass-api.de/api/interpreter";

/** HTTPS only; no credentials, no localhost, no IP literals, no internal hostnames. Falls back to the public default. */
function safeOverpassUrl(raw?: string): string {
  if (!raw) return DEFAULT_OVERPASS;
  try {
    const u = new URL(raw);
    const h = u.hostname.toLowerCase();
    if (u.protocol !== "https:" || u.username || u.password) return DEFAULT_OVERPASS;
    if (h === "localhost" || h.endsWith(".local") || h.endsWith(".internal") || h.includes(":") || /^(\d{1,3}\.){3}\d{1,3}$/.test(h)) {
      return DEFAULT_OVERPASS;
    }
    return u.toString();
  } catch {
    return DEFAULT_OVERPASS;
  }
}

export const CW = {
  enabled: () => process.env.COUNTRYWIDE_ENABLED === "true",
  contact: process.env.COUNTRYWIDE_CONTACT || "admin@horizonspot.site",
  overpassUrl: safeOverpassUrl(process.env.COUNTRYWIDE_OVERPASS_URL),
  overpassGapMs: num(process.env.COUNTRYWIDE_OVERPASS_GAP_MS, 5000),
  overpassDailyCap: num(process.env.COUNTRYWIDE_OVERPASS_DAILY_CAP, 2000),
  overpassQueryTimeoutS: 30,
  overpassAbortMs: 38_000,
  nominatimGapMs: 1100,
  commonsGapMs: 1000,
  tickBudgetMs: 50_000, // Vercel maxDuration is 60s
  newTaskCutoffMs: 15_000,
  leaseMs: 75_000,
  taskLeaseMs: 3 * 60_000,
  maxAttempts: 5,
  maxDepth: 3,
  minTileDeg: 0.03,
  maxTiles: 20_000,
  splitAtElements: num(process.env.COUNTRYWIDE_SPLIT_AT, 2500), // a tile returning this many elements is subdivided
  maxOpenRuns: num(process.env.COUNTRYWIDE_MAX_OPEN_RUNS, 3),
  maxBoundaryPoints: 200_000,
  candidateBatch: 100,
  mediaPerTick: 6,
  publishPerTick: 10,
  publishDailyCap: num(process.env.COUNTRYWIDE_PUBLISH_DAILY_CAP, 200),
  youtubeShare: num(process.env.COUNTRYWIDE_YOUTUBE_SHARE, 0.3),
  youtubeReserve: 1500,
  adminLevels: "[3-6]",
  settlementCityKm: 15,
  settlementLocalKm: 5,
};

export const userAgent = () => `HorizonSpot-CountryWide/1.0 (${CW.contact})`;

export const PROVIDER_OSM = "osm";
// Same value the existing engine writes to places.source, so both engines see each other's places.
export const OSM_SOURCE = "openstreetmap-overpass";

export const ALL_CATEGORIES: PlaceCategory[] = [
  "HOTEL", "RESORT", "GUEST_HOUSE", "AIRBNB", "CAMPSITE", "APARTMENT", "RESTAURANT", "ATTRACTION",
];
export const DEFAULT_CATEGORIES: PlaceCategory[] = ALL_CATEGORIES.filter((c) => c !== "APARTMENT");

// Starting thresholds. Tune with dry runs before trusting them.
export const DEDUP = {
  autoPhoneM: 300,
  webSim: 0.5,
  autoNameM: 100,
  autoSim: 0.85,
  reviewNearM: 500,
  reviewNearSim: 0.6,
  reviewSameNameM: 800,
  reviewSameNameSim: 0.95,
  reviewTinyM: 30,
  reviewTinySim: 0.4,
  crossGroupM: 100,
  crossGroupSim: 0.9,
  maxSearchM: 2000,
};