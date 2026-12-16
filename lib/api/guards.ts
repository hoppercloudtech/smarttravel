import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";

const RANK = { VIEWER: 0, EDITOR: 1, SUPER_ADMIN: 2 } as const;
type Role = keyof typeof RANK;

export const jsonError = (status: number, message: string) => NextResponse.json({ error: message }, { status });

/** Server-side admin authorization (never rely on hidden buttons). */
export async function requireAdmin(min: Role = "EDITOR"): Promise<{ ok: true; who: string } | { ok: false; response: NextResponse }> {
  const session = await auth();
  if (!session?.user) return { ok: false, response: jsonError(401, "Unauthorized") };
  const role = (session.user as { role?: Role }).role ?? "VIEWER";
  if ((RANK[role] ?? -1) < RANK[min]) return { ok: false, response: jsonError(403, "Forbidden") };
  return { ok: true, who: session.user.email ?? "admin" };
}

/** CSRF defence for cookie-authenticated state changes: Origin must match Host. */
export function sameOrigin(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  const host = req.headers.get("host");
  if (!origin || !host) return false;
  try { return new URL(origin).host === host; } catch { return false; }
}

export function clientIp(req: NextRequest): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "unknown";
}

// Best-effort per-instance sliding window. On Vercel each instance has its own memory, so treat this as
// abuse dampening, not a hard guarantee; swap for Upstash/Redis if you need strict global limits.
const buckets = new Map<string, number[]>();
export function rateLimit(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  const hits = (buckets.get(key) ?? []).filter((t) => now - t < windowMs);
  if (hits.length >= limit) { buckets.set(key, hits); return false; }
  hits.push(now);
  buckets.set(key, hits);
  if (buckets.size > 5000) for (const [k, v] of buckets) if (!v.some((t) => now - t < windowMs)) buckets.delete(k);
  return true;
}