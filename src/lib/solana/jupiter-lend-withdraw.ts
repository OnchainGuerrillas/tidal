import "server-only";

import { getAdapterCatalogEntry } from "./adapter-catalog";
import {
  JUPITER_LEND_USDC_MINT,
  fetchJupiterLendUsdcPosition,
  postJupiterLendTransaction,
} from "./jupiter-lend-shared";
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

const ENTRY = getAdapterCatalogEntry("jupiter-lend-usdc-withdraw")!;
const CATALOG_ITEM = ENTRY.catalogItem;
const WIDGETS: WidgetSchema[] = ENTRY.widgets;

const PROTOCOL: ProtocolMetadata = {
  id: "jupiter-lend",
  name: "Jupiter Lend",
  auditCount: 3,
  tvlUsd: 880_000_000,
  ageMonths: 12,
  riskTier: "shallows",
};

async function readPosition(
  params: ReadPositionParams,
): Promise<PositionSnapshot | null> {
  void params;
  // Position is surfaced on the supply adapter to avoid double-counting.
  return null;
}

async function readRate(): Promise<APYQuote | null> {
  return null;
}

async function buildTransaction(
  params: BuildTransactionParams,
): Promise<BuildTransactionResult> {
  const amountRaw = params.inputAmount;
  if (amountRaw <= 0n) {
    throw new Error(
      `Jupiter Lend USDC withdraw requires a positive amount (got ${amountRaw.toString()})`,
    );
  }

  const pos = await fetchJupiterLendUsdcPosition(params.walletPublicKey);
  const warnings: string[] = [];
  if (pos && amountRaw > pos.underlyingRaw) {
    warnings.push(
      `Requested withdrawal exceeds current Jupiter Lend balance; transaction may fail unless capped.`,
    );
  }

  const txBase64 = await postJupiterLendTransaction("withdraw", {
    asset: JUPITER_LEND_USDC_MINT,
    signer: params.walletPublicKey,
    amount: amountRaw.toString(),
  });

  return {
    transactionsBase64: [txBase64],
    expectedOutputAmount: amountRaw,
    outputMint: JUPITER_LEND_USDC_MINT,
    fees: {
      networkLamports: 5000n,
    },
    warnings,
  };
}

export const jupiterLendUsdcWithdrawAdapter: ProtocolAdapter = {
  catalogItemId: CATALOG_ITEM.id,
  catalogItem: CATALOG_ITEM,
  widgets: WIDGETS,
  protocol: PROTOCOL,
  readPosition,
  readRate,
  buildTransaction,
};
