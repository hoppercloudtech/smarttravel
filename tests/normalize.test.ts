import test from "node:test";
import assert from "node:assert/strict";
import { classifyFormat, scorePlaceMatch, toCandidate } from "@/lib/videoDiscovery/normalize";
import { buildEmbedUrl, isAllowedEmbedUrl, isAllowedSourceUrl } from "@/lib/videoFeed/embed";
import type { PlaceQuery } from "@/lib/videoDiscovery/types";

const place: PlaceQuery = { placeId: "p1", name: "Mestil Hotel", slug: "mestil-hotel", category: "HOTEL", cityName: "Kampala", countryName: "Uganda", attempts: 0, count: 0 };

test("matches a place named in the caption and city", () => {
  const s = scorePlaceMatch({ title: null, description: "Room tour at Mestil Hotel Kampala", hashtags: [], creator: null, location: null }, place);
  assert.ok(s !== null && s >= 5);
});
test("rejects unrelated videos", () => {
  assert.equal(scorePlaceMatch({ title: "Best pizza in Rome", description: null, hashtags: [], creator: null, location: null }, place), null);
});
test("short generic names need the city", () => {
  const p = { ...place, name: "Garden Hotel" };
  assert.equal(scorePlaceMatch({ title: "Garden Hotel pool", description: null, hashtags: [], creator: null, location: null }, p), null);
  assert.ok(scorePlaceMatch({ title: "Garden Hotel Kampala pool", description: null, hashtags: [], creator: null, location: null }, p) !== null);
});
test("format classification never assumes", () => {
  assert.equal(classifyFormat("TIKTOK", { format: null, duration_seconds: 200 }, "https://www.tiktok.com/@a/video/1"), "SHORT");
  assert.equal(classifyFormat("INSTAGRAM", { format: null, duration_seconds: null }, "https://www.instagram.com/p/abcde/"), null);
  assert.equal(classifyFormat("YOUTUBE", { format: "long", duration_seconds: 30 }, "https://youtube.com/watch?v=aaaaaaaaaaa"), "LONG");
  assert.equal(classifyFormat("YOUTUBE", { format: "photo", duration_seconds: null }, "x"), null);
});
test("urls are allowlisted", () => {
  assert.equal(isAllowedSourceUrl("TIKTOK", "https://www.tiktok.com/@a/video/123456"), true);
  assert.equal(isAllowedSourceUrl("TIKTOK", "https://evil.com/tiktok.com"), false);
  assert.equal(isAllowedSourceUrl("YOUTUBE", "http://www.youtube.com/watch?v=aaaaaaaaaaa"), false);
  assert.equal(isAllowedEmbedUrl("https://www.youtube-nocookie.com/embed/aaaaaaaaaaa"), true);
  assert.equal(isAllowedEmbedUrl("https://evil.example/embed/x"), false);
  assert.equal(buildEmbedUrl("YOUTUBE", "bad id", ""), null);
});
test("same YouTube video from any provider maps to one key (platform + 11-char id)", () => {
  const base = { platform: "youtube", description: null, posted_at: null, duration_seconds: 20, thumbnail_url: null, hashtags: [], creator: null, language: null, commerce: null, location: null, engagement: null, format: "short" as const };
  const a = toCandidate({ ...base, id: "aaaaaaaaaaa", url: "https://www.youtube.com/shorts/aaaaaaaaaaa", title: "Mestil Hotel Kampala" }, "YOUTUBE", place);
  const b = toCandidate({ ...base, id: "aaaaaaaaaaa", url: null, title: "Mestil Hotel Kampala" }, "YOUTUBE", place);
  assert.equal(a?.externalId, b?.externalId);
});