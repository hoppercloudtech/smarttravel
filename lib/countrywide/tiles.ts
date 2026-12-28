import { CW } from "./config";
import { ringBounds, rectIntersectsRing, type Bounds, type MultiPoly } from "./geometry";

export type AdminArea = { level: number; name: string; bbox: [number, number, number, number] }; // s,w,n,e
export type AdminPathItem = { level: number; name: string };

const r6 = (n: number) => Math.round(n * 1e6) / 1e6;

/** Covers every polygon part (mainland and islands) with a grid. Enlarges the cell size if the country needs too many tiles. */
export function generateTiles(mp: MultiPoly, size: number): { tiles: Bounds[]; size: number } {
  const parts = mp.filter((p) => p[0] && p[0].length > 2).map((p) => ({ ring: p[0], bb: ringBounds(p[0]) }));
  let s = size;
  for (let k = 0; k < 4; k++) {
    let est = 0;
    for (const p of parts) {
      est += (Math.ceil(p.bb.north / s) - Math.floor(p.bb.south / s) + 1) * (Math.ceil(p.bb.east / s) - Math.floor(p.bb.west / s) + 1);
    }
    if (est <= CW.maxTiles) break;
    s *= 2;
  }

  const seen = new Map<string, Bounds>();
  for (const p of parts) {
    // ceil(...) - 1 keeps a polygon edge that lies exactly on a grid line from spawning an extra empty row/column
    const i0 = Math.floor(p.bb.south / s), i1 = Math.max(i0, Math.ceil(p.bb.north / s) - 1);
    const j0 = Math.floor(p.bb.west / s), j1 = Math.max(j0, Math.ceil(p.bb.east / s) - 1);
    for (let i = i0; i <= i1; i++) {
      for (let j = j0; j <= j1; j++) {
        const key = `${i}:${j}`;
        if (seen.has(key)) continue;
        const rect: Bounds = { south: r6(i * s), north: r6((i + 1) * s), west: r6(j * s), east: r6((j + 1) * s) };
        if (rectIntersectsRing(rect, p.ring)) seen.set(key, rect);
      }
    }
  }
  return { tiles: [...seen.values()], size: s };
}

export function splitBounds(b: Bounds): Bounds[] {
  const mLat = r6((b.south + b.north) / 2), mLon = r6((b.west + b.east) / 2);
  return [
    { south: b.south, north: mLat, west: b.west, east: mLon },
    { south: b.south, north: mLat, west: mLon, east: b.east },
    { south: mLat, north: b.north, west: b.west, east: mLon },
    { south: mLat, north: b.north, west: mLon, east: b.east },
  ];
}

/** Smallest admin area per level whose bounds contain the tile centre. Approximate: labels only, never used for coverage logic. */
export function attachAdmin(tile: Bounds, admins: AdminArea[]): AdminPathItem[] {
  const lat = (tile.south + tile.north) / 2, lon = (tile.west + tile.east) / 2;
  const byLevel = new Map<number, { name: string; area: number }>();
  for (const a of admins) {
    const [s, w, n, e] = a.bbox;
    if (lat < s || lat > n || lon < w || lon > e) continue;
    const area = (n - s) * (e - w);
    const cur = byLevel.get(a.level);
    if (!cur || area < cur.area) byLevel.set(a.level, { name: a.name, area });
  }
  return [...byLevel.entries()].sort((a, b) => a[0] - b[0]).map(([level, v]) => ({ level, name: v.name }));
}