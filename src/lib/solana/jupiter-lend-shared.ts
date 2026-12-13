import "server-only";

import { logServerError } from "@/lib/security/errors";
import { createTtlCache } from "@/lib/security/ttl-cache";

export const JUPITER_LEND_BASE_URL = "https://lite-api.jup.ag/lend/v1";
export const JUPITER_LEND_USDC_MINT =
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

export type JupiterLendVaultInfo = {
  assetMint: string;
  jlTokenMint?: string;
  supplyApy: number;
  decimals: number;
};

type RawEarnToken = Record<string, unknown>;

const vaultCache = createTtlCache<JupiterLendVaultInfo | null>(30_000, 4);

function buildJupiterHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (process.env.JUPITER_API_KEY) {
    headers["x-api-key"] = process.env.JUPITER_API_KEY;
  }
  return headers;
}

/**
 * Normalizes Jupiter Lend rate numbers across known API formats:
 * - Decimal (e.g. `0.065` -> 6.5% APY)
 * - Percent (e.g. `6.5` -> 0.065)
 * - Basis points / 1e4 integer (e.g. `650` -> 0.065)
 */
export function normalizeJupiterLendRate(raw: unknown): number | null {
  const n =
    typeof raw === "number"
      ? raw
      : typeof raw === "string"
        ? Number.parseFloat(raw)
        : Number.NaN;
  if (!Number.isFinite(n) || n < 0) return null;
  if (n === 0) return 0;
  if (n > 100) return n / 10_000;
  if (n > 1) return n / 100;
  return n;
}

function extractAssetMint(entry: RawEarnToken): string | undefined {
  if (typeof entry.assetAddress === "string") return entry.assetAddress;
  if (typeof entry.asset === "string") return entry.asset;
  if (
    entry.asset &&
    typeof entry.asset === "object" &&
    typeof (entry.asset as Record<string, unknown>).address === "string"
  ) {
    return (entry.asset as Record<string, unknown>).address as string;
  }
  return undefined;
}

function extractJlMint(entry: RawEarnToken): string | undefined {
  if (typeof entry.jlTokenMint === "string") return entry.jlTokenMint;
  if (typeof entry.address === "string") return entry.address;
  return undefined;
}

export async function fetchJupiterLendUsdcVault(): Promise<JupiterLendVaultInfo | null> {
  return vaultCache.getOrLoad(JUPITER_LEND_USDC_MINT, async () => {
    try {
      const res = await fetch(`${JUPITER_LEND_BASE_URL}/earn/tokens`, {
        method: "GET",
        headers: buildJupiterHeaders(),
        signal: AbortSignal.timeout(8_000),
      });
      if (!res.ok) return null;
      const body = (await res.json()) as unknown;
      const rows: RawEarnToken[] = Array.isArray(body)
        ? (body as RawEarnToken[])
        : body &&
            typeof body === "object" &&
            Array.isArray((body as { tokens?: unknown }).tokens)
          ? ((body as { tokens: RawEarnToken[] }).tokens)
          : [];

      const match = rows.find((row) => {
        const mint = extractAssetMint(row);
        const sym = typeof row.symbol === "string" ? row.symbol.toUpperCase() : "";
        return mint === JUPITER_LEND_USDC_MINT || sym === "JLUSDC";
      });
      if (!match) return null;

      const rate =
        normalizeJupiterLendRate(match.totalRate) ??
        normalizeJupiterLendRate(match.supplyRate) ??
        normalizeJupiterLendRate(match.supplyApy) ??
        normalizeJupiterLendRate(match.apy);
      if (rate === null) return null;

      const decimals =
        typeof match.decimals === "number" && Number.isInteger(match.decimals)
          ? match.decimals
          : 6;

      return {
        assetMint: JUPITER_LEND_USDC_MINT,
        jlTokenMint: extractJlMint(match),
        supplyApy: rate,
        decimals,
      };
    } catch (err) {
      logServerError("solana:jupiter-lend:tokens", err);
      return null;
    }
  });
}

export type JupiterLendPosition = {
  underlyingRaw: bigint;
  sharesRaw: bigint;
  decimals: number;
};

export async function fetchJupiterLendUsdcPosition(
  walletPublicKey: string,
): Promise<JupiterLendPosition | null> {
  try {
    const url = new URL(`${JUPITER_LEND_BASE_URL}/earn/positions`);
    url.searchParams.set("users", walletPublicKey);

    const res = await fetch(url.toString(), {
      method: "GET",
      headers: buildJupiterHeaders(),
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return null;

    const body = (await res.json()) as unknown;
    const rows: RawEarnToken[] = Array.isArray(body)
      ? (body as RawEarnToken[])
      : body &&
          typeof body === "object" &&
          Array.isArray((body as { positions?: unknown }).positions)
        ? ((body as { positions: RawEarnToken[] }).positions)
        : [];

    for (const row of rows) {
      const tokenObj =
        row.token && typeof row.token === "object"
          ? (row.token as RawEarnToken)
          : null;
      const assetMint =
        extractAssetMint(row) ??
        (tokenObj ? extractAssetMint(tokenObj) : undefined);
      if (assetMint !== JUPITER_LEND_USDC_MINT) continue;

      const underlyingStr =
        typeof row.underlyingAssets === "string"
          ? row.underlyingAssets
          : typeof row.underlyingBalance === "string"
            ? row.underlyingBalance
            : "0";
      const sharesStr =
        typeof row.shares === "string"
          ? row.shares
          : typeof row.lendingTokenShares === "string"
            ? row.lendingTokenShares
            : "0";

      const underlyingRaw = /^\d+$/.test(underlyingStr)
        ? BigInt(underlyingStr)
        : 0n;
      const sharesRaw = /^\d+$/.test(sharesStr) ? BigInt(sharesStr) : 0n;
      if (underlyingRaw <= 0n && sharesRaw <= 0n) continue;

      const decimals =
        tokenObj && typeof tokenObj.decimals === "number"
          ? tokenObj.decimals
          : 6;

      return {
        underlyingRaw: underlyingRaw > 0n ? underlyingRaw : sharesRaw,
        sharesRaw,
        decimals,
      };
    }
    return null;
  } catch (err) {
    logServerError("solana:jupiter-lend:positions", err);
    return null;
  }
}

export async function postJupiterLendTransaction(
  endpoint: "deposit" | "withdraw",
  params: { asset: string; signer: string; amount: string },
): Promise<string> {
  const res = await fetch(`${JUPITER_LEND_BASE_URL}/earn/${endpoint}`, {
    method: "POST",
    headers: buildJupiterHeaders(),
    body: JSON.stringify(params),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    throw new Error(
      `Jupiter Lend /earn/${endpoint} returned HTTP ${res.status.toString()}`,
    );
  }
  const body = (await res.json()) as { transaction?: unknown };
  if (typeof body.transaction !== "string" || body.transaction.length === 0) {
    throw new Error(
      `Jupiter Lend /earn/${endpoint} returned no transaction payload`,
    );
  }
  return body.transaction;
}

export function formatUsdcBaseUnits(raw: bigint, decimals = 6): string {
  const factor = 10n ** BigInt(decimals);
  const whole = raw / factor;
  const frac = (raw % factor).toString().padStart(decimals, "0").slice(0, 2);
  return `${whole.toString()}.${frac}`;
}
