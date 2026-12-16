import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { syncLegacyBatch, bustFeedCache } from "@/lib/videoDiscovery/library";
import { verifyLibrary } from "@/lib/videoDiscovery/verify";

export const maxDuration = 60;

function authorized(req: NextRequest): boolean {
  const auth = req.headers.get("authorization");
  const tokens = [process.env.INTERNAL_SERVICE_TOKEN, process.env.CRON_SECRET].filter(Boolean) as string[];
  return tokens.some((t) => auth === `Bearer ${t}`);
}

export async function POST(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const day = 86_400_000;

  // 1. keep the library in step with the existing YouTube cron (idempotent mirror, bounded per call)
  let after: string | null = null, mirrored = 0;
  for (let i = 0; i < 5; i++) {
    const b = await syncLegacyBatch(after, 300);
    mirrored += b.created; after = b.lastId;
    if (b.count < 300) break;
  }

  // 2. verification of stale videos (budget-limited)
  const verify = await verifyLibrary();

  // 3. retention + housekeeping
  const [events, states, affinity, reactions, runItems] = await Promise.all([
    prisma.videoEvent.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 90 * day) } } }),
    prisma.viewerVideoState.deleteMany({ where: { lastSeenAt: { lt: new Date(Date.now() - 180 * day) } } }),
    prisma.viewerAffinity.deleteMany({ where: { updatedAt: { lt: new Date(Date.now() - 180 * day) } } }),
    prisma.viewerReaction.deleteMany({ where: { viewerKey: { startsWith: "a:" }, createdAt: { lt: new Date(Date.now() - 365 * day) } } }),
    prisma.videoDiscoveryRunItem.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 90 * day) } } }),
  ]);
  bustFeedCache();
  return NextResponse.json({ mirrored, verify, purged: { events: events.count, viewerStates: states.count, affinity: affinity.count, reactions: reactions.count, runItems: runItems.count } });
}
export const GET = POST;