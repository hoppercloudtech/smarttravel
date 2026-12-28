import { prisma } from "@/lib/prisma";

const dayKey = () => new Date().toISOString().slice(0, 10);
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Acquire = { ok: true } | { ok: false; waitMs: number; reason: "gap" | "blocked" | "cap" };

/** Atomically claims one request slot: min gap between requests, daily cap, provider-wide block. */
export async function acquire(provider: string, gapMs: number, dailyCap: number): Promise<Acquire> {
  const day = dayKey();
  const id = `${provider}:${day}`;
  await prisma.providerQuota.upsert({ where: { id }, update: {}, create: { id, provider, day } });

  const now = new Date();
  const res = await prisma.providerQuota.updateMany({
    where: {
      id,
      used: { lt: dailyCap },
      AND: [
        { OR: [{ lastRequestAt: null }, { lastRequestAt: { lte: new Date(now.getTime() - gapMs) } }] },
        { OR: [{ blockedUntil: null }, { blockedUntil: { lte: now } }] },
      ],
    },
    data: { used: { increment: 1 }, lastRequestAt: now },
  });
  if (res.count === 1) return { ok: true };

  const row = await prisma.providerQuota.findUnique({ where: { id } });
  if (!row) return { ok: false, waitMs: gapMs, reason: "gap" };
  if (row.used >= dailyCap) {
    const midnight = new Date(`${day}T00:00:00Z`).getTime() + 86_400_000;
    return { ok: false, waitMs: Math.max(60_000, midnight - Date.now()), reason: "cap" };
  }
  if (row.blockedUntil && row.blockedUntil > now) {
    return { ok: false, waitMs: row.blockedUntil.getTime() - now.getTime(), reason: "blocked" };
  }
  const last = row.lastRequestAt?.getTime() ?? 0;
  return { ok: false, waitMs: Math.max(250, last + gapMs - Date.now()), reason: "gap" };
}

/** Waits for a slot up to maxWaitMs. Only waits out the short "gap"; blocks and caps return immediately. */
export async function waitForSlot(
  provider: string, gapMs: number, dailyCap: number, maxWaitMs: number
): Promise<{ ok: true } | { ok: false; waitMs: number }> {
  const end = Date.now() + maxWaitMs;
  for (;;) {
    const r = await acquire(provider, gapMs, dailyCap);
    if (r.ok) return r;
    if (r.reason !== "gap" || Date.now() + r.waitMs > end) return { ok: false, waitMs: r.waitMs };
    await sleep(r.waitMs + 50);
  }
}

/** Provider-wide back-off after a 429 / 5xx, shared by every worker. */
export async function blockProvider(provider: string, ms: number) {
  const day = dayKey();
  const id = `${provider}:${day}`;
  await prisma.providerQuota.upsert({
    where: { id },
    update: { blockedUntil: new Date(Date.now() + ms) },
    create: { id, provider, day, blockedUntil: new Date(Date.now() + ms) },
  });
}

/** Simple lease lock (media lane, etc.). */
export async function takeLock(key: string, ms: number): Promise<boolean> {
  await prisma.countryWideLock.upsert({ where: { key }, update: {}, create: { key, leaseUntil: new Date(0) } });
  const now = new Date();
  const res = await prisma.countryWideLock.updateMany({
    where: { key, leaseUntil: { lt: now } },
    data: { leaseUntil: new Date(now.getTime() + ms) },
  });
  return res.count === 1;
}

export async function releaseLock(key: string) {
  await prisma.countryWideLock.updateMany({ where: { key }, data: { leaseUntil: new Date(0) } });
}