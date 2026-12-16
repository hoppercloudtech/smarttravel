import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, rateLimit, requireAdmin, sameOrigin } from "@/lib/api/guards";
import { ADMIN_MODES, ALL_PLATFORMS } from "@/lib/videoDiscovery/types";
import { processRun, retryPlace, startRun, stopRun } from "@/lib/videoDiscovery/engine";
import { bustFeedCache } from "@/lib/videoDiscovery/library";

export const maxDuration = 60;

const platform = z.enum(["TIKTOK", "INSTAGRAM", "YOUTUBE"]);
const schemas = {
  start: z.object({ mode: z.enum(ADMIN_MODES as [string, ...string[]]), platform: z.union([platform, z.literal("ALL")]).default("ALL") }),
  process: z.object({ runId: z.string().min(10).max(40) }),
  stop: z.object({ runId: z.string().min(10).max(40) }),
  "retry-place": z.object({ placeId: z.string().min(10).max(40), platforms: z.array(platform).max(3).optional() }),
  settings: z.object({
    targetPerPlatform: z.number().int().min(1).max(10),
    enabledPlatforms: z.array(platform).max(3),
    shortsIntelEnabled: z.boolean(),
    shortsIntelDailyCredits: z.number().int().min(0).max(100_000),
    youtubeFallbackEnabled: z.boolean(),
    minRelevance: z.number().min(1).max(8),
    firstMissRetryDays: z.number().int().min(1).max(365),
    noneFoundRetryDays: z.number().int().min(1).max(365),
    topupRetryDays: z.number().int().min(1).max(365),
    missesBeforeNoneFound: z.number().int().min(1).max(10),
    verifyBatchSize: z.number().int().min(0).max(100),
    verifyEveryDays: z.number().int().min(1).max(365),
  }).partial(),
  "set-video-status": z.object({ videoId: z.string().min(10).max(40), status: z.enum(["ACTIVE", "HIDDEN", "REMOVED"]) }),
} as const;

export async function POST(req: NextRequest, { params }: { params: { action: string } }) {
  if (!sameOrigin(req)) return jsonError(403, "Bad origin.");
  const action = params.action as keyof typeof schemas;
  if (!(action in schemas)) return jsonError(404, "Unknown action.");

  const authz = await requireAdmin(action === "settings" ? "SUPER_ADMIN" : "EDITOR");
  if (!authz.ok) return authz.response;
  if (!rateLimit(`admin-vd:${authz.who}`, 120, 60_000)) return jsonError(429, "Too many requests.");

  const parsed = schemas[action].safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(400, "Invalid request.");
  const d = parsed.data as Record<string, any>;

  try {
    switch (action) {
      case "start": {
        const r = await startRun(d.mode, d.platform, authz.who);
        if (r.ok) return NextResponse.json({ ok: true, run: r.run });
        if (r.reason === "already_running") return NextResponse.json({ ok: false, reason: r.reason, run: r.run, message: "A run is already using these platforms." }, { status: 409 });
        return NextResponse.json({ ok: false, reason: r.reason, message: r.reason === "no_platforms" ? "No enabled provider for this scope." : "No places match this action right now." });
      }
      case "process": {
        const { done, run } = await processRun(d.runId, { maxPairs: 10, budgetMs: Number(process.env.VIDEO_CHUNK_MS ?? 30_000) });
        return NextResponse.json({ done, run });
      }
      case "stop":
        return NextResponse.json({ run: await stopRun(d.runId) });
      case "retry-place":
        return NextResponse.json(await retryPlace(d.placeId, d.platforms, authz.who));
      case "settings": {
        if (d.enabledPlatforms) d.enabledPlatforms = d.enabledPlatforms.filter((p: string) => (ALL_PLATFORMS as string[]).includes(p));
        await prisma.videoDiscoverySettings.upsert({ where: { id: "default" }, update: d, create: { id: "default", ...d } });
        return NextResponse.json({ ok: true });
      }
      case "set-video-status": {
        // Takedown / restore. Place records are never touched.
        await prisma.libraryVideo.update({ where: { id: d.videoId }, data: { status: d.status } });
        bustFeedCache();
        return NextResponse.json({ ok: true });
      }
    }
  } catch (e) {
    console.error(`[VideoDiscovery] admin ${action} failed:`, e instanceof Error ? e.message : "unknown");
    return jsonError(500, "The action failed. Check the server logs.");
  }
}