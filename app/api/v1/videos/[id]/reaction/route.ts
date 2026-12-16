import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { clientIp, jsonError, rateLimit } from "@/lib/api/guards";
import { attachViewer, resolveViewer } from "@/lib/viewer";
import { bumpAffinity, videoContext } from "@/lib/videoFeed/events";

export const dynamic = "force-dynamic";
const body = z.object({ kind: z.enum(["LIKE", "SAVE"]), active: z.boolean() });

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  if (!rateLimit(`rx:${clientIp(req)}`, 60, 60_000)) return jsonError(429, "Too many requests.");
  const p = body.safeParse(await req.json().catch(() => null));
  if (!p.success || !/^[\w-]{10,40}$/.test(params.id)) return jsonError(400, "Invalid request.");

  const viewer = resolveViewer(req);
  const ctx = (await videoContext([params.id])).get(params.id);
  if (!ctx) return jsonError(404, "Not found.");
  const { kind, active } = p.data;
  const key = { viewerKey_videoId_kind: { viewerKey: viewer.viewerKey, videoId: params.id, kind } };
  const exists = await prisma.viewerReaction.findUnique({ where: key });
  const field = kind === "LIKE" ? "likes" : "saves";

  if (active && !exists) {
    await prisma.$transaction([
      prisma.viewerReaction.create({ data: { viewerKey: viewer.viewerKey, videoId: params.id, kind } }),
      prisma.videoStat.upsert({ where: { videoId: params.id }, create: { videoId: params.id, [field]: 1 }, update: { [field]: { increment: 1 } } }),
      prisma.videoEvent.create({ data: { viewerKey: viewer.viewerKey, videoId: params.id, type: kind === "LIKE" ? "VIDEO_LIKE" : "VIDEO_SAVE" } }),
    ]);
    const w = kind === "LIKE" ? 3 : 4;
    await bumpAffinity(viewer.viewerKey, new Map([[`CATEGORY|${ctx.category}`, w], [`COUNTRY|${ctx.country}`, w], [`PLATFORM|${ctx.platform}`, w]]));
  } else if (!active && exists) {
    await prisma.$transaction([
      prisma.viewerReaction.delete({ where: key }),
      prisma.videoStat.updateMany({ where: { videoId: params.id, [field]: { gt: 0 } }, data: { [field]: { decrement: 1 } } }),
    ]);
  }
  return attachViewer(NextResponse.json({ ok: true, kind, active }), viewer);
}