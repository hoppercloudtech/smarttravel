"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

type S = {
  targetPerPlatform: number; shortsIntelEnabled: boolean; shortsIntelDailyCredits: number; youtubeFallbackEnabled: boolean;
  minRelevance: number; firstMissRetryDays: number; noneFoundRetryDays: number; topupRetryDays: number;
  missesBeforeNoneFound: number; verifyBatchSize: number; verifyEveryDays: number; enabledPlatforms: string[];
};

const NUM: { key: keyof S; label: string; step?: number }[] = [
  { key: "targetPerPlatform", label: "Target videos per place, per platform" },
  { key: "shortsIntelDailyCredits", label: "ShortsIntel daily credit budget" },
  { key: "minRelevance", label: "Minimum relevance score (1–8)", step: 0.5 },
  { key: "firstMissRetryDays", label: "Retry after first miss (days)" },
  { key: "noneFoundRetryDays", label: "Retry unavailable after (days)" },
  { key: "topupRetryDays", label: "Top-up retry (days)" },
  { key: "missesBeforeNoneFound", label: "Misses before 'unavailable'" },
  { key: "verifyBatchSize", label: "Verification batch size (3 credits each)" },
  { key: "verifyEveryDays", label: "Re-verify every (days)" },
];

export function SettingsForm({ initial }: { initial: S }) {
  const router = useRouter();
  const [s, setS] = useState<S>(initial);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true); setMsg(null);
    const { ...payload } = s;
    const res = await fetch("/api/admin/video-discovery/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    const data = await res.json().catch(() => ({}));
    setMsg(res.ok ? "Saved." : data.error || "Couldn't save (Super Admin only).");
    setBusy(false); router.refresh();
  }
  const toggle = (p: string) => setS((v) => ({ ...v, enabledPlatforms: v.enabledPlatforms.includes(p) ? v.enabledPlatforms.filter((x) => x !== p) : [...v.enabledPlatforms, p] }));

  return (
    <Card>
      <CardHeader><CardTitle>Discovery settings</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {NUM.map((f) => (
            <label key={f.key} className="space-y-1 text-xs text-muted">
              {f.label}
              <input type="number" step={f.step ?? 1} value={s[f.key] as number}
                onChange={(e) => setS({ ...s, [f.key]: Number(e.target.value) })}
                className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-foreground outline-none focus:border-gold/60" />
            </label>
          ))}
        </div>
        <div className="flex flex-wrap gap-4 text-sm">
          {["TIKTOK", "INSTAGRAM", "YOUTUBE"].map((p) => (
            <label key={p} className="flex items-center gap-2"><input type="checkbox" checked={s.enabledPlatforms.includes(p)} onChange={() => toggle(p)} /> {p}</label>
          ))}
          <label className="flex items-center gap-2"><input type="checkbox" checked={s.shortsIntelEnabled} onChange={(e) => setS({ ...s, shortsIntelEnabled: e.target.checked })} /> ShortsIntel enabled</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={s.youtubeFallbackEnabled} onChange={(e) => setS({ ...s, youtubeFallbackEnabled: e.target.checked })} /> YouTube Data API fallback</label>
        </div>
        <div className="flex items-center gap-3">
          <Button size="sm" onClick={save} disabled={busy}>Save settings</Button>
          {msg && <span className="text-xs text-muted">{msg}</span>}
        </div>
      </CardContent>
    </Card>
  );
}