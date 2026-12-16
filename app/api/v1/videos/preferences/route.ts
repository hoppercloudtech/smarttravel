import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { CATEGORY_CONFIG } from "@/lib/categories";
import { clientIp, jsonError, rateLimit } from "@/lib/api/guards";
import { attachViewer, resolveViewer } from "@/lib/viewer";

export const dynamic = "force-dynamic";

const put = z.object({
  categories: z.array(z.enum(Object.keys(CATEGORY_CONFIG) as [string, ...string[]])).max(8),
  countries: z.array(z.string().regex(/^[a-z0-9-]{2,40}$/)).max(8),
});

export async function GET(req: NextRequest) {
  if (!rateLimit(`pref:${clientIp(req)}`, 60, 60_000)) return jsonError(429, "Too many requests.");
  const viewer = resolveViewer(req);
  const [prefs, countries] = await Promise.all([
    prisma.viewerAffinity.findMany({ where: { viewerKey: viewer.viewerKey, dimension: "PREF" }, select: { key: true } }),
    prisma.country.findMany({ where: { isActive: true }, orderBy: { name: "asc" }, select: { slug: true, name: true } }),
  ]);
  const res = NextResponse.json({
    categories: prefs.filter((p) => p.key.startsWith("CATEGORY:")).map((p) => p.key.slice(9)),
    countries: prefs.filter((p) => p.key.startsWith("COUNTRY:")).map((p) => p.key.slice(8)),
    options: {
      categories: Object.entries(CATEGORY_CONFIG).map(([key, c]) => ({ key, label: c.pluralLabel })),
      countries,
    },
  }, { headers: { "Cache-Control": "private, no-store" } });
  return attachViewer(res, viewer);
}

export async function PUT(req: NextRequest) {
  if (!rateLimit(`prefw:${clientIp(req)}`, 20, 60_000)) return jsonError(429, "Too many requests.");
  const p = put.safeParse(await req.json().catch(() => null));
  if (!p.success) return jsonError(400, "Invalid preferences.");
  const viewer = resolveViewer(req);
  const keys = [...p.data.categories.map((c) => `CATEGORY:${c}`), ...p.data.countries.map((c) => `COUNTRY:${c}`)];
  await prisma.$transaction([
    prisma.viewerAffinity.deleteMany({ where: { viewerKey: viewer.viewerKey, dimension: "PREF" } }),
    prisma.viewerAffinity.createMany({ data: keys.map((key) => ({ viewerKey: viewer.viewerKey, dimension: "PREF", key, score: 1 })) }),
  ]);
  return attachViewer(NextResponse.json({ ok: true }), viewer);
}