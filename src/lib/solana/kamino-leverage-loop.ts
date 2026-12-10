import "server-only";

import { address } from "@solana/kit";

import {
  decimalToBaseUnits,
  getAdapterCatalogEntry,
} from "./adapter-catalog";
import { getSolanaRpc } from "./connection";
import { buildJupiterSwapLazy } from "./jupiter-swap";
import { kaminoSupplyAndBorrowAdapter } from "./kamino-borrow";
import {
  SOL_MINT_ADDRESS,
  USDC_MINT_ADDRESS,
  loadKaminoMainMarket,
} from "./kamino-shared";
import type {
  APYQuote,
  BuildTransactionParams,
  BuildTransactionResult,
  PositionSnapshot,
  ProtocolAdapter,
  ReadPositionParams,
  WidgetSchema,
} from "./types";

const ENTRY = getAdapterCatalogEntry("kamino-leverage-loop")!;
const CATALOG_ITEM = ENTRY.catalogItem;
const WIDGETS: WidgetSchema[] = ENTRY.widgets;

const SOL_DECIMALS = 9;
const USDC_DECIMALS = 6;
const SOL_PRICE_FALLBACK_USD = 150;

async function fetchLiveSolPriceUsd(): Promise<number | null> {
  try {
    const response = await fetch(
      "https://lite-api.jup.ag/price/v3?ids=So11111111111111111111111111111111111111112",
      {
        method: "GET",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(8_000),
      },
    );
    if (!response.ok) return null;
    const body = (await response.json()) as Record<string, { usdPrice?: number }>;
    const sol = body[SOL_MINT_ADDRESS];
    const price = sol?.usdPrice;
    if (typeof price === "number" && Number.isFinite(price) && price > 0) {
      return price;
    }
    return null;
  } catch {
    return null;
  }
}

async function readPosition(
  params: ReadPositionParams,
): Promise<PositionSnapshot | null> {
  void params;
  return null;
}

async function readRate(): Promise<APYQuote | null> {
  const rpc = getSolanaRpc();
  const market = await loadKaminoMainMarket();
  const solReserve = market.getReserveByMint(
    address(SOL_MINT_ADDRESS) as unknown as Parameters<
      typeof market.getReserveByMint
    >[0],
  );
  const usdcReserve = market.getReserveByMint(
    address(USDC_MINT_ADDRESS) as unknown as Parameters<
      typeof market.getReserveByMint
    >[0],
  );
  if (!solReserve || !usdcReserve) {
    throw new Error(
      "Kamino main market missing SOL or USDC reserve — cannot read leverage rates.",
    );
  }
  const slot = await rpc.getSlot({ commitment: "confirmed" }).send();
  const solSupplyApy = Number(
    solReserve.totalSupplyAPY(
      slot as unknown as Parameters<typeof solReserve.totalSupplyAPY>[0],
    ),
  );
  const usdcBorrowApy = Number(
    usdcReserve.totalBorrowAPY(
      slot as unknown as Parameters<typeof usdcReserve.totalBorrowAPY>[0],
    ),
  );
  return {
    apy: solSupplyApy,
    apyBreakdown: {
      solSupply: solSupplyApy,
      usdcBorrow: usdcBorrowApy,
    },
    fetchedAt: Date.now(),
  };
}

async function buildTransaction(
  params: BuildTransactionParams,
): Promise<BuildTransactionResult> {
  const initialSol = params.inputAmount;
  if (initialSol <= 0n) {
    throw new Error(
      `Leverage loop requires a positive initial SOL collateral (got ${initialSol.toString()})`,
    );
  }
  if (initialSol > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("Leverage loop initial SOL exceeds safe integer range");
  }

  const loopCountWidget = params.widgets.loopCount;
  if (
    typeof loopCountWidget !== "number" ||
    !Number.isInteger(loopCountWidget) ||
    loopCountWidget < 1 ||
    loopCountWidget > 3
  ) {
    throw new Error(
      `Leverage loop: loopCount must be an integer between 1 and 3 (got ${typeof loopCountWidget === "number" ? loopCountWidget.toString() : "undefined"}).`,
    );
  }

  const ltvWidget = params.widgets.targetLTV;
  if (
    typeof ltvWidget !== "number" ||
    !Number.isFinite(ltvWidget) ||
    ltvWidget < 0.3 ||
    ltvWidget > 0.7
  ) {
    throw new Error(
      `Leverage loop: targetLTV must be a finite number between 0.3 and 0.7 (got ${typeof ltvWidget === "number" ? ltvWidget.toString() : "undefined"}).`,
    );
  }

  const loopCount = loopCountWidget;
  const targetLTV = ltvWidget;

  const liveSolPrice = await fetchLiveSolPriceUsd();
  const solPriceUsd = liveSolPrice ?? SOL_PRICE_FALLBACK_USD;
  const priceSource = liveSolPrice !== null ? "live" : "fallback";

  const allTxs: string[] = [];
  let currentSolLamports = initialSol;
  let cumulativeSolLamports = 0n;
  let totalPriorityLamports = 0n;
  const allWarnings: string[] = [];

  for (let i = 0; i < loopCount; i++) {
    const solDecimal = Number(currentSolLamports) / 10 ** SOL_DECIMALS;
    const borrowUsdcDecimal = solDecimal * solPriceUsd * targetLTV;
    if (borrowUsdcDecimal < 0.5) {
      allWarnings.push(
        `Leverage loop iteration ${(i + 1).toString()}: borrow amount (${borrowUsdcDecimal.toFixed(4)} USDC) below 0.50 USDC floor; stopping early.`,
      );
      break;
    }

    const supplyAndBorrow = await kaminoSupplyAndBorrowAdapter.buildTransaction({
      walletPublicKey: params.walletPublicKey,
      inputAmount: currentSolLamports,
      widgets: {
        amount: solDecimal,
        borrowAmount: borrowUsdcDecimal,
      },
    });
    allTxs.push(...supplyAndBorrow.transactionsBase64);
    cumulativeSolLamports += currentSolLamports;
    totalPriorityLamports += supplyAndBorrow.fees.priorityLamports ?? 0n;
    if (supplyAndBorrow.warnings) {
      allWarnings.push(
        ...supplyAndBorrow.warnings.map(
          (w) => `iter ${(i + 1).toString()} (supply+borrow): ${w}`,
        ),
      );
    }

    const isLastIteration = i === loopCount - 1;
    if (isLastIteration) break;

    const borrowedUsdcRaw = decimalToBaseUnits(borrowUsdcDecimal, USDC_DECIMALS);
    if (borrowedUsdcRaw === null) {
      throw new Error(
        `Leverage loop iteration ${(i + 1).toString()}: failed to convert borrow amount to USDC base units.`,
      );
    }

    // Returns conservative `otherAmountThreshold` (post-slippage minimum output)
    // so iteration i+1 never attempts to supply more SOL than received.
    const swap = await buildJupiterSwapLazy({
      walletPublicKey: params.walletPublicKey,
      inputAmount: borrowedUsdcRaw,
      widgets: {
        inputAsset: "USDC",
        outputAsset: "SOL",
        amount: borrowUsdcDecimal,
        slippageBps: 100,
      },
    });
    allTxs.push(...swap.transactionsBase64);
    totalPriorityLamports += swap.fees.priorityLamports ?? 0n;
    if (swap.warnings) {
      allWarnings.push(
        ...swap.warnings.map(
          (w) => `iter ${(i + 1).toString()} (swap): ${w}`,
        ),
      );
    }

    currentSolLamports = swap.expectedOutputAmount;
    if (currentSolLamports <= 0n) {
      allWarnings.push(
        `Leverage loop iteration ${(i + 1).toString()}: swap quoted zero output; stopping early.`,
      );
      break;
    }
  }

  if (allTxs.length === 0) {
    throw new Error(
      `Leverage loop: initial collateral is too small to clear the 0.50 USDC minimum borrow at SOL=$${solPriceUsd.toFixed(2)} and ${(targetLTV * 100).toFixed(0)}% LTV.`,
    );
  }

  const networkLamports = BigInt(allTxs.length * 5000);

  return {
    transactionsBase64: allTxs,
    expectedOutputAmount: cumulativeSolLamports,
    fees: {
      networkLamports,
      priorityLamports: totalPriorityLamports > 0n ? totalPriorityLamports : undefined,
    },
    warnings: [
      `Leverage loop expands into ${allTxs.length.toString()} sequential transactions (${loopCount.toString()} iteration${loopCount === 1 ? "" : "s"}, target LTV ${(targetLTV * 100).toFixed(0)}%).`,
      `Borrow amounts estimated at SOL=$${solPriceUsd.toFixed(2)} (${priceSource}). Actual borrow capacity is enforced by Kamino's on-chain oracle.`,
      ...allWarnings,
    ],
  };
}

export const kaminoLeverageLoopAdapter: ProtocolAdapter = {
  catalogItemId: CATALOG_ITEM.id,
  catalogItem: CATALOG_ITEM,
  widgets: WIDGETS,
  protocol: {
    id: "kamino-leverage-loop",
    name: "Kamino + Jupiter (Leverage Loop)",
    auditCount: 3,
    tvlUsd: 3_000_000_000,
    ageMonths: 30,
    riskTier: "deep-water",
  },
  readPosition,
  readRate,
  buildTransaction,
};
