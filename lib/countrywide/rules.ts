import { ALL_CATEGORIES } from "./config";
import { distinctiveTokens, isGenericOnly, normalizeName } from "./dedup";

export function nameValid(name: string): boolean {
  const n = name.trim();
  if (n.length < 2 || n.length > 120) return false;
  if (!/\p{L}/u.test(n)) return false;
  return !isGenericOnly(n) || n.split(/\s+/).length > 1;
}

/** Returns the licence slug (e.g. "cc-by-sa-4.0") if it is clearly open and commercially reusable, else null. */
export function licenseOk(shortName?: string, nonFree?: string): string | null {
  if (nonFree && String(nonFree).toLowerCase() === "true") return null;
  const s = (shortName ?? "").trim().toLowerCase().replace(/\s+/g, "-");
  if (!s) return null;
  if (/-nc|-nd|fair-use|copyrighted|all-rights|non-?commercial/.test(s)) return null;
  if (/^cc-by(-sa)?-\d/.test(s) || /^cc0/.test(s) || s.startsWith("public-domain") || /^pd(-|$)/.test(s)) return s;
  return null;
}

export type ImageFacts = { title: string; mime: string; width: number; categories: string[] };

export function imageLooksUsable(i: ImageFacts): boolean {
  if (!/^image\/(jpeg|png|webp)$/.test(i.mime)) return false;
  if (i.width < 800) return false;
  if (/\b(logo|map|plan|diagram|flag|coat[ _]of[ _]arms|icon|signature|banner)\b/i.test(i.title)) return false;
  if (i.categories.some((c) => /\b(maps?|logos?|diagrams?|flags?|icons?)\b/i.test(c))) return false;
  return true;
}

/** The file's own text must mention the place's distinctive name tokens; a nearby geotag alone is not evidence. */
export function nameEvidence(placeName: string, haystack: string): boolean {
  const need = distinctiveTokens(placeName);
  if (need.length === 0) return false;
  const hay = normalizeName(haystack);
  const words = new Set(hay.split(" "));
  return hay.includes(need.join(" ")) || need.every((t) => words.has(t));
}

export type GateInput = {
  status: string;
  name: string;
  category: string | null;
  geoConfidence: string | null;
  latitude: number | null;
  longitude: number | null;
  countryId: string | null;
  address: string | null;
  mediaCount: number;
  videoCount: number;
};

export function publishGate(i: GateInput): { ok: true } | { ok: false; reason: string } {
  if (i.status !== "DRAFT") return { ok: false, reason: "not_draft" };
  if (!nameValid(i.name)) return { ok: false, reason: "invalid_name" };
  if (!i.category || !(ALL_CATEGORIES as string[]).includes(i.category)) return { ok: false, reason: "invalid_category" };
  if (i.geoConfidence !== "HIGH" && i.geoConfidence !== "MEDIUM") return { ok: false, reason: "low_geo_confidence" };
  if (i.latitude == null || i.longitude == null) return { ok: false, reason: "no_coordinates" };
  if (!i.countryId) return { ok: false, reason: "no_country" };
  if (i.mediaCount + i.videoCount < 1) return { ok: false, reason: "no_verified_media" };
  return { ok: true };
}