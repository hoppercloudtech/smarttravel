import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_WEIGHTS, EMPTY_CONTEXT, rankAndDiversify, scoreItem, type PoolItem } from "@/lib/videoFeed/ranking";

const stat = { impressions: 0, plays: 0, completions: 0, likes: 0, saves: 0, shares: 0, placeClicks: 0 };
const mk = (id: string, o: Partial<PoolItem> = {}): PoolItem => ({
  id, placeId: id, category: "HOTEL", countrySlug: "uganda", cityId: "c1", platform: "TIKTOK", format: "SHORT",
  relevance: 5, quality: 0.5, publishedAt: new Date().toISOString(), discoveredAt: new Date().toISOString(), stat, ...o,
});

test("interest raises score", () => {
  const ctx = { ...EMPTY_CONTEXT, prefs: new Set(["CATEGORY:RESTAURANT"]) };
  assert.ok(scoreItem(mk("a", { category: "RESTAURANT" }), ctx, DEFAULT_WEIGHTS) > scoreItem(mk("b"), ctx, DEFAULT_WEIGHTS));
});
test("repetition is penalised", () => {
  const ctx = { ...EMPTY_CONTEXT, seen: { a: { impressions: 3, lastSeenAt: Date.now() } } };
  assert.ok(scoreItem(mk("a"), ctx, DEFAULT_WEIGHTS) < scoreItem(mk("b"), ctx, DEFAULT_WEIGHTS));
});
test("freshness decays", () => {
  const old = new Date(Date.now() - 400 * 86_400_000).toISOString();
  assert.ok(scoreItem(mk("n"), EMPTY_CONTEXT, DEFAULT_WEIGHTS) > scoreItem(mk("o", { publishedAt: old }), EMPTY_CONTEXT, DEFAULT_WEIGHTS));
});
test("same place is not shown back to back when alternatives exist", () => {
  const pool = [mk("a1", { placeId: "A", relevance: 8 }), mk("a2", { placeId: "A", relevance: 8 }), mk("b1", { placeId: "B", relevance: 6 }), mk("c1", { placeId: "C", relevance: 6 })];
  const out = rankAndDiversify(pool, EMPTY_CONTEXT, DEFAULT_WEIGHTS, { limit: 3, seed: 1 });
  assert.notEqual(out[0].placeId, out[1].placeId);
});
test("new videos get exploration credit", () => {
  assert.ok(scoreItem(mk("new"), EMPTY_CONTEXT, DEFAULT_WEIGHTS) > scoreItem(mk("seen", { stat: { ...stat, impressions: 500 } }), EMPTY_CONTEXT, DEFAULT_WEIGHTS) - 0.3);
});