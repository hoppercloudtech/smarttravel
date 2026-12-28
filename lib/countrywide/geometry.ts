export type Ring = number[][]; // [lon, lat]
export type MultiPoly = Ring[][]; // polygons -> rings (first = outer) -> points
export type Bounds = { south: number; west: number; north: number; east: number };

export function toMultiPoly(g: any): MultiPoly | null {
  if (!g || typeof g !== "object") return null;
  if (g.type === "Polygon" && Array.isArray(g.coordinates)) return [g.coordinates];
  if (g.type === "MultiPolygon" && Array.isArray(g.coordinates)) return g.coordinates;
  return null;
}

export function bboxOfMulti(mp: MultiPoly): Bounds {
  let south = 90, north = -90, west = 180, east = -180;
  for (const poly of mp) for (const [x, y] of poly[0] ?? []) {
    if (y < south) south = y;
    if (y > north) north = y;
    if (x < west) west = x;
    if (x > east) east = x;
  }
  return { south, west, north, east };
}

export function ringBounds(ring: Ring): Bounds {
  let south = 90, north = -90, west = 180, east = -180;
  for (const [x, y] of ring) {
    if (y < south) south = y;
    if (y > north) north = y;
    if (x < west) west = x;
    if (x > east) east = x;
  }
  return { south, west, north, east };
}

export function pointInRing(x: number, y: number, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function pointInMulti(lon: number, lat: number, mp: MultiPoly): boolean {
  for (const poly of mp) {
    if (!poly[0] || !pointInRing(lon, lat, poly[0])) continue;
    let inHole = false;
    for (let h = 1; h < poly.length; h++) if (pointInRing(lon, lat, poly[h])) { inHole = true; break; }
    if (!inHole) return true;
  }
  return false;
}

function distPointSeg(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

export function distanceToMultiDeg(lon: number, lat: number, mp: MultiPoly): number {
  let best = Infinity;
  for (const poly of mp) for (const ring of poly) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const d = distPointSeg(lon, lat, ring[j][0], ring[j][1], ring[i][0], ring[i][1]);
      if (d < best) best = d;
    }
  }
  return best;
}

/** Inside the (simplified) country polygon, or within ~500 m of its edge to absorb the simplification. */
export function inCountry(lat: number, lon: number, mp: MultiPoly, tolDeg = 0.005): boolean {
  if (pointInMulti(lon, lat, mp)) return true;
  return distanceToMultiDeg(lon, lat, mp) <= tolDeg;
}

function segHitsRect(x1: number, y1: number, x2: number, y2: number, b: Bounds): boolean {
  let t0 = 0, t1 = 1;
  const dx = x2 - x1, dy = y2 - y1;
  const p = [-dx, dx, -dy, dy];
  const q = [x1 - b.west, b.east - x1, y1 - b.south, b.north - y1];
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) {
      if (q[i] < 0) return false;
    } else {
      const r = q[i] / p[i];
      if (p[i] < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
      else { if (r < t0) return false; if (r < t1) t1 = r; }
    }
  }
  return true;
}

/** Does a rectangle touch a polygon's outer ring (or lie fully inside it)? */
export function rectIntersectsRing(rect: Bounds, ring: Ring): boolean {
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    if (segHitsRect(ring[j][0], ring[j][1], ring[i][0], ring[i][1], rect)) return true;
  }
  return pointInRing((rect.west + rect.east) / 2, (rect.south + rect.north) / 2, ring);
}

export function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}