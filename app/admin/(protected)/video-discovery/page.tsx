import Link from "next/link";
import { AlertTriangle, CheckCircle2, Clapperboard, Clock, Film, Layers, MapPin, ShieldAlert, Video, VideoOff, XCircle } from "lucide-react";
import { prisma } from "@/lib/prisma";
import { StatCard } from "@/components/admin/stat-card";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, Thead, Th, Td } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { VideoDiscoveryPanel } from "@/components/admin/video-discovery/panel";
import { RetryPlaceButton } from "@/components/admin/video-discovery/retry-place-button";
import { SettingsForm } from "@/components/admin/video-discovery/settings-form";
import { getActiveRun, toSnapshot } from "@/lib/videoDiscovery/engine";
import { getDashboard, getPlaceTable, type PlaceTableFilter } from "@/lib/videoDiscovery/stats";

export const dynamic = "force-dynamic";

const FILTERS: { key: PlaceTableFilter; label: string }[] = [
  { key: "", label: "All" }, { key: "zero", label: "No videos" }, { key: "has", label: "Has videos" }, { key: "unavailable", label: "Unavailable" }, { key: "failed", label: "Failed" },
];
const PLATFORMS = [{ key: "", label: "Any platform" }, { key: "TIKTOK", label: "TikTok" }, { key: "INSTAGRAM", label: "Instagram" }, { key: "YOUTUBE", label: "YouTube" }];
const TONE = { RUNNING: "gold", COMPLETED: "teal", PARTIALLY_COMPLETED: "gold", STOPPED: "clay", FAILED: "clay", PENDING: "muted" } as const;
const STATE_TONE = { FOUND: "teal", PENDING: "gold", NONE_FOUND: "muted", FAILED: "clay" } as const;
const fmt = (d: Date | null) => (d ? d.toLocaleDateString() : "—");
const PAGE_SIZE = 25;

export default async function VideoDiscoveryPage({ searchParams }: { searchParams: { q?: string; filter?: string; platform?: string; page?: string } }) {
  const q = (searchParams.q ?? "").trim().slice(0, 100);
  const filter = (FILTERS.some((f) => f.key === searchParams.filter) ? searchParams.filter ?? "" : "") as PlaceTableFilter;
  const platform = PLATFORMS.some((p) => p.key === searchParams.platform) ? searchParams.platform ?? "" : "";
  const page = Math.max(1, Number(searchParams.page) || 1);

  const [d, activeRun, runs, table] = await Promise.all([
    getDashboard(), getActiveRun(),
    prisma.videoDiscoveryRun.findMany({ orderBy: { startedAt: "desc" }, take: 10 }),
    getPlaceTable({ q, filter, platform, page, pageSize: PAGE_SIZE }),
  ]);
  const siLeft = Math.max(0, d.usage.shortsIntel.budget - d.usage.shortsIntel.today);
  const pages = Math.max(1, Math.ceil(table.total / PAGE_SIZE));
  const href = (patch: Record<string, string | number>) => {
    const next: Record<string, string> = { q, filter, platform, page: String(page), ...Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, String(v)])) };
    const qs = new URLSearchParams(Object.entries(next).filter(([, v]) => v && v !== "1" || false).filter(([, v]) => v));
    return `/admin/video-discovery${qs.toString() ? `?${qs}` : ""}`;
  };

  return (
    <div className="space-y-8">
      <div>
        <h1 className="font-display text-2xl">Video discovery</h1>
        <p className="mt-1 text-sm text-muted">One library for TikTok, Instagram and YouTube. ShortsIntel is the primary provider; the YouTube Data API is a fallback for YouTube.</p>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <StatCard label="Total videos" value={d.totalVideos} icon={Clapperboard} tone="gold" />
        <StatCard label="Published places" value={d.places.total} icon={MapPin} tone="gold" />
        <StatCard label="TikTok" value={d.platform.TIKTOK} icon={Video} tone="teal" />
        <StatCard label="Instagram" value={d.platform.INSTAGRAM} icon={Video} tone="teal" />
        <StatCard label="YouTube" value={d.platform.YOUTUBE} icon={Video} tone="teal" />
        <StatCard label="Short" value={d.format.SHORT} icon={Film} tone="gold" />
        <StatCard label="Long" value={d.format.LONG} icon={Film} tone="gold" />
        <StatCard label="Via ShortsIntel" value={d.provider.SHORTSINTEL} icon={Layers} tone="teal" />
        <StatCard label="Via YouTube API" value={d.provider.YOUTUBE_DATA_API} icon={Layers} tone="teal" />
        <StatCard label="Places: 0 videos" value={d.places.zero} icon={VideoOff} tone="clay" />
        <StatCard label="Places: 1 video" value={d.places.one} icon={Video} tone="gold" />
        <StatCard label="Places: 2 videos" value={d.places.two} icon={Video} tone="gold" />
        <StatCard label="Places: 3+ videos" value={d.places.three_plus} icon={CheckCircle2} tone="teal" />
        <StatCard label="Pending discovery" value={d.pairs.pending} icon={Clock} tone="gold" />
        <StatCard label="Found (pairs)" value={d.pairs.found} icon={CheckCircle2} tone="teal" />
        <StatCard label="Unavailable (pairs)" value={d.pairs.unavailable} icon={AlertTriangle} tone="clay" />
        <StatCard label="Failed (pairs)" value={d.pairs.failed} icon={XCircle} tone="clay" />
        <StatCard label="Needs verification" value={d.needVerify} icon={ShieldAlert} tone="clay" />
      </div>

      <div className="grid gap-3 text-xs text-muted sm:grid-cols-2">
        <Card><CardContent className="space-y-1">
          <div className="text-sm text-foreground">ShortsIntel</div>
          <div>Credits used today by this app: {d.usage.shortsIntel.today} of a {d.usage.shortsIntel.budget} budget ({siLeft} left, UTC day).</div>
          <div>Account balance: {d.usage.shortsIntel.balance != null ? `${d.usage.shortsIntel.balance} credits` : "unavailable here — check the ShortsIntel console"}.</div>
          <div>Last 7 days: {d.usage.shortsIntel.week.calls} calls, {d.usage.shortsIntel.week.failures} failed, {d.usage.shortsIntel.week.units} credits.</div>
        </CardContent></Card>
        <Card><CardContent className="space-y-1">
          <div className="text-sm text-foreground">YouTube Data API</div>
          <div>Quota used today by this app: {d.usage.youtube.today} of a {d.usage.youtube.budget} budget (resets midnight Pacific; other apps on the key aren't counted).</div>
          <div>Last 7 days: {d.usage.youtube.week.calls} fallback searches, {d.usage.youtube.week.failures} failed, {d.usage.youtube.week.units} units.</div>
        </CardContent></Card>
      </div>

      <VideoDiscoveryPanel initialRun={activeRun} eligible={d.eligible} creditsLeft={siLeft} />

      <SettingsForm initial={{
        targetPerPlatform: d.settings.targetPerPlatform, shortsIntelEnabled: d.settings.shortsIntelEnabled, shortsIntelDailyCredits: d.settings.shortsIntelDailyCredits,
        youtubeFallbackEnabled: d.settings.youtubeFallbackEnabled, minRelevance: d.settings.minRelevance, firstMissRetryDays: d.settings.firstMissRetryDays,
        noneFoundRetryDays: d.settings.noneFoundRetryDays, topupRetryDays: d.settings.topupRetryDays, missesBeforeNoneFound: d.settings.missesBeforeNoneFound,
        verifyBatchSize: d.settings.verifyBatchSize, verifyEveryDays: d.settings.verifyEveryDays, enabledPlatforms: d.settings.enabledPlatforms,
      }} />

      <Card>
        <CardHeader><CardTitle>Recent runs</CardTitle></CardHeader>
        <CardContent className="p-0">
          <Table className="border-0">
            <Thead><tr><Th>Run</Th><Th>Status</Th><Th>Processed</Th><Th>Found</Th><Th>Added</Th><Th>Dupes</Th><Th>Unavail.</Th><Th>Failed</Th><Th>Credits / units</Th><Th>Started</Th><Th>By</Th></tr></Thead>
            <tbody>
              {runs.map((r) => (
                <tr key={r.id}>
                  <Td className="font-medium"><Link href={`/admin/video-discovery/runs/${r.id}`} className="hover:text-gold-soft">{r.name}</Link></Td>
                  <Td><Badge tone={TONE[r.status] ?? "muted"}>{r.status}</Badge></Td>
                  <Td>{r.processed}/{r.totalQueued}</Td><Td>{r.placesFound}</Td><Td>{r.videosAdded}</Td><Td>{r.duplicatesSkipped}</Td><Td>{r.unavailableCount}</Td>
                  <Td className={r.failedCount > 0 ? "text-clay" : undefined}>{r.failedCount}</Td>
                  <Td>{r.shortsIntelCredits} / {r.youtubeUnits}</Td>
                  <Td className="text-muted">{r.startedAt.toLocaleString()}{r.finishedAt ? ` → ${r.finishedAt.toLocaleTimeString()}` : ""}</Td>
                  <Td className="text-muted">{r.initiatedBy}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
          {runs.length === 0 && <p className="p-5 text-sm text-muted">No runs yet.</p>}
        </CardContent>
      </Card>

      <div className="space-y-4">
        <h2 className="font-display text-xl">Places</h2>
        <form action="/admin/video-discovery" method="get" className="flex flex-wrap gap-2">
          <input type="search" name="q" defaultValue={q} placeholder="Search by place, city or country…" className="min-w-[220px] flex-1 rounded-md border border-border bg-surface px-3 py-2 text-sm outline-none focus:border-gold/60" />
          {filter && <input type="hidden" name="filter" value={filter} />}
          {platform && <input type="hidden" name="platform" value={platform} />}
          <Button type="submit">Search</Button>
        </form>
        <div className="flex flex-wrap gap-2">
          {FILTERS.map((f) => <Link key={f.key} href={href({ filter: f.key, page: 1 })} className={"rounded-full border px-3 py-1 text-xs " + (filter === f.key ? "border-gold bg-gold/15 text-gold-soft" : "border-border text-muted hover:border-gold/50")}>{f.label}</Link>)}
          <span className="mx-2 text-muted">|</span>
          {PLATFORMS.map((p) => <Link key={p.key} href={href({ platform: p.key, page: 1 })} className={"rounded-full border px-3 py-1 text-xs " + (platform === p.key ? "border-gold bg-gold/15 text-gold-soft" : "border-border text-muted hover:border-gold/50")}>{p.label}</Link>)}
        </div>
        <p className="text-xs text-muted">{table.total} place{table.total === 1 ? "" : "s"} · page {page} of {pages}</p>
        <Table>
          <Thead><tr><Th>Place</Th><Th>Videos</Th><Th>Platforms</Th><Th>Short / long</Th><Th>Status</Th><Th>Last search</Th><Th>Next eligible</Th><Th>Actions</Th></tr></Thead>
          <tbody>
            {table.rows.map((p) => {
              const by = { TIKTOK: 0, INSTAGRAM: 0, YOUTUBE: 0 } as Record<string, number>;
              let short = 0, long = 0;
              for (const l of p.videoLinks) { by[l.video.platform]++; if (l.video.format === "SHORT") short++; else long++; }
              const states = p.videoDiscoveryStates;
              const last = states.map((s) => s.lastSearchedAt).filter((x): x is Date => !!x).sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
              const next = states.map((s) => s.nextSearchAt).filter((x): x is Date => !!x && x > new Date()).sort((a, b) => a.getTime() - b.getTime())[0] ?? null;
              return (
                <tr key={p.id} className="hover:bg-surface-raised/50">
                  <Td><Link href={`/admin/places/${p.id}`} className="font-medium hover:text-gold-soft">{p.name}</Link><div className="text-xs text-muted">{[p.city?.name, p.country.name].filter(Boolean).join(", ")}</div></Td>
                  <Td className={p.videoLinks.length === 0 ? "text-clay" : undefined}>{p.videoLinks.length}</Td>
                  <Td className="text-xs">TT {by.TIKTOK} · IG {by.INSTAGRAM} · YT {by.YOUTUBE}</Td>
                  <Td className="text-xs">{short} / {long}</Td>
                  <Td><div className="flex flex-wrap gap-1">{states.length === 0 ? <Badge tone="gold">PENDING</Badge> : states.map((s) => <Badge key={s.platform} tone={STATE_TONE[s.status]}>{s.platform.slice(0, 2)} {s.status}</Badge>)}</div></Td>
                  <Td className="text-muted">{fmt(last)}</Td>
                  <Td className="text-muted">{next ? fmt(next) : "Eligible now"}</Td>
                  <Td><RetryPlaceButton placeId={p.id} /></Td>
                </tr>
              );
            })}
          </tbody>
        </Table>
        {table.rows.length === 0 && <p className="text-sm text-muted">No places match.</p>}
        <div className="flex gap-2">
          {page > 1 && <Link href={href({ page: page - 1 })}><Button variant="outline" size="sm">Previous</Button></Link>}
          {page < pages && <Link href={href({ page: page + 1 })}><Button variant="outline" size="sm">Next</Button></Link>}
        </div>
      </div>
    </div>
  );
}