import { NextResponse } from "next/server";

import { logServerError } from "@/lib/security/errors";
import {
  RATE_LIMITS,
  checkRateLimit,
  getClientIp,
  rateLimitResponse,
} from "@/lib/security/rate-limit";
import { createTtlCache } from "@/lib/security/ttl-cache";
import { SWAP_ASSETS } from "@/lib/solana/adapter-catalog";

export const runtime = "nodejs";
export const maxDuration = 15;

type PriceEntry = {
  usdPrice: number;
  source: string;
  fetchedAt: number;
};

type PriceResponse = {
  prices: Record<string, PriceEntry>;
  errors: string[];
};

const JUPITER_PRICE_URL = "https://lite-api.jup.ag/price/v3";
const MAX_SYMBOLS = 20;

type JupiterPriceItem = {
  usdPrice?: number;
  blockId?: number;
  decimals?: number;
  priceChange24h?: number;
};

type JupiterPriceResponse = Record<string, JupiterPriceItem>;

const jupiterPriceCache = createTtlCache<JupiterPriceResponse>(30_000, 32);

export async function GET(
  request: Request,
): Promise<NextResponse<PriceResponse> | NextResponse> {
  const rl = checkRateLimit(getClientIp(request), RATE_LIMITS.prices);
  if (!rl.allowed) return rateLimitResponse(rl);

  const url = new URL(request.url);
  const symbolsParam = url.searchParams.get("symbols");
  if (!symbolsParam) {
    return NextResponse.json(
      { prices: {}, errors: ["missing ?symbols=<comma,separated>"] },
      { status: 400 },
    );
  }

  const requestedSymbols = symbolsParam
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s.length <= 24);

  if (requestedSymbols.length === 0 || requestedSymbols.length > MAX_SYMBOLS) {
    return NextResponse.json(
      {
        prices: {},
        errors: [`symbols must contain between 1 and ${MAX_SYMBOLS} entries`],
      },
      { status: 400 },
    );
  }

  const symbolToMint = new Map<string, string>();
  const unknownSymbols: string[] = [];
  for (const symbol of requestedSymbols) {
    const asset = SWAP_ASSETS.find(
      (a) => a.symbol.toLowerCase() === symbol.toLowerCase(),
    );
    if (asset) {
      symbolToMint.set(asset.symbol, asset.mint);
    } else {
      unknownSymbols.push(symbol);
    }
  }

  const errors: string[] = unknownSymbols.map(
    (s) => `unknown symbol "${s}" (no entry in SWAP_ASSETS)`,
  );

  if (symbolToMint.size === 0) {
    return NextResponse.json({ prices: {}, errors });
  }

  const prices: Record<string, PriceEntry> = {};

  try {
    const sortedMints = Array.from(symbolToMint.values()).sort();
    const ids = sortedMints.join(",");
    const body = await jupiterPriceCache.getOrLoad(ids, async () => {
      const response = await fetch(
        `${JUPITER_PRICE_URL}?ids=${encodeURIComponent(ids)}`,
        {
          method: "GET",
          headers: { "Content-Type": "application/json" },
          signal: AbortSignal.timeout(8_000),
        },
      );
      if (!response.ok) {
        throw new Error(`Jupiter price API HTTP ${response.status.toString()}`);
      }
      return (await response.json()) as JupiterPriceResponse;
    });

    const fetchedAt = Date.now();
    for (const [symbol, mint] of symbolToMint) {
      const entry = body[mint];
      if (entry?.usdPrice !== undefined && Number.isFinite(entry.usdPrice)) {
        prices[symbol] = {
          usdPrice: entry.usdPrice,
          source: "jupiter",
          fetchedAt,
        };
      }
    }
  } catch (err) {
    logServerError("api:solana:prices", err);
    errors.push("Jupiter price fetch failed");
  }

  for (const symbol of symbolToMint.keys()) {
    if (prices[symbol]) continue;
    if (symbol === "USDC" || symbol === "USDT") {
      prices[symbol] = {
        usdPrice: 1,
        source: "peg-fallback",
        fetchedAt: Date.now(),
      };
    }
  }

  return NextResponse.json(
    { prices, errors },
    { headers: { "Cache-Control": "public, max-age=15, stale-while-revalidate=30" } },
  );
}
