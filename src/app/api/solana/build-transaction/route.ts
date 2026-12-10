import { NextResponse } from "next/server";

import { authenticateRequest } from "@/lib/auth/privy-server";
import { jsonError, logServerError } from "@/lib/security/errors";
import {
  RATE_LIMITS,
  checkRateLimit,
  rateLimitResponse,
} from "@/lib/security/rate-limit";
import {
  isPlainObject,
  isValidSolanaPublicKey,
  parsePositiveU64String,
} from "@/lib/security/validation";
import { registerAllAdapters } from "@/lib/solana/adapters";
import { getAdapter } from "@/lib/solana/registry";

export const runtime = "nodejs";
export const maxDuration = 60;

type BuildTransactionRequestBody = {
  catalogItemId?: unknown;
  walletPublicKey?: unknown;
  inputAmount?: unknown;
  widgets?: unknown;
};

export async function POST(request: Request): Promise<NextResponse> {
  const auth = await authenticateRequest(request, "api:solana:build-transaction");
  if (!auth.ok) return auth.response;

  const rl = checkRateLimit(auth.user.id, RATE_LIMITS.buildTx);
  if (!rl.allowed) return rateLimitResponse(rl);

  registerAllAdapters();

  let body: BuildTransactionRequestBody;
  try {
    const parsed = await request.json();
    if (!isPlainObject(parsed)) {
      return jsonError(400, "request body must be a JSON object");
    }
    body = parsed as BuildTransactionRequestBody;
  } catch {
    return jsonError(400, "request body must be valid JSON");
  }

  const { catalogItemId, walletPublicKey, inputAmount, widgets } = body;

  if (
    typeof catalogItemId !== "string" ||
    catalogItemId.length === 0 ||
    catalogItemId.length > 64
  ) {
    return jsonError(400, "catalogItemId (string) is required");
  }
  if (!isValidSolanaPublicKey(walletPublicKey)) {
    return jsonError(400, "walletPublicKey must be a valid Solana public key");
  }

  const parsedInputAmount = parsePositiveU64String(inputAmount);
  if (parsedInputAmount === null) {
    return jsonError(
      400,
      "inputAmount must be a positive u64 decimal string of raw base units (e.g., lamports).",
    );
  }

  if (widgets !== undefined && !isPlainObject(widgets)) {
    return jsonError(400, "widgets must be a plain JSON object");
  }

  const adapter = getAdapter(catalogItemId);
  if (!adapter) {
    return jsonError(404, `no adapter registered for "${catalogItemId}"`);
  }

  try {
    const result = await adapter.buildTransaction({
      walletPublicKey,
      inputAmount: parsedInputAmount,
      widgets: (widgets as Record<string, unknown> | undefined) ?? {},
    });
    return NextResponse.json(
      {
        transactionsBase64: result.transactionsBase64,
        expectedOutputAmount: result.expectedOutputAmount.toString(),
        outputMint: result.outputMint,
        fees: {
          networkLamports: result.fees.networkLamports.toString(),
          priorityLamports: result.fees.priorityLamports?.toString(),
        },
        warnings: result.warnings ?? [],
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (err) {
    logServerError(`api:solana:build-transaction:${catalogItemId}`, err);
    // Surface adapter validation errors cleanly without leaking raw upstream secrets.
    const message =
      err instanceof Error && err.message.length <= 240
        ? err.message
        : "buildTransaction failed";
    return jsonError(500, "buildTransaction failed", { detail: message });
  }
}
