import Link from "next/link";
import { notFound } from "next/navigation";
import { CheckCircle2, Clock, Copy, FileWarning, ImageOff, Layers, MapPin, Sparkles, XCircle } from "lucide-react";
import { prisma } from "@/lib/prisma";
import { CATEGORY_CONFIG } from "@/lib/categories";
import { currentRole } from "@/lib/countrywide/guards";
import { getAwaitingMedia, getCoverage, getRunStats } from "@/lib/countrywide/stats";
import { StatCard } from "@/components/admin/stat-card";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, Thead, Th, Td } from "@/components/ui/table";
import { RunControls } from "@/components/admin/country-wide/run-controls";
import { CoverageTree } from "@/components/admin/country-wide/coverage-tree";
import { StatusBadge } from "@/components/admin/country-wide/status-badge";
import type { PlaceCategory } from "@prisma/client";

export const dynamic = "force-dynamic";

const OUTCOMES = ["", "CREATED", "MATCHED", "REVIEW", "WOULD_CREATE", "WOULD_MATCH", "WOULD_REVIEW", "REJECTED", "FAILED"];

export default async function RunPage({ params, searchParams }: { params: { runId: string }; searchParams: { outcome?: string } }) {
  const run = await prisma.countryIngestionRun.findUnique({ where: { id: params.runId } });
  if (!run) notFound();
  const outcome = OUTCOMES.includes(searchParams.outcome ?? "") ? (searchParams.outcome ?? "") : "";

  const role = await currentRole();
  const [s, coverage, failedTasks, cands, awaiting] = await Promise.all([
    getRunStats(run.id),
    getCoverage(run.id),
    prisma.countryGeoTask.findMany({ where: { runId: run.id, status: "FAILED" }, take: 50, orderBy: { south: "asc" } }),
    prisma.countryPlaceCandidate.findMany({ where: { runId: run.id, ...(outcome ? { outcome } : { outcome: { not: "STAGED" } }) }, orderBy: { processedAt: "desc" }, take: 40 }),
    getAwaitingMedia(run.id),
  ]);
  const adminCount = Array.isArray(run.adminAreas) ? run.adminAreas.length : 0;

  return (
    <div className="space-y-8">
      <div>
        <Link href="/admin/country-wide" className="text-xs text-gold-soft hover:underline">← All countries</Link>
        <div className="mt-1 flex flex-wrap items-center gap-3">
          <h1 className="font-display text-2xl">{run.countryName}</h1>
          <StatusBadge status={run.status} />
          <span className="text-xs text-muted">{run.dryRun ? "DRY RUN — nothing is written to places" : run.autoPublish ? "Live · auto-publish on" : "Live · drafts only"}</span>
        </div>
        {run.lastError && <p className="mt-1 text-xs text-clay">{run.lastError}</p>}
      </div>

      {role === "SUPER_ADMIN" && (
        <RunControls runId={run.id} status={run.status} hasFailed={s.areas.failed > 0 || s.candidates.failed > 0} autoPublish={run.autoPublish} dryRun={run.dryRun} />
      )}

      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <StatCard label="Geographic areas" value={s.areas.total} icon={Layers} tone="gold" />
        <StatCard label="Processed" value={s.areas.processed} icon={CheckCircle2} tone="teal" />
        <StatCard label="Remaining" value={s.areas.remaining} icon={Clock} tone="gold" />
        <StatCard label="Failed areas" value={s.areas.failed} icon={XCircle} tone="clay" />
        <StatCard label="Places discovered" value={s.candidates.total} icon={MapPin} tone="gold" />
        <StatCard label={run.dryRun ? "Would create" : "New places created"} value={run.dryRun ? s.candidates.wouldCreate : s.candidates.created} icon={Sparkles} tone="teal" />
        <StatCard label={run.dryRun ? "Would match existing" : "Existing matched"} value={run.dryRun ? s.candidates.wouldMatch : s.candidates.matched} icon={Copy} tone="gold" />
        <StatCard label="Duplicates prevented" value={s.candidates.duplicatesPrevented} icon={Copy} tone="teal" />
        <StatCard label="Awaiting review" value={run.dryRun ? s.candidates.wouldReview : s.candidates.review} icon={FileWarning} tone="clay" />
        <StatCard label="Awaiting media" value={s.places.awaitingMedia} icon={ImageOff} tone="clay" />
        <StatCard label="Published" value={s.places.published} icon={CheckCircle2} tone="teal" />
        <StatCard label="Remaining in draft" value={s.places.remainingDraft} icon={Clock} tone="gold" />
      </div>
      <p className="text-xs text-muted">
        {adminCount} administrative areas found (labels only) · {s.areas.split} tiles split after timeouts or dense results · {s.candidates.outsideBorder} results outside the border ignored · {s.places.noMediaFound} places with no media found yet.
        {s.pendingReviews > 0 && <> <Link href="/admin/country-wide/reviews" className="text-gold-soft hover:underline">{s.pendingReviews} duplicate reviews pending</Link>.</>}
      </p>

      <Card>
        <CardHeader><CardTitle>Category progress</CardTitle></CardHeader>
        <CardContent className="p-0">
          <Table className="border-0">
            <Thead><tr><Th>Category</Th><Th>Discovered</Th><Th>Created</Th><Th>Matched</Th><Th>Review</Th><Th>Rejected</Th></tr></Thead>
            <tbody>
              {s.byCategory.map(({ category, row }) => {
                const total = Object.values(row).reduce((a, b) => a + b, 0);
                const n = (...k: string[]) => k.reduce((a, x) => a + (row[x] ?? 0), 0);
                return (
                  <tr key={category}>
                    <Td className="font-medium">{CATEGORY_CONFIG[category as PlaceCategory].pluralLabel}</Td>
                    <Td>{total}</Td><Td>{n("CREATED", "WOULD_CREATE")}</Td><Td>{n("MATCHED", "WOULD_MATCH")}</Td><Td>{n("REVIEW", "WOULD_REVIEW")}</Td><Td>{n("REJECTED")}</Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
          {s.byCategory.length === 0 && <p className="p-5 text-sm text-muted">No places discovered yet.</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Geographic coverage</CardTitle><p className="mt-1 text-xs text-muted">Admin labels are approximate (tile centre inside an area's bounds). Coverage itself is by tiles.</p></CardHeader>
        <CardContent><CoverageTree nodes={coverage} /></CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Places awaiting media</CardTitle><p className="mt-1 text-xs text-muted">Drafts with no verified image or video yet. They stay drafts until media is verified.</p></CardHeader>
        <CardContent className="p-0">
          <Table className="border-0">
            <Thead><tr><Th>Place</Th><Th>Media status</Th><Th>Attempts</Th><Th>Next try</Th></tr></Thead>
            <tbody>
              {awaiting.map((a) => (
                <tr key={a.placeId}>
                  <Td><Link href={`/admin/places/${a.placeId}`} className="font-medium hover:text-gold-soft">{a.name}</Link></Td>
                  <Td className="text-muted">{a.mediaStatus.replace(/_/g, " ")}</Td>
                  <Td>{a.attempts}</Td>
                  <Td className="text-muted">{a.nextMediaAt.toLocaleString()}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
          {awaiting.length === 0 && <p className="p-5 text-sm text-muted">None.</p>}
        </CardContent>
      </Card>

      {failedTasks.length > 0 && (
        <Card>
          <CardHeader><CardTitle>Failed areas</CardTitle></CardHeader>
          <CardContent className="p-0">
            <Table className="border-0">
              <Thead><tr><Th>Area</Th><Th>Error</Th><Th>Attempts</Th><Th></Th></tr></Thead>
              <tbody>
                {failedTasks.map((t) => (
                  <tr key={t.id}>
                    <Td className="text-muted">{t.south.toFixed(2)}, {t.west.toFixed(2)} → {t.north.toFixed(2)}, {t.east.toFixed(2)}</Td>
                    <Td className="text-clay">{t.errorCode}</Td><Td>{t.attempts}</Td>
                    <Td><Link href={`/admin/country-wide/${run.id}/tasks/${t.id}`} className="text-gold-soft hover:underline">Details</Link></Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </CardContent>
        </Card>
      )}

      <div className="space-y-3">
        <h2 className="font-display text-xl">Decisions</h2>
        <div className="flex flex-wrap gap-2">
          {OUTCOMES.map((o) => (
            <Link key={o} href={o ? `?outcome=${o}` : "?"}
              className={"rounded-full border px-3 py-1 text-xs " + (outcome === o ? "border-gold bg-gold/15 text-gold-soft" : "border-border text-muted hover:border-gold/50")}>
              {o || "All evaluated"}
            </Link>
          ))}
        </div>
        <Table>
          <Thead><tr><Th>Place</Th><Th>Category</Th><Th>Outcome</Th><Th>Why</Th></tr></Thead>
          <tbody>
            {cands.map((c) => (
              <tr key={c.id}>
                <Td className="font-medium">{c.name}</Td>
                <Td className="text-muted">{CATEGORY_CONFIG[c.category].label}</Td>
                <Td>{c.placeId ? <Link href={`/admin/places/${c.placeId}`} className="text-gold-soft hover:underline">{c.outcome}</Link> : c.outcome}</Td>
                <Td className="text-muted">{c.reason ?? (c.matchTier ? `tier ${c.matchTier}` : "")}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
        {cands.length === 0 && <p className="text-sm text-muted">Nothing evaluated yet.</p>}
      </div>
    </div>
  );
}