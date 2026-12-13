import "server-only";

import { getAdapterCatalogEntry, getSwapAsset, type SwapAsset } from "./adapter-catalog";
import type {
  APYQuote,
  BuildTransactionParams,
  BuildTransactionResult,
  PositionSnapshot,
  ProtocolAdapter,
  ProtocolMetadata,
  ReadPositionParams,
  WidgetSchema,
} from "./types";

// Classic Jupiter Swap API on the keyless lite tier: builds standard unsigned
// VersionedTransactions that submit cleanly via our Helius RPC confirmation
// route, never break RFQ counter-signing, and support capped dynamic priority fees.
const JUPITER_LITE_QUOTE_URL = "https://lite-api.jup.ag/swap/v1/quote";
const JUPITER_LITE_SWAP_URL = "https://lite-api.jup.ag/swap/v1/swap";

const MAX_SLIPPAGE_BPS = 500;
const MIN_SLIPPAGE_BPS = 1;
const MAX_PRIORITY_FEE_LAMPORTS = 1_000_000; // 0.001 SOL cap per swap

const ENTRY = getAdapterCatalogEntry("jupiter-swap-sol-usdc")!;
const CATALOG_ITEM = ENTRY.catalogItem;
const WIDGETS: WidgetSchema[] = ENTRY.widgets;

const PROTOCOL: ProtocolMetadata = {
  id: "jupiter",
  name: "Jupiter",
  auditCount: 5,
  tvlUsd: 2_000_000_000,
  ageMonths: 42,
  riskTier: "shallows",
};

type JupiterQuoteResponse = {
  inputMint: string;
  outputMint: string;
  inAmount: string;
  outAmount: string;
  otherAmountThreshold: string;
  swapMode: string;
  slippageBps: number;
  priceImpactPct?: string;
  routePlan: unknown[];
  contextSlot?: number;
};

type JupiterSwapResponse = {
  swapTransaction: string;
  lastValidBlockHeight: number;
  prioritizationFeeLamports?: number;
};

async function readPosition(
  params: ReadPositionParams,
): Promise<PositionSnapshot | null> {
  void params;
  return null;
}

async function readRate(): Promise<APYQuote | null> {
  return null;
}

export type ResolvedSwap = {
  inputAsset: SwapAsset;
  outputAsset: SwapAsset;
  slippageBps: number;
};

function resolveSwapParams(params: BuildTransactionParams): ResolvedSwap {
  const inputBase = params.inputAmount;
  if (inputBase <= 0n) {
    throw new Error(
      `Jupiter swap requires a positive input amount (got ${inputBase.toString()})`,
    );
  }

  const inputSymbolWidget = params.widgets.inputAsset;
  const outputSymbolWidget = params.widgets.outputAsset;
  const inputSymbol =
    typeof inputSymbolWidget === "string" && inputSymbolWidget.length > 0
      ? inputSymbolWidget
      : "SOL";
  const outputSymbol =
    typeof outputSymbolWidget === "string" && outputSymbolWidget.length > 0
      ? outputSymbolWidget
      : "USDC";
  if (inputSymbol === outputSymbol) {
    throw new Error(
      `Jupiter swap input and output assets must differ (got ${inputSymbol}).`,
    );
  }

  const inputAsset = getSwapAsset(inputSymbol);
  const outputAsset = getSwapAsset(outputSymbol);
  if (!inputAsset) {
    throw new Error(`Jupiter swap: unsupported input asset "${inputSymbol}".`);
  }
  if (!outputAsset) {
    throw new Error(`Jupiter swap: unsupported output asset "${outputSymbol}".`);
  }

  const slippageBpsWidget = params.widgets.slippageBps;
  let slippageBps = 50;
  if (slippageBpsWidget !== undefined && slippageBpsWidget !== null) {
    if (
      typeof slippageBpsWidget !== "number" ||
      !Number.isFinite(slippageBpsWidget)
    ) {
      throw new Error("Jupiter swap: slippageBps must be a finite number");
    }
    const floored = Math.floor(slippageBpsWidget);
    if (floored < MIN_SLIPPAGE_BPS || floored > MAX_SLIPPAGE_BPS) {
      throw new Error(
        `Jupiter swap: slippageBps must be between ${MIN_SLIPPAGE_BPS} and ${MAX_SLIPPAGE_BPS} bps (got ${floored}).`,
      );
    }
    slippageBps = floored;
  }

  return { inputAsset, outputAsset, slippageBps };
}

function slippageWarnings(
  slippageBps: number,
  priceImpactPct?: string,
): string[] {
  const out: string[] = [];
  if (slippageBps >= 100) {
    out.push(
      `slippage tolerance is ${slippageBps.toString()} bps (${(slippageBps / 100).toFixed(2)}%) - confirm this is intended`,
    );
  }
  const impact = priceImpactPct ? Number.parseFloat(priceImpactPct) : 0;
  if (Number.isFinite(impact) && Math.abs(impact) >= 1.0) {
    out.push(`elevated route price impact (${impact.toFixed(2)}%)`);
  }
  return out;
}

async function buildViaQuoteSwap(
  params: BuildTransactionParams,
  resolved: ResolvedSwap,
  useConservativeMinOut = false,
): Promise<BuildTransactionResult> {
  const quoteUrl = new URL(JUPITER_LITE_QUOTE_URL);
  quoteUrl.searchParams.set("inputMint", resolved.inputAsset.mint);
  quoteUrl.searchParams.set("outputMint", resolved.outputAsset.mint);
  quoteUrl.searchParams.set("amount", params.inputAmount.toString());
  quoteUrl.searchParams.set("slippageBps", resolved.slippageBps.toString());
  quoteUrl.searchParams.set("swapMode", "ExactIn");

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (process.env.JUPITER_API_KEY) {
    headers["x-api-key"] = process.env.JUPITER_API_KEY;
  }

  const quoteRes = await fetch(quoteUrl.toString(), {
    method: "GET",
    headers,
    signal: AbortSignal.timeout(10_000),
  });
  if (!quoteRes.ok) {
    throw new Error(
      `Jupiter /quote returned HTTP ${quoteRes.status.toString()}`,
    );
  }
  const quote = (await quoteRes.json()) as JupiterQuoteResponse;
  if (!quote.outAmount) {
    throw new Error("Jupiter /quote returned no route output amount");
  }

  const swapRes = await fetch(JUPITER_LITE_SWAP_URL, {
    method: "POST",
    headers,
    body: JSON.stringify({
      quoteResponse: quote,
      userPublicKey: params.walletPublicKey,
      wrapAndUnwrapSol: true,
      dynamicComputeUnitLimit: true,
      prioritizationFeeLamports: {
        priorityLevelWithMaxLamports: {
          maxLamports: MAX_PRIORITY_FEE_LAMPORTS,
          priorityLevel: "high",
        },
      },
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!swapRes.ok) {
    throw new Error(
      `Jupiter /swap returned HTTP ${swapRes.status.toString()}`,
    );
  }
  const swap = (await swapRes.json()) as JupiterSwapResponse;
  if (!swap.swapTransaction) {
    throw new Error("Jupiter /swap returned no swapTransaction");
  }

  // Use post-slippage minimum output (`otherAmountThreshold`) when callers
  // chain speculatively without post-tx delta reads (e.g., leverage loop).
  const expectedOut =
    useConservativeMinOut && quote.otherAmountThreshold
      ? BigInt(quote.otherAmountThreshold)
      : BigInt(quote.outAmount);

  return {
    transactionsBase64: [swap.swapTransaction],
    expectedOutputAmount: expectedOut,
    outputMint: resolved.outputAsset.mint,
    fees: {
      networkLamports: 5000n,
      priorityLamports:
        typeof swap.prioritizationFeeLamports === "number"
          ? BigInt(swap.prioritizationFeeLamports)
          : undefined,
    },
    warnings: slippageWarnings(resolved.slippageBps, quote.priceImpactPct),
  };
}

async function buildTransaction(
  params: BuildTransactionParams,
): Promise<BuildTransactionResult> {
  const resolved = resolveSwapParams(params);
  // Use /quote + /swap so every returned VersionedTransaction submits cleanly
  // through our Helius RPC route (avoiding Ultra /order's bypassed /execute
  // RFQ signature failures) while our submit route parses actual balance deltas.
  return buildViaQuoteSwap(params, resolved, false);
}

/**
 * Speculative swap builder used by composite adapters (e.g. leverage loop)
 * before upstream borrow txs settle. Returns conservative `otherAmountThreshold`
 * as `expectedOutputAmount` so downstream iterations never overspend wallet SOL.
 */
export async function buildJupiterRouteSwap(
  params: BuildTransactionParams,
  resolved: ResolvedSwap,
  useConservativeMinOut = false,
): Promise<BuildTransactionResult> {
  return buildViaQuoteSwap(params, resolved, useConservativeMinOut);
}

export async function buildJupiterSwapLazy(
  params: BuildTransactionParams,
): Promise<BuildTransactionResult> {
  const resolved = resolveSwapParams(params);
  return buildViaQuoteSwap(params, resolved, true);
}

export const jupiterSolUsdcSwapAdapter: ProtocolAdapter = {
  catalogItemId: CATALOG_ITEM.id,
  catalogItem: CATALOG_ITEM,
  widgets: WIDGETS,
  protocol: PROTOCOL,
  readPosition,
  readRate,
  buildTransaction,
};
