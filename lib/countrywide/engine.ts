import type { CountryGeoTask, CountryIngestionRun, PlaceCategory, Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { CW } from "./config";
import { processCandidates, stageTile } from "./candidates";
import { enrichFromWikidata } from "./describe";
import { safeError } from "./guards";
import type { Bounds, MultiPoly } from "./geometry";
import { processMediaLane } from "./media";
import { fetchAdminAreas, OverpassError } from "./overpass";
import { getProvider } from "./providers";
import { publishLane, sweepBrokenMedia } from "./publish";
import { claimActiveRun, finishRun, leaseRun, maybeFinish, releaseRunLease } from "./runs";
import { getProgress } from "./stats";
import { attachAdmin, generateTiles, splitBounds, type AdminArea } from "./tiles";

export type Lane = "all" | "discovery" | "media";

export type TickResult = {
  status: string | null;
  phase: string | null;
  finished: boolean;
  waitMs: number;
  notes: string[];
  progress: { done: number; total: number; failed: number; staged: number } | null;
};

const taskBounds = (t: CountryGeoTask): Bounds => ({ south: t.south, west: t.west, north: t.north, east: t.east });
const errCode = (e: unknown) => (typeof (e as { code?: unknown })?.code === "string" ? (e as { code: string }).code : "INTERNAL");

/**
 * One unit of work (~50 s). Called by the admin tab in a loop AND by the cron/external scheduler.
 * Discovery (geography + tiles + dedup/create) and enrichment (wikidata + media + publish) are separate lanes,
 * so each can be scheduled on its own. Concurrent calls are safe (leases).
 */
export async function tick(opts: { runId?: string; lane?: Lane }): Promise<TickResult> {
  const lane: Lane = opts.lane ?? "all";
  const t0 = Date.now();
  const deadline = t0 + CW.tickBudgetMs;
  const notes: string[] = [];
  let waitMs = 0;
  let runId: string | null = null;

  if (lane !== "media") {
    const run = await claimActiveRun(opts.runId);
    if (run) {
      runId = run.id;
      if (await leaseRun(run.id, CW.leaseMs)) {
        try {
          waitMs = await runStep(run, t0, deadline, notes);
        } catch (e) {
          console.error("[CW] tick error:", safeError(e));
          await prisma.countryIngestionRun.update({ where: { id: run.id }, data: { lastError: safeError(e) } });
          notes.push("internal_error");
        } finally {
          await releaseRunLease(run.id);
        }
      } else notes.push("run_busy");
    } else if (opts.runId) {
      runId = opts.runId;
      notes.push("queued_or_inactive");
    }
  }

  // Enrichment lane: independent of any run, so it keeps working after a run completes.
  if (lane !== "discovery" && Date.now() < deadline - 8000) {
    try {
      await enrichFromWikidata(deadline, notes);
      await processMediaLane(deadline, notes);
      await publishLane(notes);
      await sweepBrokenMedia(25);
    } catch (e) {
      console.error("[CW] media lane error:", safeError(e));
      notes.push("media_lane_error");
    }
  }

  const run = runId ? await prisma.countryIngestionRun.findUnique({ where: { id: runId }, select: { status: true, phase: true } }) : null;
  return {
    status: run?.status ?? null,
    phase: run?.phase ?? null,
    finished: !run || ["COMPLETED", "PARTIALLY_COMPLETED", "FAILED", "PAUSED"].includes(run.status),
    waitMs,
    notes,
    progress: runId ? await getProgress(runId) : null,
  };
}

async function runStep(run: CountryIngestionRun, t0: number, deadline: number, notes: string[]): Promise<number> {
  let wait = 0;

  if (run.phase === "GEOGRAPHY") {
    await geographyStep(run, notes);
    const cur = await prisma.countryIngestionRun.findUniqueOrThrow({ where: { id: run.id } });
    if (cur.phase === "GEOGRAPHY") return 3000; // admin hierarchy throttled: try again on the next tick
    run = cur;
  }
  if (run.status !== "PROCESSING") return 0;

  while (Date.now() - t0 < CW.newTaskCutoffMs) {
    const cur = await prisma.countryIngestionRun.findUnique({ where: { id: run.id }, select: { status: true } });
    if (cur?.status !== "PROCESSING") return 0; // paused mid-tick
    const task = await claimNextTask(run.id);
    if (!task) break;
    const throttledMs = await processTask(run, task, notes);
    if (throttledMs) { wait = throttledMs; notes.push("throttled"); break; }
  }

  await processCandidates(run, deadline);
  await maybeFinish(run.id);
  return wait;
}

// --------------------------- geography ---------------------------

async function geographyStep(run: CountryIngestionRun, notes: string[]) {
  try {
    // 1) admin hierarchy: best effort, stored once. Organises + labels coverage; the grid guarantees coverage.
    if (run.adminAreas == null) {
      let admins: AdminArea[] = [];
      const rel = /^relation\/(\d+)$/.exec(run.osmRef);
      if (rel) {
        try {
          admins = await fetchAdminAreas(Number(rel[1]));
        } catch (e) {
          if (e instanceof OverpassError && e.code === "THROTTLED") { notes.push("throttled"); return; }
          notes.push("admin_areas_unavailable");
          console.error("[CW] admin hierarchy unavailable for", run.countryKey);
        }
      }
      await prisma.countryIngestionRun.update({ where: { id: run.id }, data: { adminAreas: admins as unknown as Prisma.InputJsonValue } });
      run = { ...run, adminAreas: admins as unknown as Prisma.JsonValue };
    }

    // 2) tiles (idempotent: unique key + skipDuplicates)
    const mp = (run.boundary as unknown as { multi: MultiPoly }).multi;
    const { tiles, size } = generateTiles(mp, run.tileSize);
    const admins = (run.adminAreas as unknown as AdminArea[]) ?? [];
    const rows = tiles.map((b) => ({
      runId: run.id, depth: 0, south: b.south, west: b.west, north: b.north, east: b.east,
      adminPath: attachAdmin(b, admins) as unknown as Prisma.InputJsonValue,
    }));
    for (let i = 0; i < rows.length; i += 1000) {
      await prisma.countryGeoTask.createMany({ data: rows.slice(i, i + 1000), skipDuplicates: true });
    }
    await prisma.countryIngestionRun.update({ where: { id: run.id }, data: { phase: "DISCOVERY", tileSize: size } });
  } catch (e) {
    console.error("[CW] geography failed:", safeError(e));
    await finishRun(run.id, "FAILED", `Geography step failed: ${safeError(e)}`);
  }
}

// --------------------------- tasks ---------------------------

async function claimNextTask(runId: string): Promise<CountryGeoTask | null> {
  const now = new Date();
  const due = { OR: [{ status: "PENDING" as const, nextAttemptAt: { lte: now } }, { status: "PROCESSING" as const, leaseUntil: { lt: now } }] };
  // depth DESC: children of a split (partially covered) tile run first, so incomplete areas finish before new ones start.
  const task = await prisma.countryGeoTask.findFirst({
    where: { runId, ...due },
    orderBy: [{ depth: "desc" }, { createdAt: "asc" }, { id: "asc" }],
  });
  if (!task) return null;
  const claimed = await prisma.countryGeoTask.updateMany({
    where: { id: task.id, ...due },
    data: { status: "PROCESSING", leaseUntil: new Date(now.getTime() + CW.taskLeaseMs), startedAt: now },
  });
  return claimed.count === 1 ? task : null;
}

const canSplit = (t: CountryGeoTask) => t.depth < CW.maxDepth && (t.north - t.south) / 2 >= CW.minTileDeg;

async function splitTask(run: CountryIngestionRun, task: CountryGeoTask, attempts: number, code: string) {
  const kids = splitBounds(taskBounds(task));
  await prisma.$transaction([
    prisma.countryGeoTask.createMany({
      data: kids.map((b) => ({
        runId: run.id, parentId: task.id, depth: task.depth + 1, south: b.south, west: b.west, north: b.north, east: b.east,
        adminPath: (task.adminPath ?? undefined) as Prisma.InputJsonValue | undefined,
      })),
      skipDuplicates: true,
    }),
    prisma.countryGeoTask.update({ where: { id: task.id }, data: { status: "SPLIT", attempts, errorCode: code, leaseUntil: null, finishedAt: new Date() } }),
  ]);
}

/** Returns a wait time (ms) if the provider is throttled, otherwise 0. */
async function processTask(run: CountryIngestionRun, task: CountryGeoTask, notes: string[]): Promise<number> {
  try {
    const out = await getProvider().discoverTile(taskBounds(task), run.categories as PlaceCategory[]);

    // Too many results for one cell: subdivide instead of risking memory/timeouts or truncation.
    if (out.rawCount >= CW.splitAtElements && canSplit(task)) {
      await splitTask(run, task, task.attempts, "DENSE");
      notes.push("tile_split_dense");
      return 0;
    }

    const staged = await stageTile(run, task, out);
    await prisma.countryGeoTask.update({
      where: { id: task.id },
      data: {
        status: "DONE", finishedAt: new Date(), leaseUntil: null, errorCode: null,
        elementCount: staged.elements, candidateCount: staged.inserted, duplicateCount: staged.duplicates, outsideCount: staged.outside,
      },
    });
    return 0;
  } catch (e) {
    const code = errCode(e);
    if (code === "THROTTLED") {
      await prisma.countryGeoTask.update({ where: { id: task.id }, data: { status: "PENDING", leaseUntil: null } });
      return (e as { waitMs?: number }).waitMs || 5000;
    }
    console.error(`[CW] tile ${task.id} failed: ${code}`);
    const attempts = task.attempts + 1;

    if (code === "TIMEOUT" && attempts >= 2 && canSplit(task)) {
      await splitTask(run, task, attempts, code);
      notes.push("tile_split");
      return 0;
    }
    if (attempts >= CW.maxAttempts) {
      await prisma.countryGeoTask.update({ where: { id: task.id }, data: { status: "FAILED", attempts, errorCode: code, leaseUntil: null, finishedAt: new Date() } });
    } else {
      const delaySec = Math.min(3600, 30 * 2 ** attempts); // exponential backoff
      await prisma.countryGeoTask.update({
        where: { id: task.id },
        data: { status: "PENDING", attempts, errorCode: code, leaseUntil: null, nextAttemptAt: new Date(Date.now() + delaySec * 1000) },
      });
    }
    return 0;
  }
}