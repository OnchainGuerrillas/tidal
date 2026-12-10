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
import { listAdapters } from "@/lib/solana/registry";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * GET /api/solana/positions/all?wallet=<pubkey>
 *
 * Walks every registered ProtocolAdapter, reads positions in parallel (sharing
 * cached market/oracle snapshots), and fetches live rates only for adapters
 * where the wallet actually holds a position.
 */
export async function GET(request: Request): Promise<NextResponse> {
  const auth = await authenticateRequest(request, "api:solana:positions:all");
  if (!auth.ok) return auth.response;

  const rl = checkRateLimit(auth.user.id, RATE_LIMITS.positions);
  if (!rl.allowed) return rateLimitResponse(rl);

  registerAllAdapters();

  const url = new URL(request.url);
  const wallet = url.searchParams.get("wallet");
  if (!isValidSolanaPublicKey(wallet)) {
    return jsonError(400, "valid ?wallet=<pubkey> is required");
  }

  const adapters = listAdapters();

  const results = await Promise.all(
    adapters.map(async (adapter) => {
      try {
        const position = await adapter.readPosition({
          walletPublicKey: wallet,
        });
        if (!position) {
          return {
            catalogItemId: adapter.catalogItemId,
            catalogItem: adapter.catalogItem,
            protocol: adapter.protocol,
            position: null,
            rate: null,
            error: null as string | null,
          };
        }
        const rate = await adapter.readRate().catch((rateErr) => {
          logServerError(`api:solana:positions:rate:${adapter.catalogItemId}`, rateErr);
          return null;
        });
        return {
          catalogItemId: adapter.catalogItemId,
          catalogItem: adapter.catalogItem,
          protocol: adapter.protocol,
          position: serializePositionSnapshot(position),
          rate,
          error: null as string | null,
        };
      } catch (err) {
        logServerError(`api:solana:positions:all:${adapter.catalogItemId}`, err);
        return {
          catalogItemId: adapter.catalogItemId,
          catalogItem: adapter.catalogItem,
          protocol: adapter.protocol,
          position: null,
          rate: null,
          error: "Failed to read protocol position",
        };
      }
    }),
  );

  return NextResponse.json(
    {
      wallet,
      fetchedAt: Date.now(),
      positions: results.filter((r) => r.position !== null || r.error !== null),
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
