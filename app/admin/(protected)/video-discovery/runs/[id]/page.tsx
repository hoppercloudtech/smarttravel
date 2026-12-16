import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, Thead, Th, Td } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";

export const dynamic = "force-dynamic";
const TONE = { FOUND: "teal", NO_NEW: "muted", NONE_FOUND: "gold", FAILED: "clay" } as const;

export default async function RunDetail({ params }: { params: { id: string } }) {
  const run = await prisma.videoDiscoveryRun.findUnique({ where: { id: params.id }, include: { items: { orderBy: { createdAt: "desc" }, take: 300 } } });
  if (!run) notFound();
  const err = (run.errorSummary ?? {}) as { counts?: Record<string, number>; disabled?: string[] };

  return (
    <div className="space-y-6">
      <Link href="/admin/video-discovery" className="text-sm text-muted hover:text-gold-soft">← Video discovery</Link>
      <div>
        <h1 className="font-display text-2xl">{run.name}</h1>
        <p className="mt-1 text-sm text-muted">{run.status} · started {run.startedAt.toLocaleString()} {run.finishedAt ? `· finished ${run.finishedAt.toLocaleString()}` : ""} · by {run.initiatedBy ?? "—"}</p>
        {run.stopReason && <p className="mt-1 text-sm text-clay">{run.stopReason}</p>}
      </div>
      <Card><CardContent className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">
        <div><div className="text-xs text-muted">Processed</div>{run.processed}/{run.totalQueued}</div>
        <div><div className="text-xs text-muted">Places found</div>{run.placesFound}</div>
        <div><div className="text-xs text-muted">Discovered / added</div>{run.videosDiscovered} / {run.videosAdded}</div>
        <div><div className="text-xs text-muted">Duplicates skipped</div>{run.duplicatesSkipped}</div>
        <div><div className="text-xs text-muted">Unavailable / failed</div>{run.unavailableCount} / {run.failedCount}</div>
        <div><div className="text-xs text-muted">ShortsIntel credits</div>{run.shortsIntelCredits}</div>
        <div><div className="text-xs text-muted">YouTube units</div>{run.youtubeUnits}</div>
        <div><div className="text-xs text-muted">Platforms</div>{run.platforms.join(", ")}</div>
      </CardContent></Card>
      {(err.counts && Object.keys(err.counts).length > 0) || err.disabled?.length ? (
        <Card><CardHeader><CardTitle>Provider problems</CardTitle></CardHeader><CardContent className="space-y-1 text-sm">
          {err.disabled?.length ? <p className="text-clay">Disabled during this run: {err.disabled.join(", ")}</p> : null}
          {Object.entries(err.counts ?? {}).map(([k, v]) => <p key={k} className="text-muted">{k}: {v}</p>)}
        </CardContent></Card>
      ) : null}
      <Table>
        <Thead><tr><Th>Place</Th><Th>Platform</Th><Th>Outcome</Th><Th>Discovered</Th><Th>Added</Th><Th>Credits</Th><Th>Note</Th></tr></Thead>
        <tbody>
          {run.items.map((i) => (
            <tr key={i.id}>
              <Td><Link href={`/admin/places/${i.placeId}`} className="hover:text-gold-soft">{i.placeName}</Link></Td>
              <Td>{i.platform}</Td><Td><Badge tone={TONE[i.outcome as keyof typeof TONE] ?? "muted"}>{i.outcome}</Badge></Td>
              <Td>{i.discovered}</Td><Td>{i.added}</Td><Td>{i.credits}</Td><Td className="text-xs text-muted">{i.message}</Td>
            </tr>
          ))}
        </tbody>
      </Table>
    </div>
  );
}