import type { PlaceCategory } from "@prisma/client";
import { DEDUP } from "./config";
import { haversineM } from "./geometry";

export const GENERIC = new Set([
  "hotel", "hotels", "resort", "lodge", "inn", "restaurant", "cafe", "bar", "guest", "guesthouse", "house",
  "apartment", "apartments", "camp", "camping", "campsite", "hostel", "motel", "cottage", "cottages", "villa",
  "villas", "bnb", "grill", "kitchen", "suites", "suite", "the", "and", "at", "of", "de", "la", "le",
]);

export function normalizeName(s: string): string {
  return s
    .toLowerCase()
    .replace(/&/g, " and ")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function tokens(s: string): string[] {
  return normalizeName(s).split(" ").filter(Boolean);
}

/** Tokens that actually distinguish this business (may be empty for names like "The Hotel"). */
export function distinctiveTokens(s: string): string[] {
  return tokens(s).filter((t) => !GENERIC.has(t));
}

export function isGenericOnly(s: string): boolean {
  return distinctiveTokens(s).length === 0;
}

function coreName(s: string): string {
  const d = distinctiveTokens(s);
  return (d.length ? d : tokens(s)).join(" ");
}

function bigrams(s: string): Set<string> {
  const t = s.replace(/\s/g, "");
  if (t.length < 2) return new Set(t ? [t] : []);
  const out = new Set<string>();
  for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2));
  return out;
}

/** 0..1 Dice similarity of the distinctive part of two names. */
export function nameSimilarity(a: string, b: string): number {
  const ca = coreName(a), cb = coreName(b);
  if (!ca || !cb) return 0;
  if (ca === cb) return 1;
  const A = bigrams(ca), B = bigrams(cb);
  let inter = 0;
  for (const g of A) if (B.has(g)) inter++;
  return A.size + B.size === 0 ? 0 : (2 * inter) / (A.size + B.size);
}

const GROUP: Record<PlaceCategory, string> = {
  HOTEL: "LODGING", RESORT: "LODGING", GUEST_HOUSE: "LODGING", AIRBNB: "LODGING", APARTMENT: "LODGING",
  RESTAURANT: "FOOD", CAMPSITE: "CAMP", ATTRACTION: "ATTRACTION",
};
export const sameGroup = (a: PlaceCategory, b: PlaceCategory) => GROUP[a] === GROUP[b];

export function phoneKey(p?: string | null): string | null {
  const d = (p ?? "").replace(/\D/g, "");
  return d.length >= 7 ? d.slice(-9) : null;
}

export function domainOf(u?: string | null): string | null {
  if (!u) return null;
  try {
    return new URL(/^https?:\/\//i.test(u) ? u : `https://${u}`).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return null;
  }
}

export type Existing = {
  id: string;
  name: string;
  category: PlaceCategory;
  latitude: number | null;
  longitude: number | null;
  phone: string | null;
  website: string | null;
};
export type CandidateLite = {
  name: string;
  category: PlaceCategory;
  latitude: number;
  longitude: number;
  phone?: string | null;
  website?: string | null;
};
export type MatchResult = { tier: 2 | 3 | 4; place: Existing; distanceM: number; similarity: number; reason: string };

/**
 * Tier 2: phone (or website + name) + proximity  -> auto-match
 * Tier 3: very close + near-identical name       -> auto-match
 * Tier 4: plausible but uncertain                -> human review (never auto-merged)
 * Tier 1 (same provider id) is resolved by the caller before this runs.
 */
export function evaluateMatch(c: CandidateLite, existing: Existing[]): MatchResult | null {
  const cPhone = phoneKey(c.phone), cDomain = domainOf(c.website);
  let best: MatchResult | null = null;

  for (const e of existing) {
    if (e.latitude == null || e.longitude == null) continue;
    const d = haversineM(c.latitude, c.longitude, e.latitude, e.longitude);
    if (d > DEDUP.maxSearchM) continue;

    const sim = nameSimilarity(c.name, e.name);
    const compat = sameGroup(c.category, e.category);
    const ePhone = phoneKey(e.phone), eDomain = domainOf(e.website);
    const phone = !!cPhone && cPhone === ePhone;
    const web = !!cDomain && cDomain === eDomain;

    let tier: 2 | 3 | 4 | null = null;
    let reason = "";
    if (compat && d <= DEDUP.autoPhoneM && (phone || (web && sim >= DEDUP.webSim))) {
      tier = 2; reason = phone ? "same phone nearby" : "same website + similar name";
    } else if (compat && d <= DEDUP.autoNameM && sim >= DEDUP.autoSim) {
      tier = 3; reason = "very close, near-identical name";
    } else if (
      (compat &&
        ((d <= DEDUP.reviewNearM && sim >= DEDUP.reviewNearSim) ||
          (d <= DEDUP.reviewSameNameM && sim >= DEDUP.reviewSameNameSim) ||
          (d <= DEDUP.reviewTinyM && sim >= DEDUP.reviewTinySim))) ||
      (!compat && d <= DEDUP.crossGroupM && sim >= DEDUP.crossGroupSim)
    ) {
      tier = 4; reason = compat ? "possible duplicate" : "same name, different category";
    }
    if (!tier) continue;

    const r: MatchResult = { tier, place: e, distanceM: Math.round(d), similarity: Math.round(sim * 100) / 100, reason };
    if (
      !best || r.tier < best.tier ||
      (r.tier === best.tier && (r.similarity > best.similarity || (r.similarity === best.similarity && r.distanceM < best.distanceM)))
    ) best = r;
  }
  return best;
}