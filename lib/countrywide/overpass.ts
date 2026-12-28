import { CW, userAgent } from "./config";
import type { OsmElement } from "./osmTags";
import type { AdminArea } from "./tiles";
import { blockProvider, waitForSlot } from "./throttle";

export type OverpassCode = "TIMEOUT" | "RATE_LIMIT" | "SERVER" | "PARSE" | "NETWORK" | "THROTTLED";
export class OverpassError extends Error {
  constructor(public code: OverpassCode, public waitMs = 0) {
    super(code);
  }
}

export async function runQuery(ql: string, abortMs = CW.overpassAbortMs, maxWaitMs = 12_000): Promise<OsmElement[]> {
  const slot = await waitForSlot("overpass", CW.overpassGapMs, CW.overpassDailyCap, maxWaitMs);
  if (!slot.ok) throw new OverpassError("THROTTLED", slot.waitMs);

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), abortMs);
  let res: Response;
  try {
    res = await fetch(CW.overpassUrl, {
      method: "POST",
      body: new URLSearchParams({ data: ql }),
      headers: { "User-Agent": userAgent() },
      signal: ctrl.signal,
      cache: "no-store",
    });
  } catch (e) {
    throw new OverpassError((e as Error).name === "AbortError" ? "TIMEOUT" : "NETWORK");
  } finally {
    clearTimeout(timer);
  }

  if (res.status === 429) {
    await blockProvider("overpass", 5 * 60_000);
    throw new OverpassError("RATE_LIMIT");
  }
  if (res.status === 504) throw new OverpassError("TIMEOUT");
  if (res.status >= 500) {
    await blockProvider("overpass", 60_000);
    throw new OverpassError("SERVER");
  }
  if (!res.ok) throw new OverpassError("SERVER");

  let json: any;
  try {
    json = JSON.parse(await res.text());
  } catch {
    throw new OverpassError("PARSE"); // Overpass sometimes returns an HTML/XML error with HTTP 200
  }
  // Overpass answers 200 with a partial result and a "remark" when it ran out of time/memory.
  if (typeof json.remark === "string" && /runtime error|timed out|out of memory/i.test(json.remark)) {
    throw new OverpassError("TIMEOUT");
  }
  return (json.elements ?? []) as OsmElement[];
}

/** Best-effort admin hierarchy (bounds only, no geometry). Callers must tolerate failure. */
export async function fetchAdminAreas(relationId: number): Promise<AdminArea[]> {
  const ql =
    `[out:json][timeout:50];\narea(${3_600_000_000 + relationId})->.c;\n` +
    `rel(area.c)["boundary"="administrative"]["admin_level"~"^${CW.adminLevels}$"]["name"];\nout tags bb;`;
  const els = await runQuery(ql, 52_000, 12_000);
  const out: AdminArea[] = [];
  for (const el of els) {
    const b = el.bounds;
    const level = Number(el.tags?.admin_level);
    if (!b || !el.tags?.name || !Number.isFinite(level)) continue;
    out.push({ level, name: el.tags.name, bbox: [b.minlat, b.minlon, b.maxlat, b.maxlon] });
  }
  return out;
}