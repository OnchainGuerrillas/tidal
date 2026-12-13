import "server-only";

import { getAdapterCatalogEntry } from "./adapter-catalog";
import {
  JUPITER_LEND_USDC_MINT,
  fetchJupiterLendUsdcPosition,
  fetchJupiterLendUsdcVault,
  formatUsdcBaseUnits,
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

const ENTRY = getAdapterCatalogEntry("jupiter-lend-usdc-supply")!;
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
  const pos = await fetchJupiterLendUsdcPosition(params.walletPublicKey);
  if (!pos || pos.underlyingRaw <= 0n) return null;

  return {
    asset: "USDC",
    rawAmount: pos.underlyingRaw,
    displayAmount: `${formatUsdcBaseUnits(pos.underlyingRaw, pos.decimals)} USDC (Jupiter Lend)`,
    lastUpdatedAt: Date.now(),
  };
}

async function readRate(): Promise<APYQuote | null> {
  const vault = await fetchJupiterLendUsdcVault();
  if (!vault) return null;
  return {
    apy: vault.supplyApy,
    fetchedAt: Date.now(),
  };
}

async function buildTransaction(
  params: BuildTransactionParams,
): Promise<BuildTransactionResult> {
  const amountRaw = params.inputAmount;
  if (amountRaw <= 0n) {
    throw new Error(
      `Jupiter Lend USDC supply requires a positive amount (got ${amountRaw.toString()})`,
    );
  }

  const [txBase64, vault] = await Promise.all([
    postJupiterLendTransaction("deposit", {
      asset: JUPITER_LEND_USDC_MINT,
      signer: params.walletPublicKey,
      amount: amountRaw.toString(),
    }),
    fetchJupiterLendUsdcVault(),
  ]);

  return {
    transactionsBase64: [txBase64],
    expectedOutputAmount: amountRaw,
    outputMint: vault?.jlTokenMint,
    fees: {
      networkLamports: 5000n,
    },
    warnings: [],
  };
}

export const jupiterLendUsdcSupplyAdapter: ProtocolAdapter = {
  catalogItemId: CATALOG_ITEM.id,
  catalogItem: CATALOG_ITEM,
  widgets: WIDGETS,
  protocol: PROTOCOL,
  readPosition,
  readRate,
  buildTransaction,
};
