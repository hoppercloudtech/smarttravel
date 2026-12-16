import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { clientIp, jsonError, rateLimit } from "@/lib/api/guards";
import { attachViewer, resolveViewer } from "@/lib/viewer";
import { getFeed } from "@/lib/videoFeed/feed";

export const dynamic = "force-dynamic";

const q = z.object({
  limit: z.coerce.number().int().min(1).max(12).default(6),
  exclude: z.string().max(4000).optional(),
  category: z.enum(["HOTEL", "RESORT", "RESTAURANT", "AIRBNB", "GUEST_HOUSE", "APARTMENT", "CAMPSITE", "ATTRACTION"]).optional(),
  country: z.string().regex(/^[a-z0-9-]{2,40}$/).optional(),
  platform: z.enum(["TIKTOK", "INSTAGRAM", "YOUTUBE"]).optional(),
  format: z.enum(["SHORT", "LONG"]).optional(),
});

export async function GET(req: NextRequest) {
  if (!rateLimit(`feed:${clientIp(req)}`, 60, 60_000)) return jsonError(429, "Too many requests.");
  const p = q.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!p.success) return jsonError(400, "Invalid parameters.");
  const viewer = resolveViewer(req);
  const exclude = (p.data.exclude ?? "").split(",").filter((s) => /^[\w-]{10,40}$/.test(s)).slice(0, 150);
  const data = await getFeed({ viewerKey: viewer.viewerKey, limit: p.data.limit, exclude, filters: p.data });
  const res = NextResponse.json(data, { headers: { "Cache-Control": "private, no-store" } });
  return attachViewer(res, viewer);
}