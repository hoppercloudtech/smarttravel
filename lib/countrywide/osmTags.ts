import type { PlaceCategory } from "@prisma/client";
import { CW } from "./config";
import type { Bounds } from "./geometry";

type Rule = { key: string; values: string[]; where?: [string, string[]] };

// Configurable: add a tag here and it is discovered, classified and queried. No engine change needed.
// Constants only (never user text), so they are safe to interpolate into Overpass QL.
export const CATEGORY_RULES: Record<PlaceCategory, Rule[]> = {
  RESORT: [{ key: "tourism", values: ["resort"] }],
  HOTEL: [{ key: "tourism", values: ["hotel", "motel"] }],
  GUEST_HOUSE: [{ key: "tourism", values: ["guest_house", "hostel", "chalet"] }],
  AIRBNB: [{ key: "tourism", values: ["apartment"] }],
  CAMPSITE: [{ key: "tourism", values: ["camp_site", "caravan_site"] }],
  APARTMENT: [{ key: "building", values: ["apartments"] }],
  RESTAURANT: [{ key: "amenity", values: ["restaurant", "cafe"] }],
  ATTRACTION: [
    { key: "tourism", values: ["attraction", "museum", "zoo", "viewpoint", "theme_park", "aquarium", "gallery"] },
    { key: "waterway", values: ["waterfall"] },
    { key: "natural", values: ["hot_spring", "peak", "beach", "cave_entrance", "volcano"] },
    { key: "natural", values: ["water"], where: ["water", ["lake", "reservoir"]] },
    { key: "leisure", values: ["nature_reserve"] },
    { key: "boundary", values: ["national_park", "protected_area"] },
    { key: "historic", values: ["monument", "castle", "fort", "ruins", "archaeological_site", "tomb", "battlefield"] },
    { key: "man_made", values: ["lighthouse"] },
  ],
};

// A place matching several categories takes the first one here (lodging before food before attractions).
export const CATEGORY_ORDER: PlaceCategory[] = [
  "RESORT", "HOTEL", "GUEST_HOUSE", "AIRBNB", "CAMPSITE", "APARTMENT", "RESTAURANT", "ATTRACTION",
];

const SETTLEMENT_RE = /^(city|town|village|hamlet|suburb|island|islet)$/;
const pad = 0.1;

export function classify(tags: Record<string, string>, enabled: Set<PlaceCategory>): PlaceCategory | null {
  for (const cat of CATEGORY_ORDER) {
    if (!enabled.has(cat)) continue;
    for (const r of CATEGORY_RULES[cat]) {
      if (!tags[r.key] || !r.values.includes(tags[r.key])) continue;
      if (r.where && !(tags[r.where[0]] && r.where[1].includes(tags[r.where[0]]))) continue;
      return cat;
    }
  }
  return null;
}

/** One union query per tile, across all enabled categories. Built only from numeric bounds + constant filters (no user text). */
export function buildTileQuery(b: Bounds, categories: PlaceCategory[]): string {
  const bbox = `${b.south},${b.west},${b.north},${b.east}`;
  const lines: string[] = [];
  for (const cat of CATEGORY_ORDER) {
    if (!categories.includes(cat)) continue;
    for (const r of CATEGORY_RULES[cat]) {
      const extra = r.where ? `["${r.where[0]}"~"^(${r.where[1].join("|")})$"]` : "";
      lines.push(`nwr["${r.key}"~"^(${r.values.join("|")})$"]${extra}["name"](${bbox});`);
    }
  }
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const sb = `${clamp(b.south - pad, -90, 90)},${clamp(b.west - pad, -180, 180)},${clamp(b.north + pad, -90, 90)},${clamp(b.east + pad, -180, 180)}`;
  lines.push(`node["place"~"^(city|town|village|hamlet|suburb|island|islet)$"]["name"](${sb});`);
  return `[out:json][timeout:${CW.overpassQueryTimeoutS}];\n(\n${lines.join("\n")}\n);\nout center tags;`;
}

export type OsmElement = {
  id: number;
  type: "node" | "way" | "relation";
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  bounds?: { minlat: number; minlon: number; maxlat: number; maxlon: number };
  tags?: Record<string, string>;
};

export type PlaceData = {
  address?: string;
  district?: string;
  city?: string;
  website?: string;
  phone?: string;
  email?: string;
  description?: string;
  amenities: string[];
  wikimediaCommons?: string;
  wikidata?: string;
};

export type ParsedPlace = {
  externalId: string; // "node-123" — identical to the old engine's sourceRef format
  name: string;
  category: PlaceCategory;
  latitude: number;
  longitude: number;
  geoConfidence: "HIGH" | "MEDIUM";
  data: PlaceData;
};

export type Settlement = { name: string; type: string; lat: number; lon: number };

const AMENITY_LABELS: Record<string, string> = {
  internet_access: "Internet access",
  wheelchair: "Wheelchair accessible",
  air_conditioning: "Air conditioning",
  swimming_pool: "Swimming pool",
  outdoor_seating: "Outdoor seating",
  smoking: "Smoking area",
  takeaway: "Takeaway available",
  delivery: "Delivery available",
  drive_through: "Drive-through",
  parking: "Parking",
  stars: "Star rated",
  cuisine: "Cuisine",
  "diet:vegetarian": "Vegetarian options",
  "diet:vegan": "Vegan options",
};

function amenities(tags: Record<string, string>): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(tags)) {
    const label = AMENITY_LABELS[k];
    if (label) out.push(v === "yes" ? label : `${label}: ${v}`);
  }
  return out;
}

function address(t: Record<string, string>): string | undefined {
  const street = [t["addr:street"], t["addr:housenumber"]].filter(Boolean).join(" ");
  const out = [street, t["addr:city"], t["addr:district"]].filter(Boolean).join(", ");
  return out || undefined;
}

export function parseTileElements(els: OsmElement[], enabled: PlaceCategory[]) {
  const set = new Set(enabled);
  const places: ParsedPlace[] = [];
  const settlements: Settlement[] = [];
  for (const el of els) {
    const tags = el.tags;
    if (!tags?.name) continue;
    const lat = el.lat ?? el.center?.lat;
    const lon = el.lon ?? el.center?.lon;
    if (typeof lat !== "number" || typeof lon !== "number") continue;

    const category = classify(tags, set);
    if (category) {
      places.push({
        externalId: `${el.type}-${el.id}`,
        name: tags.name.trim(),
        category,
        latitude: lat,
        longitude: lon,
        geoConfidence: el.type === "node" ? "HIGH" : "MEDIUM",
        data: {
          address: address(tags),
          district: tags["addr:district"],
          city: tags["addr:city"],
          website: tags.website ?? tags["contact:website"],
          phone: tags.phone ?? tags["contact:phone"],
          email: tags.email ?? tags["contact:email"],
          description: tags.description,
          amenities: amenities(tags),
          wikimediaCommons: tags.wikimedia_commons,
          wikidata: tags.wikidata,
        },
      });
    } else if (el.type === "node" && tags.place && SETTLEMENT_RE.test(tags.place)) {
      settlements.push({ name: tags.name, type: tags.place, lat, lon });
    }
  }
  return { places, settlements };
}