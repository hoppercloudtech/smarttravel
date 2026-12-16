import crypto from "crypto";
import { cookies } from "next/headers";
import type { NextRequest, NextResponse } from "next/server";

export const VIEWER_COOKIE = "hs_vid";
const MAX_AGE = 60 * 60 * 24 * 180; // 180 days

function secret(): string {
  const s = process.env.AUTH_SECRET;
  if (!s) throw new Error("AUTH_SECRET is required for viewer sessions.");
  return s;
}
const sign = (id: string) => crypto.createHmac("sha256", secret()).update(id).digest("base64url");

export function parseViewerToken(token: string | undefined | null): string | null {
  if (!token) return null;
  const [id, sig] = token.split(".");
  if (!id || !sig || !/^[0-9a-f-]{36}$/.test(id)) return null;
  const expected = sign(id);
  const a = Buffer.from(sig), b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b) ? id : null;
}

export type Viewer = { viewerKey: string; token: string; isNew: boolean };

/** Cookie for web; `x-hs-viewer` header (same signed token) for the future mobile app. */
export function resolveViewer(req: NextRequest): Viewer {
  const existing = parseViewerToken(req.cookies.get(VIEWER_COOKIE)?.value) ?? parseViewerToken(req.headers.get("x-hs-viewer"));
  if (existing) return { viewerKey: `a:${existing}`, token: `${existing}.${sign(existing)}`, isNew: false };
  const id = crypto.randomUUID();
  return { viewerKey: `a:${id}`, token: `${id}.${sign(id)}`, isNew: true };
}

export function attachViewer<T extends NextResponse>(res: T, v: Viewer): T {
  if (v.isNew) {
    res.cookies.set(VIEWER_COOKIE, v.token, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: MAX_AGE });
    res.headers.set("x-hs-viewer", v.token);
  }
  return res;
}

/** Read-only, for server components. */
export function viewerKeyFromCookies(): string | null {
  const id = parseViewerToken(cookies().get(VIEWER_COOKIE)?.value);
  return id ? `a:${id}` : null;
}