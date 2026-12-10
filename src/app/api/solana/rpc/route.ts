import { NextResponse } from "next/server";

import { authenticateRequest } from "@/lib/auth/privy-server";
import { jsonError, logServerError } from "@/lib/security/errors";
import {
  RATE_LIMITS,
  checkRateLimit,
  rateLimitResponse,
} from "@/lib/security/rate-limit";
import { validateRpcProxyBody } from "@/lib/security/validation";

export const runtime = "nodejs";
export const maxDuration = 30;

export async function POST(request: Request): Promise<NextResponse> {
  const auth = await authenticateRequest(request, "api:solana:rpc");
  if (!auth.ok) return auth.response;

  const rl = checkRateLimit(auth.user.id, RATE_LIMITS.rpc);
  if (!rl.allowed) return rateLimitResponse(rl);

  const url = process.env.HELIUS_RPC_URL;
  if (!url) {
    logServerError("api:solana:rpc", "HELIUS_RPC_URL is not configured");
    return jsonError(500, "Solana RPC is not configured on the server");
  }

  let rawBody: string;
  try {
    rawBody = await request.text();
  } catch {
    return jsonError(400, "Failed to read request body");
  }

  const validated = validateRpcProxyBody(rawBody);
  if (!validated.ok) {
    return jsonError(validated.status, validated.error);
  }

  try {
    const upstream = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: validated.serialized,
      signal: AbortSignal.timeout(10_000),
    });
    const text = await upstream.text();
    return new NextResponse(text, {
      status: upstream.status,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err) {
    logServerError(`api:solana:rpc:${validated.method}`, err);
    return jsonError(502, "Solana RPC upstream request failed");
  }
}
