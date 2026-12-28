// Run: npx tsx scripts/countrywide-selftest.ts   (pure logic only: no database, no network)
import assert from "node:assert/strict";
import { evaluateMatch, nameSimilarity } from "@/lib/countrywide/dedup";
import { inCountry, pointInMulti, type MultiPoly } from "@/lib/countrywide/geometry";
import { attachAdmin, generateTiles, splitBounds } from "@/lib/countrywide/tiles";
import { buildTileQuery, classify, parseTileElements } from "@/lib/countrywide/osmTags";
import { imageLooksUsable, licenseOk, nameEvidence, nameValid, publishGate } from "@/lib/countrywide/rules";

let passed = 0;
const t = (name: string, fn: () => void) => { fn(); passed++; console.log("ok -", name); };

const ALL = new Set(["HOTEL", "RESORT", "RESTAURANT", "ATTRACTION", "GUEST_HOUSE", "AIRBNB", "CAMPSITE", "APARTMENT"] as const);

// square country 0..2 x 0..2 with a hole at 0.8..1.2
const square: MultiPoly = [[
  [[0, 0], [2, 0], [2, 2], [0, 2], [0, 0]],
  [[0.8, 0.8], [1.2, 0.8], [1.2, 1.2], [0.8, 1.2], [0.8, 0.8]],
]];

t("point in polygon respects holes", () => {
  assert.equal(pointInMulti(0.5, 0.5, square), true);
  assert.equal(pointInMulti(1, 1, square), false);
  assert.equal(pointInMulti(3, 3, square), false);
});
t("border tolerance accepts ~500 m outside, rejects far", () => {
  assert.equal(inCountry(1, 2.003, square), true);
  assert.equal(inCountry(1, 2.5, square), false);
});
t("tiles cover the polygon, skip the outside, split into 4", () => {
  const { tiles } = generateTiles(square, 0.5);
  assert.equal(tiles.length, 16);
  assert.equal(splitBounds(tiles[0]).length, 4);
});
t("admin attribution picks the smallest containing area per level", () => {
  const p = attachAdmin({ south: 0, west: 0, north: 0.5, east: 0.5 }, [
    { level: 4, name: "Big", bbox: [0, 0, 5, 5] }, { level: 4, name: "Small", bbox: [0, 0, 1, 1] }, { level: 6, name: "Dist", bbox: [0, 0, 0.6, 0.6] },
  ]);
  assert.deepEqual(p.map((x) => x.name), ["Small", "Dist"]);
});
t("OSM classification + query has a name filter", () => {
  assert.equal(classify({ tourism: "hotel" }, ALL as never), "HOTEL");
  assert.equal(classify({ tourism: "hotel", amenity: "restaurant" }, ALL as never), "HOTEL");
  assert.equal(classify({ amenity: "bank" }, ALL as never), null);
  assert.ok(buildTileQuery({ south: 0, west: 0, north: 0.5, east: 0.5 }, ["HOTEL"]).includes('["name"]'));
});
t("parser builds old-engine-compatible ids and separates settlements", () => {
  const r = parseTileElements([
    { id: 1, type: "node", lat: 0.3, lon: 32.5, tags: { name: "Serena", tourism: "hotel" } },
    { id: 2, type: "node", lat: 0.31, lon: 32.51, tags: { name: "Bugolobi", place: "suburb" } },
    { id: 3, type: "way", center: { lat: 0.2, lon: 32.4 }, tags: { name: "Camp", tourism: "camp_site" } },
  ], ["HOTEL", "CAMPSITE"]);
  assert.equal(r.places[0].externalId, "node-1");
  assert.equal(r.places[1].geoConfidence, "MEDIUM");
  assert.equal(r.settlements.length, 1);
});
t("name similarity ignores generic words", () => {
  assert.equal(nameSimilarity("Serena Hotel", "Serena"), 1);
  assert.ok(nameSimilarity("Garden Hotel", "Palm Hotel") < 0.5);
});
t("dedup tiers: same name 1.5 km apart is NOT a match; 20 m apart auto-matches; 300 m apart goes to review", () => {
  const base = { name: "Cafe Javas", category: "RESTAURANT" as const, latitude: 0.3, longitude: 32.5 };
  const mk = (dLat: number, name = "Cafe Javas") => ({ id: "p", name, category: "RESTAURANT" as const, latitude: 0.3 + dLat, longitude: 32.5, phone: null, website: null });
  assert.equal(evaluateMatch(base, [mk(0.0135)]), null);
  assert.equal(evaluateMatch(base, [mk(0.0002)])?.tier, 3);
  assert.equal(evaluateMatch(base, [mk(0.0027)])?.tier, 4);
});
t("different category group with same name close by -> review, never auto-merge", () => {
  const m = evaluateMatch(
    { name: "Serena Kampala", category: "HOTEL", latitude: 0.3, longitude: 32.5 },
    [{ id: "p", name: "Serena Kampala", category: "ATTRACTION", latitude: 0.3004, longitude: 32.5, phone: null, website: null }]
  );
  assert.equal(m?.tier, 4);
});
t("same phone nearby auto-matches even with a different name", () => {
  const m = evaluateMatch(
    { name: "Acacia Lodge", category: "HOTEL", latitude: 0.3, longitude: 32.5, phone: "+256 414 123456" },
    [{ id: "p", name: "Kampala Guest Palace", category: "GUEST_HOUSE", latitude: 0.301, longitude: 32.5, phone: "0414123456", website: null }]
  );
  assert.equal(m?.tier, 2);
});
t("licence filter", () => {
  assert.equal(licenseOk("CC BY-SA 4.0"), "cc-by-sa-4.0");
  assert.equal(licenseOk("CC0"), "cc0");
  assert.equal(licenseOk("Public domain"), "public-domain");
  assert.equal(licenseOk("CC BY-NC 4.0"), null);
  assert.equal(licenseOk("CC BY-ND 2.0"), null);
  assert.equal(licenseOk("CC BY 4.0", "true"), null);
});
t("image usability", () => {
  assert.equal(imageLooksUsable({ title: "File:Serena front.jpg", mime: "image/jpeg", width: 2000, categories: [] }), true);
  assert.equal(imageLooksUsable({ title: "File:Serena logo.png", mime: "image/png", width: 2000, categories: [] }), false);
  assert.equal(imageLooksUsable({ title: "File:Small.jpg", mime: "image/jpeg", width: 400, categories: [] }), false);
});
t("name evidence requires distinctive tokens", () => {
  assert.equal(nameEvidence("Serena Hotel", "File:Kampala Serena Hotel entrance.jpg"), true);
  assert.equal(nameEvidence("Serena Hotel", "File:Kampala street.jpg"), false);
  assert.equal(nameEvidence("Hotel", "File:Some hotel.jpg"), false);
});
t("publish gate", () => {
  const ok = { status: "DRAFT", name: "Serena Hotel", category: "HOTEL", geoConfidence: "HIGH", latitude: 1, longitude: 1, countryId: "c", address: null, mediaCount: 1, videoCount: 0 };
  assert.equal(publishGate(ok).ok, true);
  assert.equal(publishGate({ ...ok, mediaCount: 0 }).ok, false);
  assert.equal(publishGate({ ...ok, status: "PUBLISHED" }).ok, false);
  assert.equal(publishGate({ ...ok, geoConfidence: "LOW" }).ok, false);
  assert.equal(nameValid("Hotel"), false);
  assert.equal(nameValid("Hotel Africana"), true);
});
t("new tourism categories classify correctly", () => {
  assert.equal(classify({ waterway: "waterfall" }, ALL as never), "ATTRACTION");
  assert.equal(classify({ natural: "peak" }, ALL as never), "ATTRACTION");
  assert.equal(classify({ natural: "water", water: "lake" }, ALL as never), "ATTRACTION");
  assert.equal(classify({ natural: "water", water: "pond" }, ALL as never), null);
  assert.ok(buildTileQuery({ south: 0, west: 0, north: 0.5, east: 0.5 }, ["ATTRACTION"]).includes('["water"~"^(lake|reservoir)$"]'));
});

console.log(`\n${passed} checks passed.`);