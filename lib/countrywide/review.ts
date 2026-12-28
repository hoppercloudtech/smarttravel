import { prisma } from "@/lib/prisma";
import { safeError } from "./guards";
import { createPlaceLocked, enrichPlace, resolveCountryId, writeAudit } from "./persist";

export async function resolveReview(
  reviewId: string,
  decision: "MERGE" | "SEPARATE",
  actor: string | null
): Promise<{ ok: boolean; error?: string }> {
  const review = await prisma.placeDedupReview.findUnique({ where: { id: reviewId } });
  if (!review) return { ok: false, error: "Review not found." };
  if (review.status !== "PENDING") return { ok: false, error: `Already ${review.status.toLowerCase()}.` };

  const cand = await prisma.countryPlaceCandidate.findUnique({ where: { id: review.candidateId } });
  if (!cand) return { ok: false, error: "Candidate no longer exists." };

  // Claim atomically so two admins can't resolve the same review.
  const claimed = await prisma.placeDedupReview.updateMany({
    where: { id: reviewId, status: "PENDING" },
    data: { status: decision === "MERGE" ? "MERGED" : "SEPARATE", resolvedBy: actor, resolvedAt: new Date() },
  });
  if (claimed.count !== 1) return { ok: false, error: "Already resolved." };

  const revert = () =>
    prisma.placeDedupReview.updateMany({ where: { id: reviewId }, data: { status: "PENDING", resolvedBy: null, resolvedAt: null } });

  try {
    if (decision === "MERGE") {
      const place = await prisma.place.findUnique({ where: { id: review.placeId }, select: { id: true } });
      if (!place) {
        await revert();
        return { ok: false, error: "The existing place was deleted." };
      }
      await prisma.placeSourceIdentity.upsert({
        where: { provider_externalId: { provider: cand.provider, externalId: cand.externalId } },
        update: {},
        create: { placeId: place.id, provider: cand.provider, externalId: cand.externalId, runId: cand.runId },
      });
      await enrichPlace(place.id, cand, { runId: cand.runId, actor, provider: cand.provider, externalId: cand.externalId });
      await writeAudit(prisma, { action: "MERGE", placeId: place.id, runId: cand.runId, provider: cand.provider, externalId: cand.externalId, actor });
      await prisma.countryPlaceCandidate.update({ where: { id: cand.id }, data: { outcome: "MATCHED", placeId: place.id, reason: "review_merged" } });
      return { ok: true };
    }

    // SEPARATE: the resolved row remembers the decision, then the place is created without being re-flagged.
    const run = await prisma.countryIngestionRun.findUnique({ where: { id: cand.runId } });
    if (!run) {
      await revert();
      return { ok: false, error: "Run not found." };
    }
    const countryId = await resolveCountryId(run);
    const res = await createPlaceLocked(run, cand, countryId, { force: true, actor });
    const placeId = res.kind === "created" || res.kind === "matched" ? res.placeId : null;
    await writeAudit(prisma, { action: "SEPARATE", placeId, runId: cand.runId, provider: cand.provider, externalId: cand.externalId, actor });
    await prisma.countryPlaceCandidate.update({
      where: { id: cand.id },
      data: { outcome: res.kind === "created" ? "CREATED" : "MATCHED", placeId, reason: "review_separate" },
    });
    return { ok: true };
  } catch (e) {
    console.error("[CW] review resolve failed:", safeError(e));
    await revert(); // never leave a review "resolved" with nothing done
    return { ok: false, error: "Couldn't apply the decision. It is back in the queue." };
  }
}