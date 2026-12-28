import { NextRequest, NextResponse } from "next/server";
import { CW } from "@/lib/countrywide/config";
import { cleanupRateLimits, cronAuthorized } from "@/lib/countrywide/guards";
import { tick, type Lane } from "@/lib/countrywide/engine";

export const maxDuration = 60;

// Discovery and enrichment can be scheduled independently:
//   /api/cron/country-wide?lane=discovery   (every 1–2 min while a run is active)
//   /api/cron/country-wide?lane=media       (every 5–15 min)
// No lane = both. Concurrent calls are harmless (run/task/media leases).
export async function POST(req: NextRequest) {
  if (!cronAuthorized(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!CW.enabled()) return NextResponse.json({ skipped: "disabled" });

  const q = req.nextUrl.searchParams.get("lane");
  const lane: Lane = q === "media" || q === "discovery" ? q : "all";
  const res = await tick({ lane });
  if (Math.random() < 0.02) await cleanupRateLimits().catch(() => {});
  return NextResponse.json(res);
}

export async function GET(req: NextRequest) {
  return POST(req);
}