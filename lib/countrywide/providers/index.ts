import type { PlaceCategory } from "@prisma/client";
import type { Bounds } from "../geometry";
import { buildTileQuery, parseTileElements, type ParsedPlace, type Settlement } from "../osmTags";
import { runQuery } from "../overpass";

export type TileResult = { places: ParsedPlace[]; settlements: Settlement[]; rawCount: number };

/**
 * A discovery provider turns "this rectangle + these categories" into normalised places.
 * Contract: throw an Error with a string `code` ("TIMEOUT" | "RATE_LIMIT" | "SERVER" | "NETWORK" | "PARSE" | "THROTTLED")
 * and optional `waitMs`; the engine handles retry/backoff/splitting generically.
 *
 * To add a provider: implement this interface in its own file, register it below.
 * Do NOT register a provider whose terms forbid storing its data in `places`
 * (Google; Geoapify unless your plan allows it): those may only feed the existing GooglePlaceCandidate quarantine queue.
 */
export interface DiscoveryProvider {
  id: string;
  label: string;
  attribution: string;
  discoverTile(bounds: Bounds, categories: PlaceCategory[]): Promise<TileResult>;
}

const osm: DiscoveryProvider = {
  id: "osm",
  label: "OpenStreetMap (Overpass)",
  attribution: "© OpenStreetMap contributors (ODbL)",
  async discoverTile(bounds, categories) {
    const els = await runQuery(buildTileQuery(bounds, categories));
    return { ...parseTileElements(els, categories), rawCount: els.length };
  },
};

const REGISTRY: Record<string, DiscoveryProvider> = { [osm.id]: osm };

export function getProvider(id = "osm"): DiscoveryProvider {
  const p = REGISTRY[id];
  if (!p) throw new Error("UNKNOWN_PROVIDER");
  return p;
}