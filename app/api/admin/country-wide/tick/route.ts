import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { guard } from "@/lib/countrywide/guards";
import { tick } from "@/lib/countrywide/engine";

export const maxDuration = 60;

const schema = z.object({ runId: z.string().cuid().optional(), lane: z.enum(["all", "discovery", "media"]).optional() });

export async function POST(req: NextRequest) {
  const g = await guard(req, "SUPER_ADMIN", true, { name: "cw-tick", max: 40, windowMs: 60_000 });
  if (!g.ok) return g.res;
  const parsed = schema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "Invalid input." }, { status: 400 });
  try {
    return NextResponse.json(await tick(parsed.data));
  } catch (e) {
    console.error("[CW] tick failed:", e instanceof Error ? e.message.slice(0, 120) : "error");
    return NextResponse.json({ error: "Tick failed. Check the server logs." }, { status: 500 });
  }
}