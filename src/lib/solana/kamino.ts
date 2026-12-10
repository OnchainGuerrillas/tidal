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
import { getSolanaRpc, getSolanaWeb3Connection } from "./connection";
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

export { USDC_MINT_ADDRESS, KAMINO_MAIN_MARKET_ADDRESS } from "./kamino-shared";

const ENTRY = getAdapterCatalogEntry("kamino-usdc-supply")!;
const CATALOG_ITEM = ENTRY.catalogItem;
const WIDGETS: WidgetSchema[] = ENTRY.widgets;

const INIT_IX_LABEL_PREFIXES = [
  "createUserLutIx",
  "initUserMetadata",
  "InitObligation",
];
const KAMINO_SUPPLY_CU_LIMIT = 400_000;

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
  const market = await loadKaminoMainMarket();
  type GetObligation = Parameters<typeof market.getObligationByWallet>;
  const obligation = await market.getObligationByWallet(
    address(params.walletPublicKey) as unknown as GetObligation[0],
    new VanillaObligation(PROGRAM_ID) as unknown as GetObligation[1],
  );
  if (!obligation) return null;

  const usdcMint = address(USDC_MINT_ADDRESS);
  const deposits = obligation.getDeposits();
  const usdcDeposit = deposits.find(
    (p) => p.mintAddress.toString() === usdcMint.toString(),
  );
  if (!usdcDeposit) return null;

  const rawAmount = BigInt(usdcDeposit.amount.floor().toString());
  if (rawAmount <= 0n) return null;

  const whole = rawAmount / 1_000_000n;
  const frac = (rawAmount % 1_000_000n).toString().padStart(6, "0").slice(0, 2);
  const valueUsd = Number(usdcDeposit.marketValueRefreshed);

  return {
    asset: "USDC supplied (Kamino)",
    rawAmount,
    displayAmount: `${whole.toString()}.${frac} USDC`,
    valueUsd: Number.isFinite(valueUsd) ? valueUsd : undefined,
    lastUpdatedAt: Date.now(),
  };
}

async function readRate(): Promise<APYQuote> {
  const rpc = getSolanaRpc();
  const market = await loadKaminoMainMarket();
  const reserve = market.getReserveByMint(
    address(USDC_MINT_ADDRESS) as unknown as Parameters<
      typeof market.getReserveByMint
    >[0],
  );
  if (!reserve) {
    throw new Error(
      `Kamino main market has no USDC reserve (expected mint ${USDC_MINT_ADDRESS})`,
    );
  }
  const slot = await rpc.getSlot({ commitment: "confirmed" }).send();
  const apy = Number(
    reserve.totalSupplyAPY(
      slot as unknown as Parameters<typeof reserve.totalSupplyAPY>[0],
    ),
  );
  return {
    apy,
    fetchedAt: Date.now(),
  };
}

async function buildTransaction(
  params: BuildTransactionParams,
): Promise<BuildTransactionResult> {
  const amount = params.inputAmount;
  if (amount <= 0n) {
    throw new Error(
      `Kamino supply requires a positive amount (got ${amount.toString()})`,
    );
  }

  const [market, scopeRefreshConfig, microLamportsPerCu] = await Promise.all([
    loadKaminoMainMarket(),
    loadKaminoScopeRefreshConfig(),
    getPriorityFeeMicroLamports([KAMINO_MAIN_MARKET_ADDRESS]),
  ]);

  const owner = createNoopSigner(address(params.walletPublicKey));
  const obligation = new VanillaObligation(PROGRAM_ID);

  type DepositArgs = Parameters<typeof KaminoAction.buildDepositTxns>;
  const kaminoAction = await KaminoAction.buildDepositTxns(
    market as unknown as DepositArgs[0],
    amount.toString(),
    address(USDC_MINT_ADDRESS) as unknown as DepositArgs[2],
    owner as unknown as DepositArgs[3],
    obligation as unknown as DepositArgs[4],
    true, // useV2Ixs + scope refresh (consistent with borrow/withdraw)
    scopeRefreshConfig as unknown as DepositArgs[6],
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
            computeUnitLimit: KAMINO_SUPPLY_CU_LIMIT,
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
        `kamino-supply ${label}: serialize failed (${web3Ixs.length} ixs) — ${err instanceof Error ? err.message : String(err)}`,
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
    buildVersionedTx(mainKitIxs.map(kitIxToWeb3Ix), "supply"),
  );

  return {
    transactionsBase64,
    expectedOutputAmount: amount,
    fees: {
      networkLamports: BigInt(transactionsBase64.length * 5000),
      priorityLamports:
        estimatePriorityFeeLamports(KAMINO_SUPPLY_CU_LIMIT, microLamportsPerCu) *
        BigInt(transactionsBase64.length),
    },
    warnings: [],
  };
}

export const kaminoUsdcSupplyAdapter: ProtocolAdapter = {
  catalogItemId: CATALOG_ITEM.id,
  catalogItem: CATALOG_ITEM,
  widgets: WIDGETS,
  protocol: KAMINO_PROTOCOL_METADATA,
  readPosition,
  readRate,
  buildTransaction,
};
