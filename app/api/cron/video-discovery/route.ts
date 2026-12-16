import { NextRequest, NextResponse } from "next/server";
import { finishRun, processRun, startRun } from "@/lib/videoDiscovery/engine";

export const maxDuration = 60;

// Same Bearer pattern as your other cron routes.
function authorized(req: NextRequest): boolean {
  const auth = req.headers.get("authorization");
  const tokens = [process.env.INTERNAL_SERVICE_TOKEN, process.env.CRON_SECRET].filter(Boolean) as string[];
  return tokens.some((t) => auth === `Bearer ${t}`);
}

export async function POST(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const started = await startRun("SCHEDULED", "ALL", "cron");
  if (!started.ok) return NextResponse.json({ skipped: started.reason });

  const batch = Math.min(60, Math.max(1, Number(req.nextUrl.searchParams.get("limit")) || Number(process.env.VIDEO_CRON_BATCH ?? 20)));
  const { done, run } = await processRun(started.run.id, { maxPairs: batch, budgetMs: Number(process.env.VIDEO_CHUNK_MS ?? 30_000) });
  const final = done ? run : await finishRun(started.run.id, "COMPLETED", "Batch limit reached; the rest continues on the next run");
  return NextResponse.json({ run: final });
}
export const GET = POST;