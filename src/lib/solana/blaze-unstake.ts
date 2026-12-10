import "server-only";

import {
  PublicKey,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";

import { getAdapterCatalogEntry } from "./adapter-catalog";
import { BLAZE_STAKE_POOL_ADDRESS } from "./blaze";
import { getSolanaWeb3Connection } from "./connection";
import { SOL_MINT_ADDRESS } from "./kamino-shared";
import {
  buildComputeBudgetIxs,
  estimatePriorityFeeLamports,
  getPriorityFeeMicroLamports,
} from "./priority-fee";
import { buildSafeWithdrawSolInstruction } from "./stake-pool-helpers";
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

const ENTRY = getAdapterCatalogEntry("blaze-sol-unstake")!;
const CATALOG_ITEM = ENTRY.catalogItem;
const WIDGETS: WidgetSchema[] = ENTRY.widgets;

const PROTOCOL: ProtocolMetadata = {
  id: "blaze",
  name: "BlazeStake",
  auditCount: 2,
  tvlUsd: 600_000_000,
  ageMonths: 30,
  riskTier: "shallows",
};

const BLAZE_UNSTAKE_CU_LIMIT = 150_000;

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
  const bSolBaseUnits = params.inputAmount;
  if (bSolBaseUnits <= 0n) {
    throw new Error(
      `BlazeStake unstake requires a positive bSOL amount (got ${bSolBaseUnits.toString()})`,
    );
  }

  const connection = getSolanaWeb3Connection();
  const fromPubkey = new PublicKey(params.walletPublicKey);
  const stakePool = new PublicKey(BLAZE_STAKE_POOL_ADDRESS);

  const [{ instruction, expectedSolOut }, microLamportsPerCu] =
    await Promise.all([
      buildSafeWithdrawSolInstruction({
        connection,
        stakePoolAddress: stakePool,
        owner: fromPubkey,
        lstBaseUnits: bSolBaseUnits,
      }),
      getPriorityFeeMicroLamports([BLAZE_STAKE_POOL_ADDRESS]),
    ]);

  const computeIxs = buildComputeBudgetIxs({
    computeUnitLimit: BLAZE_UNSTAKE_CU_LIMIT,
    microLamportsPerCu,
  });

  const { blockhash } = await connection.getLatestBlockhash("confirmed");
  const message = new TransactionMessage({
    payerKey: fromPubkey,
    recentBlockhash: blockhash,
    instructions: [...computeIxs, instruction],
  }).compileToV0Message();
  const tx = new VersionedTransaction(message);
  const transactionBase64 = Buffer.from(tx.serialize()).toString("base64");

  return {
    transactionsBase64: [transactionBase64],
    expectedOutputAmount: expectedSolOut,
    outputMint: SOL_MINT_ADDRESS,
    fees: {
      networkLamports: 5000n,
      priorityLamports: estimatePriorityFeeLamports(
        BLAZE_UNSTAKE_CU_LIMIT,
        microLamportsPerCu,
      ),
    },
    warnings: [
      "Instant withdrawal via the stake pool reserve incurs a small fee (~0.04%). Larger unstakes may be limited by available reserve liquidity.",
    ],
  };
}

export const blazeSolUnstakeAdapter: ProtocolAdapter = {
  catalogItemId: CATALOG_ITEM.id,
  catalogItem: CATALOG_ITEM,
  widgets: WIDGETS,
  protocol: PROTOCOL,
  readPosition,
  readRate,
  buildTransaction,
};
