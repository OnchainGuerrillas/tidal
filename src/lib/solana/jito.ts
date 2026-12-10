import "server-only";

import { address } from "@solana/kit";
import { depositSol } from "@solana/spl-stake-pool";
import {
  PublicKey,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";

import { getAdapterCatalogEntry } from "./adapter-catalog";
import { getSolanaRpc, getSolanaWeb3Connection } from "./connection";
import {
  buildComputeBudgetIxs,
  estimatePriorityFeeLamports,
  getPriorityFeeMicroLamports,
} from "./priority-fee";
import {
  estimateLstOutForSol,
  fetchLiveLstApy,
  loadStakePoolCached,
} from "./stake-pool-helpers";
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

export const JITOSOL_MINT_ADDRESS =
  "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn";

export const JITO_STAKE_POOL_ADDRESS =
  "Jito4APyf642JPZPx3hGc6WWJ8zPKtRbRs4P815Awbb";

const ENTRY = getAdapterCatalogEntry("jito-sol-stake")!;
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

const JITO_STAKE_CU_LIMIT = 150_000;

type ParsedTokenAccountInfo = {
  tokenAmount: {
    amount: string;
    decimals: number;
    uiAmount: number | null;
  };
};

async function readPosition(
  params: ReadPositionParams,
): Promise<PositionSnapshot | null> {
  const rpc = getSolanaRpc();
  const owner = address(params.walletPublicKey);
  const mint = address(JITOSOL_MINT_ADDRESS);

  const response = await rpc
    .getTokenAccountsByOwner(
      owner,
      { mint },
      { encoding: "jsonParsed", commitment: "confirmed" },
    )
    .send();

  const accounts = response.value;
  if (accounts.length === 0) {
    return null;
  }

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

  // Filter out empty ATAs left behind after a full unstake.
  if (totalRaw <= 0n) {
    return null;
  }

  return {
    asset: "JitoSOL",
    rawAmount: totalRaw,
    displayAmount: `${formatTokenAmount(totalRaw, decimals, 4)} JitoSOL`,
    lastUpdatedAt: Date.now(),
  };
}

async function readRate(): Promise<APYQuote> {
  const apy = await fetchLiveLstApy("JitoSOL", 0.059);
  return {
    apy,
    fetchedAt: Date.now(),
  };
}

async function buildTransaction(
  params: BuildTransactionParams,
): Promise<BuildTransactionResult> {
  const lamports = params.inputAmount;
  if (lamports <= 0n) {
    throw new Error(
      `JitoSOL stake requires a positive lamport amount (got ${lamports.toString()})`,
    );
  }
  if (lamports > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error(
      `stake amount exceeds JS number safe range: ${lamports.toString()} lamports`,
    );
  }

  const connection = getSolanaWeb3Connection();
  const fromPubkey = new PublicKey(params.walletPublicKey);
  const stakePool = new PublicKey(JITO_STAKE_POOL_ADDRESS);

  const [{ instructions, signers }, pool, microLamportsPerCu] =
    await Promise.all([
      depositSol(connection, stakePool, fromPubkey, Number(lamports)),
      loadStakePoolCached(connection, stakePool),
      getPriorityFeeMicroLamports([JITO_STAKE_POOL_ADDRESS]),
    ]);

  const computeIxs = buildComputeBudgetIxs({
    computeUnitLimit: JITO_STAKE_CU_LIMIT,
    microLamportsPerCu,
  });

  const { blockhash } = await connection.getLatestBlockhash("confirmed");
  const message = new TransactionMessage({
    payerKey: fromPubkey,
    recentBlockhash: blockhash,
    instructions: [...computeIxs, ...instructions],
  }).compileToV0Message();
  const tx = new VersionedTransaction(message);

  if (signers.length > 0) {
    tx.sign(signers);
  }

  const transactionBase64 = Buffer.from(tx.serialize()).toString("base64");
  const expectedLstOut = estimateLstOutForSol(pool, lamports);
  const priorityLamports = estimatePriorityFeeLamports(
    JITO_STAKE_CU_LIMIT,
    microLamportsPerCu,
  );

  const warnings: string[] = [];
  const minStakeLamports = 10_000_000n;
  if (lamports < minStakeLamports) {
    warnings.push(
      `staking ${lamports.toString()} lamports (< 0.01 SOL) - small-stake economics may not be worthwhile after fees`,
    );
  }

  return {
    transactionsBase64: [transactionBase64],
    expectedOutputAmount: expectedLstOut,
    outputMint: JITOSOL_MINT_ADDRESS,
    fees: {
      networkLamports: 5000n,
      priorityLamports,
    },
    warnings,
  };
}

function formatTokenAmount(
  raw: bigint,
  decimals: number,
  precision: number,
): string {
  const divisor = 10n ** BigInt(decimals);
  const whole = raw / divisor;
  const remainder = raw % divisor;
  const remainderStr = remainder.toString().padStart(decimals, "0");
  const decimalPart = remainderStr.slice(0, precision);
  return `${whole.toString()}.${decimalPart}`;
}

export const jitoStakeAdapter: ProtocolAdapter = {
  catalogItemId: CATALOG_ITEM.id,
  catalogItem: CATALOG_ITEM,
  widgets: WIDGETS,
  protocol: PROTOCOL,
  readPosition,
  readRate,
  buildTransaction,
};
