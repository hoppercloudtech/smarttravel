import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { guard } from "@/lib/countrywide/guards";
import { resolveReview } from "@/lib/countrywide/review";

const schema = z.object({ decision: z.enum(["MERGE", "SEPARATE"]) });

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const g = await guard(req, "EDITOR", true, { name: "cw-resolve", max: 60, windowMs: 60_000 });
  if (!g.ok) return g.res;
  if (!z.string().cuid().safeParse(params.id).success) return NextResponse.json({ error: "Invalid id." }, { status: 400 });
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid decision." }, { status: 400 });

  const r = await resolveReview(params.id, parsed.data.decision, g.userId);
  return NextResponse.json(r, { status: r.ok ? 200 : 409 });
}