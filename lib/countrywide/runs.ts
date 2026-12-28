import { Prisma } from "@prisma/client";
import type { CountryIngestionRun, PlaceCategory } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { CW } from "./config";
import { fetchCountry } from "./nominatim";

export type StartInput = { osmRef: string; categories: PlaceCategory[]; dryRun: boolean; autoPublish: boolean; tileSize: number };
export type StartResult =
  | { ok: true; run: CountryIngestionRun }
  | { ok: false; code: "already_open"; runId: string }
  | { ok: false; code: "too_many" }
  | { ok: false; code: "country_error" };

export async function startRun(input: StartInput, userId: string | null): Promise<StartResult> {
  // Cap concurrent open campaigns before spending any external request.
  const openCount = await prisma.countryIngestionRun.count({ where: { status: { in: ["PENDING", "PROCESSING", "PAUSED"] } } });
  if (openCount >= CW.maxOpenRuns) return { ok: false, code: "too_many" };

  let country: Awaited<ReturnType<typeof fetchCountry>>;
  try {
    country = await fetchCountry(input.osmRef);
    const points = country.multi.reduce((a, poly) => a + poly.reduce((b, ring) => b + ring.length, 0), 0);
    if (points > CW.maxBoundaryPoints) throw new Error("BOUNDARY_TOO_COMPLEX");
  } catch (e) {
    console.error("[CW] country lookup failed:", e instanceof Error ? e.message : "error");
    return { ok: false, code: "country_error" };
  }
  const key = (country.countryCode ?? input.osmRef.replace("/", "-")).toLowerCase();
  try {
    const run = await prisma.countryIngestionRun.create({
      data: {
        countryKey: key, openKey: key, countryName: country.name, countryNames: country.names as Prisma.InputJsonValue,
        countryCode: country.countryCode, osmRef: input.osmRef, dryRun: input.dryRun, autoPublish: input.autoPublish,
        categories: input.categories, tileSize: input.tileSize,
        boundary: { bbox: country.bbox, multi: country.multi } as unknown as Prisma.InputJsonValue,
        createdBy: userId,
      },
    });
    return { ok: true, run };
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      const open = await prisma.countryIngestionRun.findUnique({ where: { openKey: key }, select: { id: true } });
      if (open) return { ok: false, code: "already_open", runId: open.id };
    }
    throw e;
  }
}

export async function pauseRun(id: string) {
  const r = await prisma.countryIngestionRun.updateMany({
    where: { id, status: { in: ["PENDING", "PROCESSING"] } },
    data: { status: "PAUSED", activeKey: null, leaseUntil: null },
  });
  return r.count === 1;
}

export async function resumeRun(id: string) {
  const r = await prisma.countryIngestionRun.updateMany({ where: { id, status: "PAUSED" }, data: { status: "PENDING" } });
  return r.count === 1;
}

export async function setAutoPublish(id: string, value: boolean) {
  await prisma.countryIngestionRun.update({ where: { id }, data: { autoPublish: value } });
  await prisma.countryPlaceMeta.updateMany({ where: { runId: id, publishedAt: null }, data: { autoPublish: value } });
}

/** Resets FAILED tasks/candidates and re-opens a finished run. */
export async function retryFailed(id: string): Promise<{ ok: boolean; error?: string }> {
  const run = await prisma.countryIngestionRun.findUnique({ where: { id } });
  if (!run) return { ok: false, error: "Run not found." };
  const finished = ["COMPLETED", "PARTIALLY_COMPLETED", "FAILED"].includes(run.status);
  if (finished) {
    try {
      await prisma.countryIngestionRun.update({
        where: { id },
        data: { status: "PENDING", phase: "DISCOVERY", openKey: run.countryKey, finishedAt: null, lastError: null },
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        return { ok: false, error: "Another run for this country is already open." };
      }
      throw e;
    }
  }
  await prisma.countryGeoTask.updateMany({
    where: { runId: id, status: "FAILED" },
    data: { status: "PENDING", attempts: 0, nextAttemptAt: new Date(), errorCode: null, leaseUntil: null },
  });
  await prisma.countryPlaceCandidate.updateMany({ where: { runId: id, outcome: "FAILED" }, data: { outcome: "STAGED", reason: null } });
  return { ok: true };
}

export async function finishRun(id: string, status: "COMPLETED" | "PARTIALLY_COMPLETED" | "FAILED", lastError?: string) {
  await prisma.countryIngestionRun.updateMany({
    where: { id, status: "PROCESSING" },
    data: { status, phase: "DONE", finishedAt: new Date(), openKey: null, activeKey: null, leaseUntil: null, ...(lastError ? { lastError } : {}) },
  });
}

/** A run completes when discovery and candidate processing are done. Media + publishing continue per place afterwards. */
export async function maybeFinish(id: string): Promise<boolean> {
  const [open, staged, failedTasks, doneTasks, failedCands] = await Promise.all([
    prisma.countryGeoTask.count({ where: { runId: id, status: { in: ["PENDING", "PROCESSING"] } } }),
    prisma.countryPlaceCandidate.count({ where: { runId: id, outcome: "STAGED" } }),
    prisma.countryGeoTask.count({ where: { runId: id, status: "FAILED" } }),
    prisma.countryGeoTask.count({ where: { runId: id, status: "DONE" } }),
    prisma.countryPlaceCandidate.count({ where: { runId: id, outcome: "FAILED" } }),
  ]);
  if (open > 0 || staged > 0) return false;
  const status = doneTasks === 0 && failedTasks > 0 ? "FAILED" : failedTasks > 0 || failedCands > 0 ? "PARTIALLY_COMPLETED" : "COMPLETED";
  await finishRun(id, status);
  return true;
}

/** Picks the run to work on. Only one run may be PROCESSING (unique activeKey); others wait as PENDING. */
export async function claimActiveRun(runId?: string): Promise<CountryIngestionRun | null> {
  const processing = await prisma.countryIngestionRun.findFirst({ where: { status: "PROCESSING" } });
  if (processing) return !runId || processing.id === runId ? processing : null;

  const next = await prisma.countryIngestionRun.findFirst({
    where: { status: "PENDING", ...(runId ? { id: runId } : {}) },
    orderBy: { createdAt: "asc" },
  });
  if (!next) return null;
  try {
    return await prisma.countryIngestionRun.update({
      where: { id: next.id },
      data: { status: "PROCESSING", activeKey: "active", startedAt: next.startedAt ?? new Date() },
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      const p = await prisma.countryIngestionRun.findFirst({ where: { status: "PROCESSING" } });
      return p && (!runId || p.id === runId) ? p : null;
    }
    throw e;
  }
}

export async function leaseRun(id: string, ms: number): Promise<boolean> {
  const now = new Date();
  const r = await prisma.countryIngestionRun.updateMany({
    where: { id, OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }] },
    data: { leaseUntil: new Date(now.getTime() + ms) },
  });
  return r.count === 1;
}

export async function releaseRunLease(id: string) {
  await prisma.countryIngestionRun.updateMany({ where: { id }, data: { leaseUntil: null } });
}