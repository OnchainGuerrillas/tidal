import { NextResponse } from "next/server";

import { authenticateRequest } from "@/lib/auth/privy-server";
import { jsonError, logServerError } from "@/lib/security/errors";
import {
  RATE_LIMITS,
  checkRateLimit,
  rateLimitResponse,
} from "@/lib/security/rate-limit";
import {
  decodeSolanaTransactionBase64,
  isPlainObject,
  isValidSolanaPublicKey,
} from "@/lib/security/validation";
import { getSolanaWeb3Connection } from "@/lib/solana/connection";
import { parseConfirmedOutputDelta } from "@/lib/solana/receipt-delta";

export const runtime = "nodejs";
export const maxDuration = 60;

type SubmitRequestBody = {
  transactionBase64?: unknown;
  walletPublicKey?: unknown;
  outputMint?: unknown;
};

export async function POST(request: Request): Promise<NextResponse> {
  const auth = await authenticateRequest(request, "api:solana:submit-transaction");
  if (!auth.ok) return auth.response;

  const rl = checkRateLimit(auth.user.id, RATE_LIMITS.submitTx);
  if (!rl.allowed) return rateLimitResponse(rl);

  let body: SubmitRequestBody;
  try {
    const parsed = await request.json();
    if (!isPlainObject(parsed)) {
      return jsonError(400, "request body must be a JSON object");
    }
    body = parsed as SubmitRequestBody;
  } catch {
    return jsonError(400, "request body must be valid JSON");
  }

  const decoded = decodeSolanaTransactionBase64(body.transactionBase64);
  if (!decoded.ok) {
    return jsonError(400, decoded.error);
  }

  let signature: string;
  const connection = getSolanaWeb3Connection();

  try {
    // Never honor client-controlled skipPreflight: preflight simulation is a
    // critical guard against broadcasting malformed/failing transactions.
    signature = await connection.sendRawTransaction(decoded.bytes, {
      skipPreflight: false,
      preflightCommitment: "confirmed",
      maxRetries: 3,
    });
  } catch (err) {
    logServerError("api:solana:submit-transaction:send", err);
    const detail =
      err instanceof Error && err.message.length <= 240
        ? err.message
        : "Transaction simulation or broadcast failed";
    return jsonError(500, "submit failed", { detail });
  }

  // Poll for confirmation so downstream nodes observe settled on-chain state.
  // Wrap individual status queries in try/catch so a transient RPC hiccup
  // never discards an already-broadcast signature.
  const deadline = Date.now() + 45_000;
  let confirmedError: unknown = null;
  let consecutivePollErrors = 0;

  while (Date.now() < deadline) {
    try {
      const status = await connection.getSignatureStatus(signature, {
        searchTransactionHistory: true,
      });
      consecutivePollErrors = 0;
      const value = status.value;
      if (value?.err) {
        confirmedError = value.err;
        break;
      }
      const cs = value?.confirmationStatus;
      if (cs === "confirmed" || cs === "finalized") {
        let actualOutputAmount: string | undefined;
        if (
          isValidSolanaPublicKey(body.walletPublicKey) &&
          isValidSolanaPublicKey(body.outputMint)
        ) {
          const delta = await parseConfirmedOutputDelta({
            connection,
            signature,
            walletAddress: body.walletPublicKey,
            outputMint: body.outputMint,
          });
          if (delta !== null && delta > 0n) {
            actualOutputAmount = delta.toString();
          }
        }
        return NextResponse.json(
          {
            signature,
            confirmationStatus: cs,
            confirmedSlot: value?.slot,
            ...(actualOutputAmount ? { actualOutputAmount } : {}),
          },
          { headers: { "Cache-Control": "private, no-store" } },
        );
      }
    } catch (pollErr) {
      consecutivePollErrors += 1;
      logServerError("api:solana:submit-transaction:poll", pollErr);
      if (consecutivePollErrors >= 5) {
        return jsonError(502, "confirmation status check failed", {
          signature,
          detail: "Transaction was broadcast, but RPC status polling failed transiently.",
        });
      }
    }

    await new Promise((resolve) => setTimeout(resolve, 1000));
  }

  if (confirmedError !== null) {
    return jsonError(500, "transaction failed on-chain", {
      detail: JSON.stringify(confirmedError),
      signature,
    });
  }

  return jsonError(504, "confirmation timeout (45s)", { signature });
}
