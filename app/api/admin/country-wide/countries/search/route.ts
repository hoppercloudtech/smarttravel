import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { toSlug } from "@/lib/utils";
import { guard } from "@/lib/countrywide/guards";
import { searchCountries } from "@/lib/countrywide/nominatim";

const schema = z.object({
  q: z.string().trim().min(2).max(80).regex(/^[\p{L}\p{M}\s.'’\-()]+$/u, "Invalid characters"),
});

export async function GET(req: NextRequest) {
  const g = await guard(req, "SUPER_ADMIN", false, { name: "cw-search", max: 10, windowMs: 60_000 });
  if (!g.ok) return g.res;

  const parsed = schema.safeParse({ q: req.nextUrl.searchParams.get("q") ?? "" });
  if (!parsed.success) return NextResponse.json({ error: "Enter a country name (letters only, 2–80 characters)." }, { status: 400 });

  try {
    const found = await searchCountries(parsed.data.q);
    const suggestions = await Promise.all(
      found.map(async (s) => {
        const slugs = [...new Set(s.names.map(toSlug).filter(Boolean))];
        const existing = slugs.length ? await prisma.country.findFirst({ where: { slug: { in: slugs } }, select: { id: true, name: true } }) : null;
        const open = s.countryCode
          ? await prisma.countryIngestionRun.findUnique({ where: { openKey: s.countryCode.toLowerCase() }, select: { id: true, status: true } })
          : null;
        return { osmRef: s.osmRef, name: s.name, displayName: s.displayName, countryCode: s.countryCode, existingCountry: existing, openRun: open };
      })
    );
    return NextResponse.json({ suggestions });
  } catch (e) {
    console.error("[CW] country search failed:", e instanceof Error ? e.message : "error");
    return NextResponse.json({ error: "Country lookup is unavailable right now. Try again shortly." }, { status: 502 });
  }
}