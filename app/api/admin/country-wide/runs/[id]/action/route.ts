import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { guard } from "@/lib/countrywide/guards";
import { ALL_CATEGORIES } from "@/lib/countrywide/config";
import { startRun } from "@/lib/countrywide/runs";

const schema = z.object({
  osmRef: z.string().regex(/^(relation|way|node)\/\d{1,12}$/),
  categories: z.array(z.enum(ALL_CATEGORIES as unknown as [string, ...string[]])).min(1).max(8),
  dryRun: z.boolean().default(true),
  autoPublish: z.boolean().default(false),
  tileSize: z.number().min(0.25).max(1).default(0.5),
});

export async function POST(req: NextRequest) {
  const g = await guard(req, "SUPER_ADMIN", true, { name: "cw-start", max: 5, windowMs: 10 * 60_000 });
  if (!g.ok) return g.res;

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid input." }, { status: 400 });
  const d = parsed.data;

  const result = await startRun(
    { osmRef: d.osmRef, categories: [...new Set(d.categories)] as never, dryRun: d.dryRun, autoPublish: d.dryRun ? false : d.autoPublish, tileSize: d.tileSize },
    g.userId
  );
  if (result.ok) return NextResponse.json({ ok: true, runId: result.run.id });
  if (result.code === "already_open") {
    return NextResponse.json({ ok: false, error: "A run for this country is already open.", runId: result.runId }, { status: 409 });
  }
  if (result.code === "too_many") {
    return NextResponse.json({ ok: false, error: "Too many open campaigns. Finish or pause one first." }, { status: 429 });
  }
  return NextResponse.json({ ok: false, error: "Couldn't load that country from OpenStreetMap. Try again shortly." }, { status: 502 });
}