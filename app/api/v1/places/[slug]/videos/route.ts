import { NextRequest, NextResponse } from "next/server";
import { clientIp, jsonError, rateLimit } from "@/lib/api/guards";
import { attachViewer, resolveViewer } from "@/lib/viewer";
import { getPlaceVideos } from "@/lib/videoFeed/feed";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, { params }: { params: { slug: string } }) {
  if (!rateLimit(`pv:${clientIp(req)}`, 60, 60_000)) return jsonError(429, "Too many requests.");
  if (!/^[a-z0-9-]{1,120}$/.test(params.slug)) return jsonError(400, "Invalid slug.");
  const viewer = resolveViewer(req);
  const videos = await getPlaceVideos(params.slug, viewer.viewerKey, 12);
  return attachViewer(NextResponse.json({ videos }, { headers: { "Cache-Control": "private, no-store" } }), viewer);
}