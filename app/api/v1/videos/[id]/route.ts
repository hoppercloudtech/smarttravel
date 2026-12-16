import { NextRequest, NextResponse } from "next/server";
import { clientIp, jsonError, rateLimit } from "@/lib/api/guards";
import { attachViewer, resolveViewer } from "@/lib/viewer";
import { getVideoById } from "@/lib/videoFeed/feed";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  if (!rateLimit(`video:${clientIp(req)}`, 120, 60_000)) return jsonError(429, "Too many requests.");
  if (!/^[\w-]{10,40}$/.test(params.id)) return jsonError(400, "Invalid id.");
  const viewer = resolveViewer(req);
  const video = await getVideoById(params.id, viewer.viewerKey);
  if (!video) return jsonError(404, "Not found.");
  return attachViewer(NextResponse.json({ video }, { headers: { "Cache-Control": "private, no-store" } }), viewer);
}