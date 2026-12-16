import { NextRequest, NextResponse } from "next/server";
import { clientIp, jsonError, rateLimit } from "@/lib/api/guards";
import { attachViewer, resolveViewer } from "@/lib/viewer";
import { eventsSchema, ingestEvents } from "@/lib/videoFeed/events";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  if (!rateLimit(`ev:${clientIp(req)}`, 60, 60_000)) return jsonError(429, "Too many requests.");
  const raw = await req.text();
  if (raw.length > 20_000) return jsonError(413, "Payload too large.");
  let json: unknown;
  try { json = JSON.parse(raw); } catch { return jsonError(400, "Invalid JSON."); }
  const p = eventsSchema.safeParse(json);
  if (!p.success) return jsonError(400, "Invalid events.");
  const viewer = resolveViewer(req);
  const out = await ingestEvents(viewer.viewerKey, p.data.events);
  return attachViewer(NextResponse.json(out), viewer);
}