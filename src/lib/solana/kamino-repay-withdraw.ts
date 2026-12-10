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

import {
  decimalToBaseUnits,
  getAdapterCatalogEntry,
} from "./adapter-catalog";
import { getSolanaRpc, getSolanaWeb3Connection } from "./connection";
import {
  KAMINO_MAIN_MARKET_ADDRESS,
  KAMINO_PROTOCOL_METADATA,
  SOL_MINT_ADDRESS,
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

const ENTRY = getAdapterCatalogEntry("kamino-repay-and-withdraw")!;
const CATALOG_ITEM = ENTRY.catalogItem;
const WIDGETS: WidgetSchema[] = ENTRY.widgets;

const SOL_DECIMALS = 9;
const KAMINO_REPAY_CU_LIMIT = 450_000;
const U64_MAX_STRING = "18446744073709551615";

const INIT_IX_LABEL_PREFIXES = [
  "createUserLutIx",
  "initUserMetadata",
  "InitObligation",
];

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
  const repayRaw = params.inputAmount;
  if (repayRaw <= 0n) {
    throw new Error(
      `Kamino repay+withdraw requires a positive USDC repay amount (got ${repayRaw.toString()})`,
    );
  }

  const collateralWidget = params.widgets.collateralAmount;
  if (
    typeof collateralWidget !== "number" ||
    !Number.isFinite(collateralWidget) ||
    collateralWidget <= 0
  ) {
    throw new Error(
      `Kamino repay+withdraw requires a positive finite collateralAmount widget (got ${typeof collateralWidget === "number" ? collateralWidget.toString() : "undefined"}).`,
    );
  }
  const collateralLamports = decimalToBaseUnits(collateralWidget, SOL_DECIMALS);
  if (collateralLamports === null || collateralLamports <= 0n) {
    throw new Error(
      `Kamino repay+withdraw: collateralAmount could not be converted to SOL base units.`,
    );
  }

  const rpc = getSolanaRpc();
  const [market, scopeRefreshConfig, currentSlot, microLamportsPerCu] =
    await Promise.all([
      loadKaminoMainMarket(),
      loadKaminoScopeRefreshConfig(),
      rpc.getSlot({ commitment: "confirmed" }).send(),
      getPriorityFeeMicroLamports([KAMINO_MAIN_MARKET_ADDRESS]),
    ]);

  const owner = createNoopSigner(address(params.walletPublicKey));
  const obligation = new VanillaObligation(PROGRAM_ID);

  // Support repayMax=true (U64_MAX) so full debt closes absorb per-slot accrued
  // interest cleanly without leaving dust debt that blocks collateral withdrawal.
  const repayAmountStr =
    params.widgets.repayMax === true ? U64_MAX_STRING : repayRaw.toString();

  type RepayArgs = Parameters<typeof KaminoAction.buildRepayTxns>;
  const repayAction = await KaminoAction.buildRepayTxns(
    market as unknown as RepayArgs[0],
    repayAmountStr,
    address(USDC_MINT_ADDRESS) as unknown as RepayArgs[2],
    owner as unknown as RepayArgs[3],
    obligation as unknown as RepayArgs[4],
    true,
    scopeRefreshConfig as unknown as RepayArgs[6],
    currentSlot as unknown as RepayArgs[7],
  );

  type WithdrawArgs = Parameters<typeof KaminoAction.buildWithdrawTxns>;
  const withdrawAction = await KaminoAction.buildWithdrawTxns(
    market as unknown as WithdrawArgs[0],
    collateralLamports.toString(),
    address(SOL_MINT_ADDRESS) as unknown as WithdrawArgs[2],
    owner as unknown as WithdrawArgs[3],
    obligation as unknown as WithdrawArgs[4],
    true,
    scopeRefreshConfig as unknown as WithdrawArgs[6],
  );

  const Static = KaminoAction as unknown as KaminoActionStatic;
  const repayIxs = Static.actionToIxs(repayAction) as KitInstruction[];
  const repayLabels = Static.actionToIxLabels(repayAction);
  const withdrawIxs = Static.actionToIxs(withdrawAction) as KitInstruction[];
  const withdrawLabels = Static.actionToIxLabels(withdrawAction);

  const initKitIxs: KitInstruction[] = [];
  const seenInitLabels = new Set<string>();
  const repayMainIxs: KitInstruction[] = [];
  const withdrawMainIxs: KitInstruction[] = [];

  for (let i = 0; i < repayIxs.length; i++) {
    const label = repayLabels[i] ?? "";
    if (isInitIx(label)) {
      if (!seenInitLabels.has(label)) {
        seenInitLabels.add(label);
        initKitIxs.push(repayIxs[i]);
      }
    } else {
      repayMainIxs.push(repayIxs[i]);
    }
  }
  for (let i = 0; i < withdrawIxs.length; i++) {
    const label = withdrawLabels[i] ?? "";
    if (isInitIx(label)) {
      if (!seenInitLabels.has(label)) {
        seenInitLabels.add(label);
        initKitIxs.push(withdrawIxs[i]);
      }
    } else {
      withdrawMainIxs.push(withdrawIxs[i]);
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
            computeUnitLimit: KAMINO_REPAY_CU_LIMIT,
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
        `kamino-repay-withdraw ${label}: serialize failed (${web3Ixs.length} ixs) — ${err instanceof Error ? err.message : String(err)}`,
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
    buildVersionedTx(repayMainIxs.map(kitIxToWeb3Ix), "repay"),
  );
  transactionsBase64.push(
    buildVersionedTx(withdrawMainIxs.map(kitIxToWeb3Ix), "withdraw"),
  );

  return {
    transactionsBase64,
    expectedOutputAmount: collateralLamports,
    outputMint: SOL_MINT_ADDRESS,
    fees: {
      networkLamports: BigInt(transactionsBase64.length * 5000),
      priorityLamports:
        estimatePriorityFeeLamports(KAMINO_REPAY_CU_LIMIT, microLamportsPerCu) *
        BigInt(transactionsBase64.length),
    },
    warnings: [
      "Repay + withdraw runs as separate transactions. If withdraw fails after repay succeeds, your debt is paid and your remaining SOL collateral stays visible in Investments.",
    ],
  };
}

export const kaminoRepayAndWithdrawAdapter: ProtocolAdapter = {
  catalogItemId: CATALOG_ITEM.id,
  catalogItem: CATALOG_ITEM,
  widgets: WIDGETS,
  protocol: KAMINO_PROTOCOL_METADATA,
  readPosition,
  readRate,
  buildTransaction,
};
