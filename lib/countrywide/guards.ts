import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { CW } from "./config";

const RANK = { VIEWER: 0, EDITOR: 1, SUPER_ADMIN: 2 } as const;
export type Role = keyof typeof RANK;

type Limit = { name: string; max: number; windowMs: number };
type GuardResult =
  | { ok: true; userId: string | null; role: Role }
  | { ok: false; res: NextResponse };

/** Shared across all serverless instances (stored in cw_provider_quota). Returns true when the caller is over the limit. */
export async function dbRateLimited(name: string, subject: string, max: number, windowMs: number): Promise<boolean> {
  const bucket = Math.floor(Date.now() / windowMs);
  const id = `rl:${name}:${subject}:${bucket}`;
  const row = await prisma.providerQuota.upsert({
    where: { id },
    update: { used: { increment: 1 } },
    create: { id, provider: "rl", day: new Date().toISOString().slice(0, 10), used: 1 },
  });
  return row.used > max;
}

export async function cleanupRateLimits() {
  await prisma.providerQuota.deleteMany({ where: { provider: "rl", updatedAt: { lt: new Date(Date.now() - 2 * 86_400_000) } } });
}

/** Every country-wide API route calls this itself (middleware does not cover /api). */
export async function guard(req: NextRequest, min: Role, mutating = false, limit?: Limit): Promise<GuardResult> {
  if (!CW.enabled()) {
    return { ok: false, res: NextResponse.json({ error: "Country-Wide Ingestion is disabled." }, { status: 503 }) };
  }
  const session = await auth();
  const user = session?.user as { id?: string; role?: Role } | undefined;
  if (!user) return { ok: false, res: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };

  const role: Role = user.role && user.role in RANK ? user.role : "VIEWER";
  if (RANK[role] < RANK[min]) return { ok: false, res: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };

  if (mutating) {
    const bad = () => ({ ok: false as const, res: NextResponse.json({ error: "Bad origin" }, { status: 403 }) });
    const origin = req.headers.get("origin");
    const host = req.headers.get("host");
    if (origin) {
      try {
        if (!host || new URL(origin).host !== host) return bad();
      } catch {
        return bad();
      }
    } else {
      const site = req.headers.get("sec-fetch-site");
      if (site && site !== "same-origin" && site !== "none") return bad();
    }
  }

  if (limit && (await dbRateLimited(limit.name, user.id ?? "anon", limit.max, limit.windowMs))) {
    return { ok: false, res: NextResponse.json({ error: "Too many requests. Slow down." }, { status: 429 }) };
  }
  return { ok: true, userId: user.id ?? null, role };
}

/** For server-rendered pages: the current admin's role (UI gating only; the API enforces the real checks). */
export async function currentRole(): Promise<Role> {
  const session = await auth();
  const r = (session?.user as { role?: Role } | undefined)?.role;
  return r && r in RANK ? r : "VIEWER";
}

function safeEqual(a: string, b: string): boolean {
  const A = Buffer.from(a), B = Buffer.from(b);
  return A.length === B.length && timingSafeEqual(A, B);
}

export function cronAuthorized(req: NextRequest): boolean {
  const header = req.headers.get("authorization") ?? "";
  const tokens = [process.env.INTERNAL_SERVICE_TOKEN, process.env.CRON_SECRET].filter(Boolean) as string[];
  return tokens.some((t) => safeEqual(header, `Bearer ${t}`));
}

/** Short, secret-free error text for storage / display. */
export function safeError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  return msg.replace(/https?:\/\/\S+/g, "[url]").replace(/(key|token|secret|password)=\S+/gi, "$1=[redacted]").slice(0, 200);
}