import "server-only";

import { address } from "@solana/kit";

import { getAdapterCatalogEntry, getSwapAsset } from "./adapter-catalog";
import { getSolanaRpc } from "./connection";
import { buildJupiterRouteSwap } from "./jupiter-swap";
import { fetchLiveLstApy } from "./stake-pool-helpers";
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

export const SANCTUM_INF_MINT_ADDRESS =
  "5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm";

const ENTRY = getAdapterCatalogEntry("sanctum-inf-stake")!;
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

type ParsedTokenAccountInfo = {
  tokenAmount: {
    amount: string;
    decimals: number;
  };
};

function formatTokenAmount(raw: bigint, decimals: number, fracDigits: number): string {
  const factor = 10n ** BigInt(decimals);
  const whole = raw / factor;
  const frac = (raw % factor)
    .toString()
    .padStart(decimals, "0")
    .slice(0, fracDigits);
  return `${whole.toString()}.${frac}`;
}

async function readPosition(
  params: ReadPositionParams,
): Promise<PositionSnapshot | null> {
  const rpc = getSolanaRpc();
  const owner = address(params.walletPublicKey);
  const mint = address(SANCTUM_INF_MINT_ADDRESS);

  const response = await rpc
    .getTokenAccountsByOwner(
      owner,
      { mint },
      { encoding: "jsonParsed", commitment: "confirmed" },
    )
    .send();

  const accounts = response.value;
  if (accounts.length === 0) return null;

  let totalRaw = 0n;
  let decimals = 9;
  for (const entry of accounts) {
    const parsed = entry.account.data as {
      parsed: { info: ParsedTokenAccountInfo };
    };
    const info = parsed.parsed.info;
    totalRaw += BigInt(info.tokenAmount.amount);
    decimals = info.tokenAmount.decimals;
  }

  if (totalRaw <= 0n) return null;

  return {
    asset: "INF",
    rawAmount: totalRaw,
    displayAmount: `${formatTokenAmount(totalRaw, decimals, 4)} INF`,
    lastUpdatedAt: Date.now(),
  };
}

async function readRate(): Promise<APYQuote> {
  const apy = await fetchLiveLstApy("INF", 0.072);
  return {
    apy,
    fetchedAt: Date.now(),
  };
}

async function buildTransaction(
  params: BuildTransactionParams,
): Promise<BuildTransactionResult> {
  if (params.inputAmount <= 0n) {
    throw new Error(
      `Sanctum INF stake requires a positive SOL amount (got ${params.inputAmount.toString()})`,
    );
  }

  const solAsset = getSwapAsset("SOL");
  const infAsset = getSwapAsset("INF");
  if (!solAsset || !infAsset) {
    throw new Error("Sanctum INF stake: SOL or INF asset metadata missing");
  }

  const slippageWidget = params.widgets.slippageBps;
  let slippageBps = 25;
  if (typeof slippageWidget === "number" && Number.isFinite(slippageWidget)) {
    const floored = Math.floor(slippageWidget);
    if (floored < 1 || floored > 200) {
      throw new Error(
        `Sanctum INF stake: slippageBps must be between 1 and 200 (got ${floored}).`,
      );
    }
    slippageBps = floored;
  }

  return buildJupiterRouteSwap(params, {
    inputAsset: solAsset,
    outputAsset: infAsset,
    slippageBps,
  });
}

export const sanctumInfStakeAdapter: ProtocolAdapter = {
  catalogItemId: CATALOG_ITEM.id,
  catalogItem: CATALOG_ITEM,
  widgets: WIDGETS,
  protocol: PROTOCOL,
  readPosition,
  readRate,
  buildTransaction,
};
