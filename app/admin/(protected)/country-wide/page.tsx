import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { CW, ALL_CATEGORIES, DEFAULT_CATEGORIES } from "@/lib/countrywide/config";
import { currentRole } from "@/lib/countrywide/guards";
import { CATEGORY_CONFIG } from "@/lib/categories";
import { StartForm } from "@/components/admin/country-wide/start-form";
import { StatusBadge } from "@/components/admin/country-wide/status-badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, Thead, Th, Td } from "@/components/ui/table";

export const dynamic = "force-dynamic";

export default async function CountryWidePage() {
  const role = await currentRole();
  const [runs, pendingReviews] = await Promise.all([
    prisma.countryIngestionRun.findMany({ orderBy: { createdAt: "desc" }, take: 30 }),
    prisma.placeDedupReview.count({ where: { status: "PENDING" } }),
  ]);
  const active = runs.filter((r) => ["PENDING", "PROCESSING", "PAUSED"].includes(r.status));
  const past = runs.filter((r) => !active.includes(r));

  const row = (r: (typeof runs)[number]) => (
    <tr key={r.id} className="hover:bg-surface-raised/50">
      <Td><Link href={`/admin/country-wide/${r.id}`} className="font-medium hover:text-gold-soft">{r.countryName}</Link></Td>
      <Td><StatusBadge status={r.status} /></Td>
      <Td className="text-muted">{r.dryRun ? "Dry run" : r.autoPublish ? "Live · auto-publish" : "Live · drafts only"}</Td>
      <Td className="text-muted">{r.phase}</Td>
      <Td className="text-muted">{r.createdAt.toLocaleString()}</Td>
    </tr>
  );

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl">Country-Wide Ingestion</h1>
          <p className="mt-1 text-sm text-muted">Independent engine: tiles an entire country, discovers places, de-duplicates against everything already on the site, and only publishes places with verified media. The existing ingestion keeps working unchanged.</p>
        </div>
        <Link href="/admin/country-wide/reviews" className="rounded-md border border-border px-3 py-2 text-sm hover:border-gold/50">
          Duplicate reviews {pendingReviews > 0 && <span className="ml-1 rounded bg-clay/20 px-1.5 text-clay">{pendingReviews}</span>}
        </Link>
      </div>

      {!CW.enabled() && (
        <div className="rounded-md border border-clay/40 bg-clay/10 px-4 py-3 text-sm text-clay">
          Disabled. Set <code>COUNTRYWIDE_ENABLED=true</code> in the environment to turn the engine on. Nothing runs until then.
        </div>
      )}

      <Card>
        <CardHeader><CardTitle>Start a country</CardTitle></CardHeader>
        <CardContent>
          {role === "SUPER_ADMIN" ? (
            <StartForm
              categories={ALL_CATEGORIES.map((c) => ({ value: c, label: CATEGORY_CONFIG[c].label }))}
              defaults={DEFAULT_CATEGORIES}
            />
          ) : (
            <p className="text-sm text-muted">Only a super admin can start or control country campaigns. You can view progress below.</p>
          )}
        </CardContent>
      </Card>

      <div className="space-y-3">
        <h2 className="font-display text-xl">Countries in progress</h2>
        <Table><Thead><tr><Th>Country</Th><Th>Status</Th><Th>Mode</Th><Th>Phase</Th><Th>Started</Th></tr></Thead><tbody>{active.map(row)}</tbody></Table>
        {active.length === 0 && <p className="text-sm text-muted">Nothing in progress.</p>}
      </div>

      <div className="space-y-3">
        <h2 className="font-display text-xl">Run history</h2>
        <Table><Thead><tr><Th>Country</Th><Th>Status</Th><Th>Mode</Th><Th>Phase</Th><Th>Started</Th></tr></Thead><tbody>{past.map(row)}</tbody></Table>
        {past.length === 0 && <p className="text-sm text-muted">No finished runs yet.</p>}
      </div>
    </div>
  );
}