"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Play, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { RunSnapshot } from "@/lib/videoDiscovery/types";

type Mode = "ALL" | "ZERO" | "MORE" | "RETRY_UNAVAILABLE" | "PENDING";
type Scope = "ALL" | "TIKTOK" | "INSTAGRAM" | "YOUTUBE";

const ACTIONS: { mode: Mode; label: string; help: string; primary?: boolean }[] = [
  { mode: "ALL", label: "Ingest all places", help: "Every place below the target on a platform", primary: true },
  { mode: "ZERO", label: "Ingest places without videos", help: "Places with zero videos on a platform" },
  { mode: "MORE", label: "Find more videos", help: "Places with some videos but below target" },
  { mode: "RETRY_UNAVAILABLE", label: "Retry unavailable places", help: "Previously marked as having no relevant videos" },
  { mode: "PENDING", label: "Process pending", help: "Places waiting in the queue" },
];
const SCOPES: { key: Scope; label: string }[] = [
  { key: "ALL", label: "All platforms" }, { key: "TIKTOK", label: "TikTok" }, { key: "INSTAGRAM", label: "Instagram" }, { key: "YOUTUBE", label: "YouTube" },
];
const TONE = { RUNNING: "gold", COMPLETED: "teal", PARTIALLY_COMPLETED: "gold", STOPPED: "clay", FAILED: "clay", PENDING: "muted" } as const;

export function VideoDiscoveryPanel({ initialRun, eligible, creditsLeft }: { initialRun: RunSnapshot | null; eligible: Record<Mode, number>; creditsLeft: number }) {
  const router = useRouter();
  const [run, setRun] = useState<RunSnapshot | null>(initialRun);
  const [scope, setScope] = useState<Scope>("ALL");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "error" | "info"; text: string } | null>(null);
  const stopRef = useRef(false);
  const loopRef = useRef(false);

  const loop = useCallback(async (runId: string) => {
    if (loopRef.current) return;
    loopRef.current = true; stopRef.current = false; setBusy(true);
    try {
      while (!stopRef.current) {
        const res = await fetch("/api/admin/video-discovery/process", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ runId }) });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Processing failed.");
        setRun(data.run);
        if (data.done) break;
      }
    } catch (e) {
      setMsg({ kind: "error", text: e instanceof Error ? e.message : "Processing failed." });
    } finally {
      loopRef.current = false; setBusy(false); router.refresh();
    }
  }, [router]);

  useEffect(() => { if (initialRun?.status === "RUNNING") void loop(initialRun.id); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  async function start(mode: Mode) {
    if (eligible[mode] === 0) return setMsg({ kind: "info", text: "No places match this action right now." });
    const est = eligible[mode] * 3;
    if (!window.confirm(`Search up to ${eligible[mode]} place/platform pairs (${scope === "ALL" ? "all platforms" : scope}).\n\nShortsIntel costs 3 credits per search (up to ~${est} credits). About ${creditsLeft} credits remain in today's budget; the run stops by itself when it is used up.`)) return;
    setMsg(null); setBusy(true);
    try {
      const res = await fetch("/api/admin/video-discovery/start", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode, platform: scope }) });
      const data = await res.json().catch(() => ({}));
      if (res.status === 409 && data.run) { setRun(data.run); setMsg({ kind: "info", text: "A run is already in progress." }); void loop(data.run.id); return; }
      if (!res.ok || !data.ok) { setMsg({ kind: data.error ? "error" : "info", text: data.error || data.message || "Couldn't start the run." }); setBusy(false); return; }
      setRun(data.run); void loop(data.run.id);
    } catch { setMsg({ kind: "error", text: "Couldn't start the run." }); setBusy(false); }
  }

  async function stop() {
    if (!run) return;
    stopRef.current = true;
    try {
      const res = await fetch("/api/admin/video-discovery/stop", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ runId: run.id }) });
      const data = await res.json().catch(() => ({}));
      if (data.run) setRun(data.run);
    } finally { router.refresh(); }
  }

  const active = run?.status === "RUNNING";
  const pct = run && run.totalQueued > 0 ? Math.min(100, Math.round((run.processed / run.totalQueued) * 100)) : 0;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Run video discovery</CardTitle>
        <p className="mt-1 text-xs text-muted">One run per platform at a time (database lock). Existing videos are never deleted. Eligible counts are place/platform pairs.</p>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Platform scope">
          {SCOPES.map((s) => (
            <button key={s.key} type="button" role="radio" aria-checked={scope === s.key} onClick={() => setScope(s.key)}
              className={"rounded-full border px-3 py-1 text-xs transition-colors " + (scope === s.key ? "border-gold bg-gold/15 text-gold-soft" : "border-border text-muted hover:border-gold/50")}>
              {s.label}
            </button>
          ))}
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {ACTIONS.map((a) => (
            <div key={a.mode} className="flex flex-col justify-between gap-3 rounded-md border border-border p-4">
              <div>
                <div className="text-sm font-medium">{a.label}</div>
                <div className="mt-1 text-xs text-muted">{a.help}</div>
                <div className="mt-2 text-xs text-gold-soft">{eligible[a.mode]} pair{eligible[a.mode] === 1 ? "" : "s"} eligible (all platforms)</div>
              </div>
              <Button size="sm" variant={a.primary ? "primary" : "outline"} disabled={busy || active || eligible[a.mode] === 0} onClick={() => start(a.mode)}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />} Start
              </Button>
            </div>
          ))}
        </div>

        {msg && <p className={msg.kind === "error" ? "text-xs text-clay" : "text-xs text-muted"}>{msg.text}</p>}

        {run && (
          <div className="space-y-3 rounded-md border border-border p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <Badge tone={TONE[run.status as keyof typeof TONE] ?? "muted"}>{run.status}</Badge>
                <span className="text-muted">{run.name}</span>
              </div>
              {active && <Button variant="outline" size="sm" onClick={stop}><Square className="h-4 w-4" /> Stop</Button>}
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-surface-raised"><div className="h-full bg-gold transition-all" style={{ width: `${pct}%` }} /></div>
            <p className="text-xs text-muted">{run.processed} of {run.totalQueued} pairs processed ({pct}%)</p>
            <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
              <div><dt className="text-xs text-muted">Videos added</dt><dd className="font-display text-lg">{run.videosAdded}</dd></div>
              <div><dt className="text-xs text-muted">Discovered (relevant)</dt><dd className="font-display text-lg">{run.videosDiscovered}</dd></div>
              <div><dt className="text-xs text-muted">Duplicates skipped</dt><dd className="font-display text-lg">{run.duplicatesSkipped}</dd></div>
              <div><dt className="text-xs text-muted">Unavailable</dt><dd className="font-display text-lg">{run.unavailableCount}</dd></div>
              <div><dt className="text-xs text-muted">Failed</dt><dd className={`font-display text-lg ${run.failedCount > 0 ? "text-clay" : ""}`}>{run.failedCount}</dd></div>
              <div><dt className="text-xs text-muted">ShortsIntel credits</dt><dd className="font-display text-lg">{run.shortsIntelCredits}</dd></div>
              <div><dt className="text-xs text-muted">YouTube quota units</dt><dd className="font-display text-lg">{run.youtubeUnits}</dd></div>
            </dl>
            {run.stopReason && <p className="text-xs text-clay">{run.stopReason}</p>}
          </div>
        )}
      </CardContent>
    </Card>
  );
}