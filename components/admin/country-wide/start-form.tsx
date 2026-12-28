"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Loader2, Play, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Suggestion = {
  osmRef: string; name: string; displayName: string; countryCode: string | null;
  existingCountry: { id: string; name: string } | null;
  openRun: { id: string; status: string } | null;
};

export function StartForm({ categories, defaults }: { categories: { value: string; label: string }[]; defaults: string[] }) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [list, setList] = useState<Suggestion[]>([]);
  const [picked, setPicked] = useState<string | null>(null);
  const [cats, setCats] = useState<string[]>(defaults);
  const [dryRun, setDryRun] = useState(true);
  const [autoPublish, setAutoPublish] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function search() {
    setBusy(true); setMsg(null); setList([]); setPicked(null);
    try {
      const res = await fetch(`/api/admin/country-wide/countries/search?q=${encodeURIComponent(q)}`);
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || "Search failed.");
      setList(d.suggestions);
      if (d.suggestions.length === 0) setMsg("No country found. Check the spelling.");
    } catch (e) { setMsg(e instanceof Error ? e.message : "Search failed."); }
    finally { setBusy(false); }
  }

  async function start() {
    if (!picked) return;
    setBusy(true); setMsg(null);
    try {
      const res = await fetch("/api/admin/country-wide/runs", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ osmRef: picked, categories: cats, dryRun, autoPublish }),
      });
      const d = await res.json().catch(() => ({}));
      if (res.status === 409 && d.runId) { router.push(`/admin/country-wide/${d.runId}`); return; }
      if (!res.ok) throw new Error(d.error || "Couldn't start.");
      router.push(`/admin/country-wide/${d.runId}`);
    } catch (e) { setMsg(e instanceof Error ? e.message : "Couldn't start."); setBusy(false); }
  }

  const toggle = (v: string) => setCats((c) => (c.includes(v) ? c.filter((x) => x !== v) : [...c, v]));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Country name, e.g. Uganda" className="max-w-xs"
          onKeyDown={(e) => e.key === "Enter" && q.trim().length >= 2 && void search()} />
        <Button onClick={search} disabled={busy || q.trim().length < 2} variant="outline">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />} Find country
        </Button>
      </div>

      {list.length > 0 && (
        <div className="space-y-2">
          {list.map((s) => (
            <label key={s.osmRef} className="flex cursor-pointer items-start gap-3 rounded-md border border-border p-3 text-sm hover:border-gold/50">
              <input type="radio" name="country" className="mt-1" checked={picked === s.osmRef} onChange={() => setPicked(s.osmRef)} />
              <span>
                <span className="font-medium">{s.name}</span> <span className="text-xs text-muted">{s.countryCode}</span>
                <span className="block text-xs text-muted">
                  {s.existingCountry ? `Matches existing country "${s.existingCountry.name}"` : "No existing country row: a new one will be created"}
                </span>
                {s.openRun && (
                  <Link href={`/admin/country-wide/${s.openRun.id}`} className="text-xs text-gold-soft hover:underline">
                    A run is already open ({s.openRun.status}) — view it
                  </Link>
                )}
              </span>
            </label>
          ))}
        </div>
      )}

      {picked && (
        <div className="space-y-3 rounded-md border border-border p-4">
          <div>
            <div className="mb-2 text-xs uppercase tracking-wide text-muted">Categories</div>
            <div className="flex flex-wrap gap-3 text-sm">
              {categories.map((c) => (
                <label key={c.value} className="flex items-center gap-1.5">
                  <input type="checkbox" checked={cats.includes(c.value)} onChange={() => toggle(c.value)} /> {c.label}
                </label>
              ))}
            </div>
          </div>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={dryRun} onChange={(e) => { setDryRun(e.target.checked); if (e.target.checked) setAutoPublish(false); }} />
            <span><strong>Dry run</strong> (recommended first): discovers and evaluates duplicates but writes nothing to places.</span>
          </label>
          <label className={`flex items-start gap-2 text-sm ${dryRun ? "opacity-50" : ""}`}>
            <input type="checkbox" className="mt-1" disabled={dryRun} checked={autoPublish} onChange={(e) => setAutoPublish(e.target.checked)} />
            <span><strong>Auto-publish</strong> places that pass the quality gate (verified image or video). Off = everything stays DRAFT.</span>
          </label>
          <Button onClick={start} disabled={busy || cats.length === 0}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />} Start country-wide discovery
          </Button>
        </div>
      )}
      {msg && <p className="text-xs text-clay">{msg}</p>}
    </div>
  );
}