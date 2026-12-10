import "server-only";

import {
  KaminoAction,
  PROGRAM_ID,
  VanillaObligation,
} from "@kamino-finance/klend-sdk";
import { address } from "@solana/kit";
import { createNoopSigner } from "@solana/signers";
import {
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";

import { getAdapterCatalogEntry } from "./adapter-catalog";
import { getSolanaWeb3Connection } from "./connection";
import {
  KAMINO_MAIN_MARKET_ADDRESS,
  KAMINO_PROTOCOL_METADATA,
  USDC_MINT_ADDRESS,
  kitIxToWeb3Ix,
  loadKaminoMainMarket,
  loadKaminoScopeRefreshConfig,
  type KitInstruction,
} from "./kamino-shared";
import {
  buildComputeBudgetIxs,
  estimatePriorityFeeLamports,
  getPriorityFeeMicroLamports,
  hasComputeBudgetPriceIx,
} from "./priority-fee";
import type {
  APYQuote,
  BuildTransactionParams,
  BuildTransactionResult,
  PositionSnapshot,
  ProtocolAdapter,
  ReadPositionParams,
  WidgetSchema,
} from "./types";

const ENTRY = getAdapterCatalogEntry("kamino-usdc-withdraw")!;
const CATALOG_ITEM = ENTRY.catalogItem;
const WIDGETS: WidgetSchema[] = ENTRY.widgets;

const INIT_IX_LABEL_PREFIXES = [
  "createUserLutIx",
  "initUserMetadata",
  "InitObligation",
];
const KAMINO_WITHDRAW_CU_LIMIT = 400_000;

function isInitIx(label: string): boolean {
  return INIT_IX_LABEL_PREFIXES.some((prefix) => label.startsWith(prefix));
}

type KaminoActionStatic = {
  actionToIxs: (a: KaminoAction) => unknown[];
  actionToIxLabels: (a: KaminoAction) => string[];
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
  const amount = params.inputAmount;
  if (amount <= 0n) {
    throw new Error(
      `Kamino withdraw requires a positive amount (got ${amount.toString()})`,
    );
  }

  const [market, scopeRefreshConfig, microLamportsPerCu] = await Promise.all([
    loadKaminoMainMarket(),
    loadKaminoScopeRefreshConfig(),
    getPriorityFeeMicroLamports([KAMINO_MAIN_MARKET_ADDRESS]),
  ]);

  const owner = createNoopSigner(address(params.walletPublicKey));
  const obligation = new VanillaObligation(PROGRAM_ID);

  type WithdrawArgs = Parameters<typeof KaminoAction.buildWithdrawTxns>;
  const kaminoAction = await KaminoAction.buildWithdrawTxns(
    market as unknown as WithdrawArgs[0],
    amount.toString(),
    address(USDC_MINT_ADDRESS) as unknown as WithdrawArgs[2],
    owner as unknown as WithdrawArgs[3],
    obligation as unknown as WithdrawArgs[4],
    true,
    scopeRefreshConfig as unknown as WithdrawArgs[6],
  );

  const Static = KaminoAction as unknown as KaminoActionStatic;
  const allKitIxs = Static.actionToIxs(kaminoAction) as KitInstruction[];
  const allLabels = Static.actionToIxLabels(kaminoAction);

  const initKitIxs: KitInstruction[] = [];
  const mainKitIxs: KitInstruction[] = [];
  for (let i = 0; i < allKitIxs.length; i++) {
    if (isInitIx(allLabels[i] ?? "")) {
      initKitIxs.push(allKitIxs[i]);
    } else {
      mainKitIxs.push(allKitIxs[i]);
    }
  }

  const connection = getSolanaWeb3Connection();
  const fromPubkey = new PublicKey(params.walletPublicKey);
  const { blockhash } = await connection.getLatestBlockhash("confirmed");

  const buildVersionedTx = (
    rawIxs: TransactionInstruction[],
    label: string,
  ): string => {
    const web3Ixs = hasComputeBudgetPriceIx(rawIxs)
      ? rawIxs
      : [
          ...buildComputeBudgetIxs({
            computeUnitLimit: KAMINO_WITHDRAW_CU_LIMIT,
            microLamportsPerCu,
            includeUnitLimit: false,
          }),
          ...rawIxs,
        ];
    const message = new TransactionMessage({
      payerKey: fromPubkey,
      recentBlockhash: blockhash,
      instructions: web3Ixs,
    }).compileToV0Message();
    const tx = new VersionedTransaction(message);
    try {
      return Buffer.from(tx.serialize()).toString("base64");
    } catch (err) {
      throw new Error(
        `kamino-withdraw ${label}: serialize failed (${web3Ixs.length} ixs) — ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  const transactionsBase64: string[] = [];
  if (initKitIxs.length > 0) {
    transactionsBase64.push(
      buildVersionedTx(initKitIxs.map(kitIxToWeb3Ix), "init"),
    );
  }
  transactionsBase64.push(
    buildVersionedTx(mainKitIxs.map(kitIxToWeb3Ix), "withdraw"),
  );

  return {
    transactionsBase64,
    expectedOutputAmount: amount,
    outputMint: USDC_MINT_ADDRESS,
    fees: {
      networkLamports: BigInt(transactionsBase64.length * 5000),
      priorityLamports:
        estimatePriorityFeeLamports(KAMINO_WITHDRAW_CU_LIMIT, microLamportsPerCu) *
        BigInt(transactionsBase64.length),
    },
    warnings: [
      "Withdrawing more than you have supplied (or more than the available liquidity) will fail at simulation. The Investments panel shows your current Kamino USDC balance.",
    ],
  };
}

export const kaminoUsdcWithdrawAdapter: ProtocolAdapter = {
  catalogItemId: CATALOG_ITEM.id,
  catalogItem: CATALOG_ITEM,
  widgets: WIDGETS,
  protocol: KAMINO_PROTOCOL_METADATA,
  readPosition,
  readRate,
  buildTransaction,
};
