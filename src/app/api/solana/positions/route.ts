import { NextResponse } from "next/server";

import { authenticateRequest } from "@/lib/auth/privy-server";
import { jsonError, logServerError } from "@/lib/security/errors";
import {
  RATE_LIMITS,
  checkRateLimit,
  rateLimitResponse,
} from "@/lib/security/rate-limit";
import {
  isValidSolanaPublicKey,
  serializePositionSnapshot,
} from "@/lib/security/validation";
import { registerAllAdapters } from "@/lib/solana/adapters";
import { getAdapter } from "@/lib/solana/registry";

export const runtime = "nodejs";
export const maxDuration = 30;

export async function GET(request: Request): Promise<NextResponse> {
  const auth = await authenticateRequest(request, "api:solana:positions");
  if (!auth.ok) return auth.response;

  const rl = checkRateLimit(auth.user.id, RATE_LIMITS.positions);
  if (!rl.allowed) return rateLimitResponse(rl);

  registerAllAdapters();

  const url = new URL(request.url);
  const wallet = url.searchParams.get("wallet");
  const catalogItemId = url.searchParams.get("catalogItemId");

  if (!isValidSolanaPublicKey(wallet)) {
    return jsonError(400, "valid ?wallet=<pubkey> is required");
  }
  if (!catalogItemId || catalogItemId.length > 64) {
    return jsonError(400, "missing ?catalogItemId=<id>");
  }

  const adapter = getAdapter(catalogItemId);
  if (!adapter) {
    return jsonError(404, `no adapter registered for "${catalogItemId}"`);
  }

  try {
    const [position, rate] = await Promise.all([
      adapter.readPosition({ walletPublicKey: wallet }),
      adapter.readRate(),
    ]);
    return NextResponse.json(
      {
        catalogItemId,
        protocol: adapter.protocol,
        position: serializePositionSnapshot(position),
        rate,
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (err) {
    logServerError(`api:solana:positions:${catalogItemId}`, err);
    return jsonError(500, "adapter read failed");
  }
}
