import "server-only";

import {
  LST_ASSET_SYMBOLS,
  getAdapterCatalogEntry,
  getSwapAsset,
} from "./adapter-catalog";
import { buildJupiterRouteSwap } from "./jupiter-swap";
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

const ENTRY = getAdapterCatalogEntry("sanctum-lst-rotate")!;
const CATALOG_ITEM = ENTRY.catalogItem;
const WIDGETS: WidgetSchema[] = ENTRY.widgets;

const PROTOCOL: ProtocolMetadata = {
  id: "sanctum",
  name: "Sanctum",
  auditCount: 3,
  tvlUsd: 1_150_000_000,
  ageMonths: 24,
  riskTier: "shallows",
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

async function buildTransaction(
  params: BuildTransactionParams,
): Promise<BuildTransactionResult> {
  if (params.inputAmount <= 0n) {
    throw new Error(
      `Sanctum LST rotate requires a positive input amount (got ${params.inputAmount.toString()})`,
    );
  }

  const inputSymbol =
    typeof params.widgets.inputAsset === "string" &&
    params.widgets.inputAsset.length > 0
      ? params.widgets.inputAsset
      : "JitoSOL";
  const outputSymbol =
    typeof params.widgets.outputAsset === "string" &&
    params.widgets.outputAsset.length > 0
      ? params.widgets.outputAsset
      : "INF";

  if (!LST_ASSET_SYMBOLS.includes(inputSymbol)) {
    throw new Error(
      `Sanctum LST rotate: unsupported source LST "${inputSymbol}"`,
    );
  }
  if (!LST_ASSET_SYMBOLS.includes(outputSymbol)) {
    throw new Error(
      `Sanctum LST rotate: unsupported target LST "${outputSymbol}"`,
    );
  }
  if (inputSymbol === outputSymbol) {
    throw new Error(
      `Sanctum LST rotate: source and target LST must differ (got ${inputSymbol}).`,
    );
  }

  const inputAsset = getSwapAsset(inputSymbol);
  const outputAsset = getSwapAsset(outputSymbol);
  if (!inputAsset || !outputAsset) {
    throw new Error("Sanctum LST rotate: LST asset metadata missing");
  }

  const slippageWidget = params.widgets.slippageBps;
  let slippageBps = 25;
  if (typeof slippageWidget === "number" && Number.isFinite(slippageWidget)) {
    const floored = Math.floor(slippageWidget);
    if (floored < 1 || floored > 200) {
      throw new Error(
        `Sanctum LST rotate: slippageBps must be between 1 and 200 (got ${floored}).`,
      );
    }
    slippageBps = floored;
  }

  return buildJupiterRouteSwap(params, {
    inputAsset,
    outputAsset,
    slippageBps,
  });
}

export const sanctumLstRotateAdapter: ProtocolAdapter = {
  catalogItemId: CATALOG_ITEM.id,
  catalogItem: CATALOG_ITEM,
  widgets: WIDGETS,
  protocol: PROTOCOL,
  readPosition,
  readRate,
  buildTransaction,
};
