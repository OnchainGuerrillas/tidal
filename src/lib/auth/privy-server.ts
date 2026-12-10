import "server-only";

import { PrivyClient } from "@privy-io/server-auth";
import { eq, sql } from "drizzle-orm";
import { NextResponse, type NextRequest } from "next/server";

import { db } from "@/lib/db/client";
import { users, type User } from "@/lib/db/schema";
import { logServerError } from "@/lib/security/errors";

let cachedPrivy: PrivyClient | null = null;

function getPrivyClient(): PrivyClient {
  if (cachedPrivy) return cachedPrivy;
  const appId = process.env.NEXT_PUBLIC_PRIVY_APP_ID;
  const appSecret = process.env.PRIVY_SECRET_KEY;
  if (!appId || !appSecret) {
    throw new Error(
      "Privy is not configured. Set NEXT_PUBLIC_PRIVY_APP_ID and PRIVY_SECRET_KEY in the environment.",
    );
  }
  cachedPrivy = new PrivyClient(appId, appSecret);
  return cachedPrivy;
}

export class UnauthorizedError extends Error {
  constructor(message = "Unauthorized") {
    super(message);
    this.name = "UnauthorizedError";
  }
}

type ExtractedToken = {
  token: string;
  source: "bearer" | "cookie";
};

function extractToken(req: Request | NextRequest): ExtractedToken | null {
  const header = req.headers.get("authorization");
  if (header && header.toLowerCase().startsWith("bearer ")) {
    const token = header.slice(7).trim();
    return token ? { token, source: "bearer" } : null;
  }
  const cookie = req.headers.get("cookie");
  if (!cookie) return null;
  for (const part of cookie.split(";")) {
    const [rawName, ...rest] = part.split("=");
    if (!rawName) continue;
    if (rawName.trim() === "privy-token") {
      try {
        const decoded = decodeURIComponent(rest.join("=")).trim();
        return decoded ? { token: decoded, source: "cookie" } : null;
      } catch {
        // Malformed percent-encoding in cookie header -> treat as absent token (401, not 500).
        return null;
      }
    }
  }
  return null;
}

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function assertSameOriginForCookieAuth(req: Request | NextRequest): void {
  if (!MUTATING_METHODS.has(req.method.toUpperCase())) return;
  const origin = req.headers.get("origin");
  if (!origin) return;
  try {
    const requestOrigin = new URL(req.url).origin;
    if (origin !== requestOrigin) {
      throw new UnauthorizedError("cross-origin cookie request rejected");
    }
  } catch (err) {
    if (err instanceof UnauthorizedError) throw err;
    throw new UnauthorizedError("invalid request origin");
  }
}

/**
 * Verifies the request's Privy auth token, ensures a `users` row exists for
 * `privy_user_id` (read-first to avoid write amplification on GETs), and returns
 * the DB user. Throws UnauthorizedError if the token is missing or invalid;
 * lets server configuration errors propagate as 500.
 */
export async function requireUser(req: Request | NextRequest): Promise<User> {
  const extracted = extractToken(req);
  if (!extracted) throw new UnauthorizedError("missing auth token");

  if (extracted.source === "cookie") {
    assertSameOriginForCookieAuth(req);
  }

  // Resolve client BEFORE the token-verification try/catch so missing server
  // env vars surface as 500 rather than being masked as 401.
  const privy = getPrivyClient();

  let claims;
  try {
    claims = await privy.verifyAuthToken(extracted.token);
  } catch {
    throw new UnauthorizedError("invalid auth token");
  }

  const privyUserId = claims.userId;
  if (!privyUserId) throw new UnauthorizedError("token missing userId");

  const [existing] = await db
    .select()
    .from(users)
    .where(eq(users.privyUserId, privyUserId))
    .limit(1);

  if (existing) {
    return existing;
  }

  const [inserted] = await db
    .insert(users)
    .values({ privyUserId })
    .onConflictDoNothing({ target: users.privyUserId })
    .returning();

  if (inserted) {
    return inserted;
  }

  const [raced] = await db
    .select()
    .from(users)
    .where(eq(users.privyUserId, privyUserId))
    .limit(1);

  if (!raced) {
    throw new Error("failed to resolve user record after upsert");
  }
  return raced;
}

/**
 * Shared route-boundary helper: returns either the authenticated DB user or a
 * ready-to-return 401/500 NextResponse (with no-store headers).
 */
export async function authenticateRequest(
  req: Request | NextRequest,
  context = "auth",
): Promise<{ ok: true; user: User } | { ok: false; response: NextResponse }> {
  try {
    const user = await requireUser(req);
    return { ok: true, user };
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      return {
        ok: false,
        response: NextResponse.json(
          { error: err.message },
          { status: 401, headers: { "Cache-Control": "private, no-store" } },
        ),
      };
    }
    logServerError(context, err);
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Authentication service unavailable" },
        { status: 500, headers: { "Cache-Control": "private, no-store" } },
      ),
    };
  }
}

export type LinkedAccount =
  | {
      kind: "wallet";
      address: string;
      chainType: string | null;
      walletClientType: string | null;
    }
  | { kind: "email"; email: string }
  | { kind: "oauth"; provider: string; email: string | null };

export type PrivyProfileSnapshot = {
  primaryWalletAddress: string | null;
  email: string | null;
  linkedAccounts: LinkedAccount[];
};

function sanitizeLinkedAccounts(
  raw: Array<{ type: string } & Record<string, unknown>>,
): LinkedAccount[] {
  const out: LinkedAccount[] = [];
  for (const account of raw) {
    if (account.type === "wallet" && typeof account.address === "string") {
      out.push({
        kind: "wallet",
        address: account.address,
        chainType: typeof account.chainType === "string" ? account.chainType : null,
        walletClientType:
          typeof account.walletClientType === "string"
            ? account.walletClientType
            : null,
      });
    } else if (account.type === "email" && typeof account.address === "string") {
      out.push({ kind: "email", email: account.address });
    } else if (account.type.endsWith("_oauth")) {
      out.push({
        kind: "oauth",
        provider: account.type.replace(/_oauth$/, ""),
        email: typeof account.email === "string" ? account.email : null,
      });
    }
  }
  return out;
}

/**
 * Fetches the Privy user, returning a sanitized snapshot of identity-relevant
 * fields. Gracefully degrades to null if Privy REST is transiently unavailable.
 */
export async function getPrivyProfileSnapshot(
  privyUserId: string,
): Promise<PrivyProfileSnapshot | null> {
  try {
    const user = await getPrivyClient().getUserById(privyUserId);
    if (!user) return null;

    const linkedAccounts = sanitizeLinkedAccounts(
      user.linkedAccounts as unknown as Array<
        { type: string } & Record<string, unknown>
      >,
    );

    const wallets = linkedAccounts.filter(
      (a): a is Extract<LinkedAccount, { kind: "wallet" }> => a.kind === "wallet",
    );
    const solana = wallets.find((w) => w.chainType === "solana") ?? wallets[0] ?? null;
    const emailAccount = linkedAccounts.find(
      (a): a is Extract<LinkedAccount, { kind: "email" }> => a.kind === "email",
    );

    return {
      primaryWalletAddress: solana?.address ?? null,
      email: emailAccount?.email ?? null,
      linkedAccounts,
    };
  } catch (err) {
    logServerError("privy:getUserById", err);
    return null;
  }
}

/**
 * Persists primaryWalletAddress on the users row if it's currently null.
 * Returns the (possibly updated) snapshot for downstream rendering.
 */
export async function ensurePrimaryWallet(
  user: User,
): Promise<PrivyProfileSnapshot> {
  const snapshot = (await getPrivyProfileSnapshot(user.privyUserId)) ?? {
    primaryWalletAddress: user.primaryWalletAddress ?? null,
    email: null,
    linkedAccounts: [],
  };

  if (!user.primaryWalletAddress && snapshot.primaryWalletAddress) {
    await db
      .update(users)
      .set({
        primaryWalletAddress: snapshot.primaryWalletAddress,
        updatedAt: sql`now()`,
      })
      .where(eq(users.id, user.id));
  } else if (user.primaryWalletAddress && !snapshot.primaryWalletAddress) {
    snapshot.primaryWalletAddress = user.primaryWalletAddress;
  }

  return snapshot;
}
