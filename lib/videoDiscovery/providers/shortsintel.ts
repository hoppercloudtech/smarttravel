// Server-only. Endpoints and fields used here come from ShortsIntel's published API reference:
//   POST /v1/videos/search, POST /v1/videos/lookup/batch, GET /v1/runs/{id}, GET /v1/account/balance
import { ProviderError } from "@/lib/videoDiscovery/types";

const BASE = "https://www.shortsintel.com";

export const SEARCH_CREDITS_PER_PLATFORM = 3;
export const LOOKUP_CREDITS_PER_VIDEO = 3;

export type SiVideo = {
  platform: string;
  id: string;
  url: string | null;
  description: string | null;
  posted_at: string | null;
  duration_seconds: number | null;
  thumbnail_url: string | null;
  hashtags: string[];
  creator: { handle: string | null; name: string } | null;
  language: string | null;
  title: string | null;
  commerce: { is_ad: boolean | null } | null;
  location: { name: string } | null;
  format: string | null;
  engagement: { views: number | null; likes: number | null; comments: number | null; shares: number | null; saves: number | null } | null;
};

const FATAL = new Set([
  "missing_authorization", "invalid_key", "key_revoked", "key_expired", "forbidden", "key_scope_insufficient",
  "insufficient_balance", "key_spend_cap_exceeded", "max_credits_exceeded", "missing_api_key",
]);
const RETRYABLE = new Set([
  "rate_limit_exceeded", "concurrency_limit_exceeded", "source_unavailable", "service_unavailable",
  "vendor_error", "internal_error", "timeout",
]);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let lastCall = 0;
async function throttle() {
  const wait = 1100 - (Date.now() - lastCall); // stay well under 60 requests/minute/key
  if (wait > 0) await sleep(wait);
  lastCall = Date.now();
}

async function toError(res: Response): Promise<ProviderError> {
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  const code = typeof body?.code === "string" ? body.code : `http_${res.status}`;
  const ra = Number(body?.retry_after_seconds ?? res.headers.get("retry-after") ?? 0) || undefined;
  return new ProviderError({
    provider: "SHORTSINTEL", code, status: res.status,
    message: String(body?.detail ?? res.statusText ?? "ShortsIntel error").slice(0, 300),
    fatal: FATAL.has(code), retryable: RETRYABLE.has(code) || res.status >= 500, retryAfterSeconds: ra,
  });
}

async function raw(method: "GET" | "POST", path: string, deadline: number, body?: unknown, idem?: string): Promise<Response> {
  const key = process.env.SHORTSINTEL_API_KEY;
  if (!key) throw new ProviderError({ provider: "SHORTSINTEL", code: "missing_api_key", message: "SHORTSINTEL_API_KEY is not set.", fatal: true });
  await throttle();
  try {
    return await fetch(BASE + path, {
      method,
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        ...(idem ? { "Idempotency-Key": idem } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(Math.max(1000, deadline - Date.now())),
      cache: "no-store",
    });
  } catch {
    throw new ProviderError({ provider: "SHORTSINTEL", code: "timeout", message: "ShortsIntel request timed out or failed.", retryable: true });
  }
}

type Envelope<T> = { run: { id: string; status: string; charge_credits: number; cached: boolean }; result?: T; error?: { code?: string; retryable?: boolean } };

async function call<T>(path: string, body: unknown, deadline: number): Promise<Envelope<T>> {
  const idem = crypto.randomUUID();
  let res = await raw("POST", path, deadline, body, idem);
  if (res.status === 200) return (await res.json()) as Envelope<T>;
  if (res.status !== 202) throw await toError(res);

  const first = (await res.json()) as Envelope<T>;
  const runId = first.run.id;
  while (Date.now() < deadline - 1500) {
    const ra = Number(res.headers.get("retry-after")) || 3;
    await sleep(Math.min(ra, 5) * 1000);
    res = await raw("GET", `/v1/runs/${encodeURIComponent(runId)}`, deadline);
    if (!res.ok && res.status !== 202) throw await toError(res);
    const env = (await res.json()) as Envelope<T>;
    if (env.run?.status === "completed" || env.run?.status === "partial") return env;
    if (env.run?.status === "failed") {
      const code = env.error?.code ?? "run_failed";
      throw new ProviderError({ provider: "SHORTSINTEL", code, message: `ShortsIntel run failed (${code}).`, fatal: FATAL.has(code), retryable: env.error?.retryable ?? true });
    }
  }
  throw new ProviderError({ provider: "SHORTSINTEL", code: "timeout", message: "ShortsIntel run did not finish in time.", retryable: true });
}

export async function searchVideos(opts: {
  query: string; platform: "TIKTOK" | "INSTAGRAM" | "YOUTUBE"; limit?: number; timeoutMs?: number;
}): Promise<{ items: SiVideo[]; credits: number; cached: boolean; coverage: string | null }> {
  const plat = opts.platform.toLowerCase();
  const deadline = Date.now() + (opts.timeoutMs ?? 20_000);
  const env = await call<{ items: SiVideo[]; coverage?: Record<string, string> }>(
    "/v1/videos/search",
    {
      query: opts.query.slice(0, 200),
      platforms: [plat],
      limit: Math.min(30, opts.limit ?? 30),
      window: "all",
      sort: "relevance",
      wait: 15,
      max_credits: SEARCH_CREDITS_PER_PLATFORM,
    },
    deadline,
  );
  const items = env.result?.items ?? [];
  const coverage = env.result?.coverage?.[plat] ?? null;
  if (coverage?.startsWith("failed") && items.length === 0) {
    throw new ProviderError({ provider: "SHORTSINTEL", code: "source_unavailable", message: `ShortsIntel could not read ${plat} (${coverage}).`, retryable: true });
  }
  return { items, credits: env.run.charge_credits ?? 0, cached: !!env.run.cached, coverage };
}

export type LookupItem = { input: string; status: "completed" | "failed"; video?: SiVideo; errorCode?: string };

export async function lookupBatch(urls: string[], timeoutMs = 25_000): Promise<{ items: LookupItem[]; credits: number }> {
  const deadline = Date.now() + timeoutMs;
  const env = await call<{ items: Array<{ input: unknown; status: "completed" | "failed"; video?: SiVideo; error?: { code?: string } }> }>(
    "/v1/videos/lookup/batch",
    { urls: urls.slice(0, 100), wait: 20, max_credits: urls.slice(0, 100).length * LOOKUP_CREDITS_PER_VIDEO },
    deadline,
  );
  const items = (env.result?.items ?? []).map((i) => ({
    input: String(i.input ?? ""), status: i.status, video: i.video, errorCode: i.error?.code,
  }));
  return { items, credits: env.run.charge_credits ?? 0 };
}

/** Free call. Returns null whenever the balance can't be read; never fabricates a number. */
export async function getBalance(): Promise<number | null> {
  try {
    const res = await raw("GET", "/v1/account/balance", Date.now() + 8000);
    if (!res.ok) return null;
    const b = (await res.json()) as Record<string, unknown>;
    for (const k of ["balance_credits", "balance", "credits"]) if (typeof b[k] === "number") return b[k] as number;
    return null;
  } catch {
    return null;
  }
}