import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { currentRole } from "@/lib/countrywide/guards";
import { ReviewCard } from "@/components/admin/country-wide/review-card";

export const dynamic = "force-dynamic";

export default async function ReviewsPage() {
  const role = await currentRole();
  if (role === "VIEWER") {
    return <p className="text-sm text-muted">Reviewing duplicates requires an editor or super admin account.</p>;
  }

  const reviews = await prisma.placeDedupReview.findMany({ where: { status: "PENDING" }, orderBy: { createdAt: "asc" }, take: 50 });
  const [cands, places] = await Promise.all([
    prisma.countryPlaceCandidate.findMany({ where: { id: { in: reviews.map((r) => r.candidateId) } } }),
    prisma.place.findMany({ where: { id: { in: reviews.map((r) => r.placeId) } }, select: { id: true, name: true, category: true, latitude: true, longitude: true, address: true } }),
  ]);

  return (
    <div className="space-y-6">
      <div>
        <Link href="/admin/country-wide" className="text-xs text-gold-soft hover:underline">← Country-Wide Ingestion</Link>
        <h1 className="mt-1 font-display text-2xl">Duplicate reviews</h1>
        <p className="mt-1 text-sm text-muted">Uncertain matches are never merged automatically. Nothing is created for these until you decide.</p>
      </div>
      {reviews.map((r) => {
        const c = cands.find((x) => x.id === r.candidateId);
        const p = places.find((x) => x.id === r.placeId);
        if (!c || !p) return null;
        const addr = (c.data as { address?: string }).address;
        return (
          <ReviewCard key={r.id} reviewId={r.id}
            score={r.score as { distanceM: number; similarity: number; reason: string }}
            candidate={{ name: c.name, category: c.category, lat: c.latitude, lon: c.longitude, address: addr }}
            place={{ id: p.id, name: p.name, category: p.category, lat: p.latitude, lon: p.longitude, address: p.address }} />
        );
      })}
      {reviews.length === 0 && <p className="text-sm text-muted">No pending reviews.</p>}
    </div>
  );
}