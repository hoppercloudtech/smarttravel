"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";

type Side = { name: string; category: string; lat: number | null; lon: number | null; address?: string | null };
type Props = {
  reviewId: string;
  score: { distanceM: number; similarity: number; reason: string };
  candidate: Side;
  place: Side & { id: string };
};

export function ReviewCard({ reviewId, score, candidate, place }: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function resolve(decision: "MERGE" | "SEPARATE") {
    setBusy(decision); setErr(null);
    const res = await fetch(`/api/admin/country-wide/reviews/${reviewId}/resolve`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ decision }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { setErr(d.error || "Failed."); setBusy(null); return; }
    router.refresh();
  }

  const box = (title: string, s: Side, href?: string) => (
    <div className="rounded-md border border-border p-3 text-sm">
      <div className="text-xs uppercase text-muted">{title}</div>
      <div className="mt-1 font-medium">{href ? <Link href={href} className="hover:text-gold-soft">{s.name}</Link> : s.name}</div>
      <div className="text-xs text-muted">{s.category}</div>
      <div className="text-xs text-muted">{s.address || "No address"}</div>
      <div className="text-xs text-muted">{s.lat?.toFixed(5)}, {s.lon?.toFixed(5)}</div>
    </div>
  );

  return (
    <div className="space-y-3 rounded-lg border border-border bg-surface p-4">
      <div className="grid gap-3 sm:grid-cols-2">
        {box("Newly discovered", candidate)}
        {box("Existing place", place, `/admin/places/${place.id}`)}
      </div>
      <p className="text-xs text-muted">{score.reason} · {score.distanceM} m apart · name similarity {score.similarity}</p>
      <div className="flex gap-2">
        <Button size="sm" onClick={() => resolve("MERGE")} disabled={!!busy}>{busy === "MERGE" && <Loader2 className="h-4 w-4 animate-spin" />} Same place — merge</Button>
        <Button size="sm" variant="outline" onClick={() => resolve("SEPARATE")} disabled={!!busy}>{busy === "SEPARATE" && <Loader2 className="h-4 w-4 animate-spin" />} Different place — keep both</Button>
      </div>
      {err && <p className="text-xs text-clay">{err}</p>}
    </div>
  );
}