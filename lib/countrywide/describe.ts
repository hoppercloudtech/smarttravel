import { prisma } from "@/lib/prisma";
import { userAgent } from "./config";
import { cleanPhone, cleanWebsite, writeAudit } from "./persist";
import { safeError } from "./guards";
import { waitForSlot } from "./throttle";

// Wikidata structured data is CC0 (no attribution required). Wikipedia article text is CC BY-SA and is deliberately NOT used.
const API = "https://www.wikidata.org/w/api.php";
const QID = /^Q\d{1,12}$/;

const clip = (v: string, n: number) => v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);

type Facts = { description?: string; website?: string; phone?: string };

async function fetchFacts(qid: string): Promise<Facts | null> {
  const slot = await waitForSlot("wikidata", 1000, 5000, 8000);
  if (!slot.ok) throw new Error("WIKIDATA_THROTTLED");
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15_000);
  try {
    const params = new URLSearchParams({
      action: "wbgetentities", ids: qid, props: "descriptions|claims", languages: "en", format: "json", origin: "*",
    });
    const res = await fetch(`${API}?${params}`, { headers: { "User-Agent": userAgent() }, signal: ctrl.signal, cache: "no-store" });
    if (!res.ok) throw new Error(`WIKIDATA_${res.status}`);
    const ent = (await res.json())?.entities?.[qid];
    if (!ent || ent.missing !== undefined) return null;

    const str = (prop: string): string | undefined => {
      for (const c of ent.claims?.[prop] ?? []) {
        const v = c?.mainsnak?.datavalue?.value;
        if (typeof v === "string" && v.trim()) return v;
      }
      return undefined;
    };
    const d = ent.descriptions?.en?.value;
    const description = typeof d === "string" && clip(d, 200).length >= 8 ? clip(d, 200) : undefined;
    return {
      description: description ? description.charAt(0).toUpperCase() + description.slice(1) : undefined,
      website: cleanWebsite(str("P856")), // official website
      phone: cleanPhone(str("P1329")),    // phone number
    };
  } finally {
    clearTimeout(timer);
  }
}

/** Fills BLANK description/website/phone from Wikidata for engine-created places linked to a Wikidata item by OSM. Never overwrites. */
export async function enrichFromWikidata(deadline: number, notes: string[], limit = 8) {
  const rows = await prisma.$queryRaw<{ placeId: string; wikidata: string; runId: string }[]>`
    SELECT m."placeId", m.wikidata, m."runId"
    FROM cw_place_meta m
    WHERE m.wikidata IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM cw_audit_log a WHERE a."placeId" = m."placeId" AND a.action = 'WIKIDATA')
      AND (SELECT count(*) FROM cw_audit_log a WHERE a."placeId" = m."placeId" AND a.action = 'WIKIDATA_ERROR') < 3
    ORDER BY m."discoveredAt" ASC
    LIMIT ${limit}`;

  for (const r of rows) {
    if (Date.now() > deadline - 6000) break;
    if (!QID.test(r.wikidata)) {
      await writeAudit(prisma, { action: "WIKIDATA", placeId: r.placeId, runId: r.runId, detail: { skipped: "bad_id" } });
      continue;
    }
    try {
      const facts = await fetchFacts(r.wikidata);
      const p = await prisma.place.findUnique({ where: { id: r.placeId }, select: { description: true, website: true, phone: true } });
      if (!p) continue;
      const data: { description?: string; website?: string; phone?: string } = {};
      if (facts?.description && !p.description?.trim()) data.description = facts.description;
      if (facts?.website && !p.website?.trim()) data.website = facts.website;
      if (facts?.phone && !p.phone?.trim()) data.phone = facts.phone;
      if (Object.keys(data).length) await prisma.place.update({ where: { id: r.placeId }, data });
      await writeAudit(prisma, {
        action: "WIKIDATA", placeId: r.placeId, runId: r.runId,
        detail: { qid: r.wikidata, filled: Object.keys(data), license: "CC0" },
      });
    } catch (e) {
      console.error("[CW wikidata]", safeError(e));
      await writeAudit(prisma, { action: "WIKIDATA_ERROR", placeId: r.placeId, runId: r.runId, detail: { error: safeError(e) } });
      notes.push("wikidata_error");
    }
  }
}