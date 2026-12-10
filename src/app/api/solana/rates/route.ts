import { NextResponse } from "next/server";

import { jsonError, logServerError } from "@/lib/security/errors";
import {
  RATE_LIMITS,
  checkRateLimit,
  getClientIp,
  rateLimitResponse,
} from "@/lib/security/rate-limit";
import { createTtlCache } from "@/lib/security/ttl-cache";
import { registerAllAdapters } from "@/lib/solana/adapters";
import { getAdapter } from "@/lib/solana/registry";
import type { APYQuote } from "@/lib/solana/types";

export const runtime = "nodejs";
export const maxDuration = 30;

const rateCache = createTtlCache<APYQuote | null>(30_000, 64);

export async function GET(request: Request): Promise<NextResponse> {
  const rl = checkRateLimit(getClientIp(request), RATE_LIMITS.rates);
  if (!rl.allowed) return rateLimitResponse(rl);

  registerAllAdapters();

  const url = new URL(request.url);
  const catalogItemId = url.searchParams.get("catalogItemId");

  if (!catalogItemId || catalogItemId.length > 64) {
    return jsonError(400, "missing ?catalogItemId=<id>");
  }

  const adapter = getAdapter(catalogItemId);
  if (!adapter) {
    return jsonError(404, `no adapter registered for "${catalogItemId}"`);
  }

  try {
    const rate = await rateCache.getOrLoad(catalogItemId, () =>
      adapter.readRate(),
    );
    return NextResponse.json(
      {
        catalogItemId,
        protocol: adapter.protocol,
        rate,
      },
      { headers: { "Cache-Control": "public, max-age=15, stale-while-revalidate=30" } },
    );
  } catch (err) {
    logServerError(`api:solana:rates:${catalogItemId}`, err);
    return jsonError(500, "adapter readRate failed");
  }
}
