"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ImageIcon, Loader2, Pause, Play, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/admin/country-wide/status-badge";

type Progress = { done: number; total: number; failed: number; staged: number };
type Props = { runId: string; status: string; hasFailed: boolean; autoPublish: boolean; dryRun: boolean };

const post = (url: string, body: unknown) =>
  fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export function RunControls({ runId, status, hasFailed, autoPublish, dryRun }: Props) {
  const router = useRouter();
  const [st, setSt] = useState(status);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [prog, setProg] = useState<Progress | null>(null);
  const stopRef = useRef(false);
  const loopRef = useRef(false);

  // Keeps asking the server for the next ~50 s of work until the run is done/paused. A scheduler can do the same without this tab.
  const loop = useCallback(async () => {
    if (loopRef.current) return;
    loopRef.current = true; stopRef.current = false; setBusy(true);
    let n = 0;
    try {
      while (!stopRef.current) {
        const res = await post("/api/admin/country-wide/tick", { runId });
        const d = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(d.error || "Tick failed.");
        if (d.status) setSt(d.status);
        if (d.progress) setProg(d.progress);
        setMsg(d.notes?.length ? d.notes.join(", ") : null);
        if (++n % 4 === 0) router.refresh();
        if (d.finished) break;
        await new Promise((r) => setTimeout(r, Math.min(Math.max(d.waitMs || 0, 500), 10_000)));
      }
    } catch (e) { setMsg(e instanceof Error ? e.message : "Failed."); }
    finally { loopRef.current = false; setBusy(false); router.refresh(); }
  }, [runId, router]);

  useEffect(() => {
    if (status === "PENDING" || status === "PROCESSING") void loop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function act(action: string) {
    setMsg(null);
    if (action === "pause") stopRef.current = true;
    const res = await post(`/api/admin/country-wide/runs/${runId}/action`, { action });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { setMsg(d.error || "Action failed."); return; }
    if (action === "pause") setSt("PAUSED");
    if (action === "resume" || action === "retry") { setSt("PENDING"); void loop(); }
    router.refresh();
  }

  async function mediaNow() {
    setBusy(true);
    try {
      const r = await post("/api/admin/country-wide/tick", { lane: "media" });
      const d = await r.json().catch(() => ({}));
      setMsg(d.notes?.join(", ") || "Media lane ran once.");
    } finally { setBusy(false); router.refresh(); }
  }

  const active = st === "PENDING" || st === "PROCESSING";
  const pct = prog && prog.total > 0 ? Math.round((prog.done / prog.total) * 100) : 0;

  return (
    <div className="space-y-3 rounded-md border border-border p-4">
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge status={st} />
        {active && <Button size="sm" variant="outline" onClick={() => act("pause")}><Pause className="h-4 w-4" /> Pause</Button>}
        {st === "PAUSED" && <Button size="sm" onClick={() => act("resume")}><Play className="h-4 w-4" /> Resume</Button>}
        {hasFailed && !busy && <Button size="sm" variant="outline" onClick={() => act("retry")}><RotateCcw className="h-4 w-4" /> Retry failed</Button>}
        {!dryRun && (
          <Button size="sm" variant="outline" onClick={() => act(autoPublish ? "autopublish_off" : "autopublish_on")}>
            Auto-publish: {autoPublish ? "ON (turn off)" : "OFF (turn on)"}
          </Button>
        )}
        <Button size="sm" variant="outline" onClick={mediaNow} disabled={busy}><ImageIcon className="h-4 w-4" /> Process media now</Button>
        {busy && <Loader2 className="h-4 w-4 animate-spin text-muted" />}
      </div>
      {prog && (
        <>
          <div className="h-2 w-full overflow-hidden rounded-full bg-surface-raised"><div className="h-full bg-gold transition-all" style={{ width: `${pct}%` }} /></div>
          <p className="text-xs text-muted">{prog.done} of {prog.total} areas processed ({pct}%) · {prog.failed} failed · {prog.staged} places waiting to be evaluated</p>
        </>
      )}
      {msg && <p className="text-xs text-muted">{msg}</p>}
      <p className="text-xs text-muted">Leave this tab open to process now, or let your scheduler call the cron endpoint; either way progress is saved and resumable.</p>
    </div>
  );
}