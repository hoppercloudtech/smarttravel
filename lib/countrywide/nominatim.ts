import { CW, userAgent } from "./config";
import { bboxOfMulti, toMultiPoly, type Bounds, type MultiPoly } from "./geometry";
import { waitForSlot } from "./throttle";

const BASE = "https://nominatim.openstreetmap.org";

export type CountrySuggestion = { osmRef: string; name: string; displayName: string; countryCode: string | null; names: string[] };

async function nget(path: string, params: Record<string, string>): Promise<any> {
  const slot = await waitForSlot("nominatim", CW.nominatimGapMs, 5000, 8000);
  if (!slot.ok) throw new Error("NOMINATIM_THROTTLED");
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 20_000);
  try {
    const res = await fetch(`${BASE}${path}?${new URLSearchParams(params)}`, {
      headers: { "User-Agent": userAgent() },
      signal: ctrl.signal,
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`NOMINATIM_${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

const uniq = (a: (string | undefined)[]) => [...new Set(a.filter((x): x is string => !!x && x.trim() !== ""))];

function toSuggestion(r: any): CountrySuggestion {
  const nd = r.namedetails ?? {};
  const first = String(r.display_name ?? "").split(",")[0];
  return {
    osmRef: `${r.osm_type}/${r.osm_id}`,
    name: nd["name:en"] ?? nd.name ?? r.name ?? first,
    displayName: String(r.display_name ?? ""),
    countryCode: r.address?.country_code ? String(r.address.country_code).toUpperCase() : null,
    names: uniq([nd["name:en"], nd.name, r.name, first]),
  };
}

/** Only called on explicit submit (never search-as-you-type): Nominatim policy. */
export async function searchCountries(q: string): Promise<CountrySuggestion[]> {
  const data = await nget("/search", {
    q, format: "jsonv2", featuretype: "country", limit: "6", addressdetails: "1", namedetails: "1",
  });
  return (Array.isArray(data) ? data : []).filter((r: any) => r.osm_type === "relation").map(toSuggestion);
}

export async function fetchCountry(osmRef: string): Promise<CountrySuggestion & { bbox: Bounds; multi: MultiPoly }> {
  const m = /^(relation|way|node)\/(\d{1,12})$/.exec(osmRef);
  if (!m) throw new Error("BAD_OSM_REF");
  const id = `${m[1][0].toUpperCase()}${m[2]}`;

  const meta = (await nget("/lookup", { osm_ids: id, format: "jsonv2", addressdetails: "1", namedetails: "1" }))?.[0];
  if (!meta || meta.addresstype !== "country") throw new Error("NOT_A_COUNTRY");

  const [s, n, w, e] = (meta.boundingbox as string[]).map(Number);
  const span = Math.max(n - s, e - w);
  const threshold = span > 20 ? 0.05 : span > 5 ? 0.02 : 0.005; // simplify big countries to keep the polygon manageable

  const full = (await nget("/lookup", { osm_ids: id, format: "jsonv2", polygon_geojson: "1", polygon_threshold: String(threshold) }))?.[0];
  const multi = toMultiPoly(full?.geojson);
  if (!multi) throw new Error("NO_BOUNDARY");

  return { ...toSuggestion(meta), bbox: bboxOfMulti(multi), multi };
}