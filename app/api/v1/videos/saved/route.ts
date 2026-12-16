import { NextRequest, NextResponse } from "next/server";
import { clientIp, jsonError, rateLimit } from "@/lib/api/guards";
import { attachViewer, resolveViewer } from "@/lib/viewer";
import { getSaved } from "@/lib/videoFeed/feed";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  if (!rateLimit(`saved:${clientIp(req)}`, 30, 60_000)) return jsonError(429, "Too many requests.");
  const viewer = resolveViewer(req);
  return attachViewer(NextResponse.json({ videos: await getSaved(viewer.viewerKey, 30) }, { headers: { "Cache-Control": "private, no-store" } }), viewer);
}