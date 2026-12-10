import "server-only";

import {
  PublicKey,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";

import { getAdapterCatalogEntry } from "./adapter-catalog";
import { getSolanaWeb3Connection } from "./connection";
import { JITO_STAKE_POOL_ADDRESS } from "./jito";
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

const ENTRY = getAdapterCatalogEntry("jito-sol-unstake")!;
const CATALOG_ITEM = ENTRY.catalogItem;
const WIDGETS: WidgetSchema[] = ENTRY.widgets;

const PROTOCOL: ProtocolMetadata = {
  id: "jito",
  name: "Jito",
  auditCount: 3,
  tvlUsd: 2_900_000_000,
  ageMonths: 36,
  riskTier: "shallows",
};

const JITO_UNSTAKE_CU_LIMIT = 150_000;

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
  const jitoSolBaseUnits = params.inputAmount;
  if (jitoSolBaseUnits <= 0n) {
    throw new Error(
      `Jito unstake requires a positive JitoSOL amount (got ${jitoSolBaseUnits.toString()})`,
    );
  }

  const connection = getSolanaWeb3Connection();
  const fromPubkey = new PublicKey(params.walletPublicKey);
  const stakePool = new PublicKey(JITO_STAKE_POOL_ADDRESS);

  const [{ instruction, expectedSolOut }, microLamportsPerCu] =
    await Promise.all([
      buildSafeWithdrawSolInstruction({
        connection,
        stakePoolAddress: stakePool,
        owner: fromPubkey,
        lstBaseUnits: jitoSolBaseUnits,
      }),
      getPriorityFeeMicroLamports([JITO_STAKE_POOL_ADDRESS]),
    ]);

  const computeIxs = buildComputeBudgetIxs({
    computeUnitLimit: JITO_UNSTAKE_CU_LIMIT,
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
        JITO_UNSTAKE_CU_LIMIT,
        microLamportsPerCu,
      ),
    },
    warnings: [
      "Instant withdrawal via the stake pool reserve incurs a small fee (~0.04%). Larger unstakes may also be limited by available reserve liquidity.",
    ],
  };
}

export const jitoSolUnstakeAdapter: ProtocolAdapter = {
  catalogItemId: CATALOG_ITEM.id,
  catalogItem: CATALOG_ITEM,
  widgets: WIDGETS,
  protocol: PROTOCOL,
  readPosition,
  readRate,
  buildTransaction,
};
