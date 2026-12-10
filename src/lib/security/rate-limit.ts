import { NextResponse } from "next/server";

type Bucket = {
  timestamps: number[];
};

const globalStore = globalThis as unknown as {
  __tidalRateLimitBuckets?: Map<string, Bucket>;
};

const buckets =
  globalStore.__tidalRateLimitBuckets ??
  (globalStore.__tidalRateLimitBuckets = new Map<string, Bucket>());

const MAX_BUCKETS = 10_000;

export type RateLimitConfig = {
  /** Logical route bucket name, e.g. "api:chat". */
  route: string;
  /** Maximum requests permitted within windowMs. */
  limit: number;
  /** Sliding window size in milliseconds. */
  windowMs: number;
};

export type RateLimitResult = {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
};

export function checkRateLimit(
  subjectKey: string,
  config: RateLimitConfig,
  now = Date.now(),
): RateLimitResult {
  const key = `${config.route}:${subjectKey}`;
  const cutoff = now - config.windowMs;

  // Bounded sweep to prevent unbounded memory growth across long-lived workers.
  if (buckets.size > MAX_BUCKETS) {
    for (const [k, b] of buckets) {
      if (b.timestamps.length === 0 || b.timestamps[b.timestamps.length - 1] < cutoff) {
        buckets.delete(k);
      }
    }
  }

  let bucket = buckets.get(key);
  if (!bucket) {
    bucket = { timestamps: [] };
    buckets.set(key, bucket);
  }

  while (bucket.timestamps.length > 0 && bucket.timestamps[0] <= cutoff) {
    bucket.timestamps.shift();
  }

  if (bucket.timestamps.length >= config.limit) {
    const oldest = bucket.timestamps[0] ?? now;
    const retryAfterMs = Math.max(1000, oldest + config.windowMs - now);
    return {
      allowed: false,
      remaining: 0,
      retryAfterSec: Math.ceil(retryAfterMs / 1000),
    };
  }

  bucket.timestamps.push(now);
  return {
    allowed: true,
    remaining: Math.max(0, config.limit - bucket.timestamps.length),
    retryAfterSec: 0,
  };
}

export function getClientIp(req: Request): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = req.headers.get("x-real-ip")?.trim();
  return realIp || "unknown";
}

export function rateLimitResponse(result: RateLimitResult): NextResponse {
  return NextResponse.json(
    {
      error: "Too many requests. Please slow down and try again shortly.",
      retryAfterSec: result.retryAfterSec,
    },
    {
      status: 429,
      headers: {
        "Retry-After": result.retryAfterSec.toString(),
        "Cache-Control": "private, no-store",
      },
    },
  );
}

export function resetRateLimitsForTesting(): void {
  buckets.clear();
}

export const RATE_LIMITS = {
  chat: { route: "api:chat", limit: 20, windowMs: 60_000 },
  rpc: { route: "api:solana:rpc", limit: 120, windowMs: 60_000 },
  buildTx: { route: "api:solana:build-tx", limit: 30, windowMs: 60_000 },
  submitTx: { route: "api:solana:submit-tx", limit: 20, windowMs: 60_000 },
  positions: { route: "api:solana:positions", limit: 40, windowMs: 60_000 },
  rates: { route: "api:solana:rates", limit: 90, windowMs: 60_000 },
  prices: { route: "api:solana:prices", limit: 90, windowMs: 60_000 },
  workspacesWrite: { route: "api:workspaces:write", limit: 60, windowMs: 60_000 },
  runsWrite: { route: "api:runs:write", limit: 30, windowMs: 60_000 },
} as const satisfies Record<string, RateLimitConfig>;
