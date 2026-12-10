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

const ENTRY = getAdapterCatalogEntry("kamino-supply-and-borrow")!;
const CATALOG_ITEM = ENTRY.catalogItem;
const WIDGETS: WidgetSchema[] = ENTRY.widgets;

const USDC_DECIMALS = 6;
const KAMINO_BORROW_CU_LIMIT = 450_000;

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

function actionToOrderedIxs(
  action: KaminoAction,
): { ixs: KitInstruction[]; labels: string[] } {
  const Static = KaminoAction as unknown as KaminoActionStatic;
  return {
    ixs: Static.actionToIxs(action) as KitInstruction[],
    labels: Static.actionToIxLabels(action),
  };
}

function formatBaseUnits(raw: bigint, decimals: number, precision: number): string {
  const divisor = 10n ** BigInt(decimals);
  const whole = raw / divisor;
  const frac = (raw % divisor)
    .toString()
    .padStart(decimals, "0")
    .slice(0, precision);
  return `${whole.toString()}.${frac}`;
}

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

  const solMint = address(SOL_MINT_ADDRESS);
  const usdcMint = address(USDC_MINT_ADDRESS);

  const deposits = obligation.getDeposits();
  const borrows = obligation.getBorrows();
  const solCollateral = deposits.find(
    (p) => p.mintAddress.toString() === solMint.toString(),
  );
  const usdcDebt = borrows.find(
    (p) => p.mintAddress.toString() === usdcMint.toString(),
  );

  // Surface SOL collateral even if debt is absent (e.g. deposit landed but borrow failed)
  // so orphaned collateral is never invisible in the Investments view.
  if (!solCollateral) return null;

  const collateralLamports = BigInt(solCollateral.amount.floor().toString());
  if (collateralLamports <= 0n && !usdcDebt) return null;

  const collateralUsd = Number(solCollateral.marketValueRefreshed);

  const debtRaw = usdcDebt ? BigInt(usdcDebt.amount.ceil().toString()) : 0n;
  const debtUsd = usdcDebt ? Number(usdcDebt.marketValueRefreshed) : 0;

  // True Kamino Health Factor = borrowLiquidationLimit / userTotalBorrow
  // (weighted by liquidation LTV). Values < 1.0 are liquidatable.
  const totalBorrowUsd = Number(obligation.refreshedStats.userTotalBorrow);
  const liquidationLimitUsd = Number(
    obligation.refreshedStats.borrowLiquidationLimit,
  );
  const healthFactor =
    totalBorrowUsd > 0 && Number.isFinite(liquidationLimitUsd)
      ? liquidationLimitUsd / totalBorrowUsd
      : undefined;

  return {
    asset: "SOL collateral (Kamino)",
    rawAmount: collateralLamports,
    displayAmount: `${formatBaseUnits(collateralLamports, 9, 4)} SOL`,
    valueUsd: Number.isFinite(collateralUsd) ? collateralUsd : undefined,
    debt:
      usdcDebt && debtRaw > 0n
        ? {
            asset: "USDC borrowed",
            rawAmount: debtRaw,
            displayAmount: `${formatBaseUnits(debtRaw, 6, 2)} USDC`,
            valueUsd: Number.isFinite(debtUsd) ? debtUsd : undefined,
          }
        : undefined,
    healthFactor:
      healthFactor !== undefined && Number.isFinite(healthFactor)
        ? healthFactor
        : undefined,
    lastUpdatedAt: Date.now(),
  };
}

async function readRate(): Promise<APYQuote | null> {
  const rpc = getSolanaRpc();
  const market = await loadKaminoMainMarket();
  const solReserve = market.getReserveByMint(
    address(SOL_MINT_ADDRESS) as unknown as Parameters<
      typeof market.getReserveByMint
    >[0],
  );
  const usdcReserve = market.getReserveByMint(
    address(USDC_MINT_ADDRESS) as unknown as Parameters<
      typeof market.getReserveByMint
    >[0],
  );
  if (!solReserve || !usdcReserve) {
    throw new Error(
      "Kamino main market missing SOL or USDC reserve — cannot read leverage rates.",
    );
  }
  const slot = await rpc.getSlot({ commitment: "confirmed" }).send();
  const solSupplyApy = Number(
    solReserve.totalSupplyAPY(
      slot as unknown as Parameters<typeof solReserve.totalSupplyAPY>[0],
    ),
  );
  const usdcBorrowApy = Number(
    usdcReserve.totalBorrowAPY(
      slot as unknown as Parameters<typeof usdcReserve.totalBorrowAPY>[0],
    ),
  );
  return {
    apy: usdcBorrowApy,
    apyBreakdown: {
      solSupply: solSupplyApy,
      usdcBorrow: usdcBorrowApy,
    },
    fetchedAt: Date.now(),
  };
}

async function buildTransaction(
  params: BuildTransactionParams,
): Promise<BuildTransactionResult> {
  const collateralLamports = params.inputAmount;
  if (collateralLamports <= 0n) {
    throw new Error(
      `Kamino supply-and-borrow requires a positive collateral amount (got ${collateralLamports.toString()})`,
    );
  }

  const borrowWidget = params.widgets.borrowAmount;
  if (
    typeof borrowWidget !== "number" ||
    !Number.isFinite(borrowWidget) ||
    borrowWidget <= 0
  ) {
    throw new Error(
      `Kamino supply-and-borrow requires a positive finite borrowAmount widget (got ${typeof borrowWidget === "number" ? borrowWidget.toString() : "undefined"}).`,
    );
  }
  const borrowRaw = decimalToBaseUnits(borrowWidget, USDC_DECIMALS);
  if (borrowRaw === null || borrowRaw <= 0n) {
    throw new Error(
      `Kamino supply-and-borrow: borrowAmount could not be converted to USDC base units.`,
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
  const depositAction = await KaminoAction.buildDepositTxns(
    market as unknown as DepositArgs[0],
    collateralLamports.toString(),
    address(SOL_MINT_ADDRESS) as unknown as DepositArgs[2],
    owner as unknown as DepositArgs[3],
    obligation as unknown as DepositArgs[4],
    true,
    scopeRefreshConfig as unknown as DepositArgs[6],
  );

  type BorrowArgs = Parameters<typeof KaminoAction.buildBorrowTxns>;
  const borrowAction = await KaminoAction.buildBorrowTxns(
    market as unknown as BorrowArgs[0],
    borrowRaw.toString(),
    address(USDC_MINT_ADDRESS) as unknown as BorrowArgs[2],
    owner as unknown as BorrowArgs[3],
    obligation as unknown as BorrowArgs[4],
    true,
    scopeRefreshConfig as unknown as BorrowArgs[6],
  );

  const deposit = actionToOrderedIxs(depositAction);
  const borrow = actionToOrderedIxs(borrowAction);

  // Extract idempotent init ixs from deposit AND strip duplicate init ixs from
  // borrow (SDK emits init ixs into borrowAction too when wallet has no prior
  // obligation, which would revert tx 3 with AccountAlreadyInUse).
  const initKitIxs: KitInstruction[] = [];
  const seenInitLabels = new Set<string>();
  const depositMainKitIxs: KitInstruction[] = [];
  for (let i = 0; i < deposit.ixs.length; i++) {
    const label = deposit.labels[i] ?? "";
    if (isInitIx(label)) {
      if (!seenInitLabels.has(label)) {
        seenInitLabels.add(label);
        initKitIxs.push(deposit.ixs[i]);
      }
    } else {
      depositMainKitIxs.push(deposit.ixs[i]);
    }
  }

  const borrowMainKitIxs: KitInstruction[] = [];
  for (let i = 0; i < borrow.ixs.length; i++) {
    const label = borrow.labels[i] ?? "";
    if (isInitIx(label)) {
      if (!seenInitLabels.has(label)) {
        seenInitLabels.add(label);
        initKitIxs.push(borrow.ixs[i]);
      }
    } else {
      borrowMainKitIxs.push(borrow.ixs[i]);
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
            computeUnitLimit: KAMINO_BORROW_CU_LIMIT,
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
        `kamino-borrow ${label}: serialize failed (${web3Ixs.length} ixs) — ${err instanceof Error ? err.message : String(err)}`,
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
    buildVersionedTx(depositMainKitIxs.map(kitIxToWeb3Ix), "deposit"),
  );
  transactionsBase64.push(
    buildVersionedTx(borrowMainKitIxs.map(kitIxToWeb3Ix), "borrow"),
  );

  return {
    transactionsBase64,
    expectedOutputAmount: borrowRaw,
    outputMint: USDC_MINT_ADDRESS,
    fees: {
      networkLamports: BigInt(transactionsBase64.length * 5000),
      priorityLamports:
        estimatePriorityFeeLamports(KAMINO_BORROW_CU_LIMIT, microLamportsPerCu) *
        BigInt(transactionsBase64.length),
    },
    warnings: [
      "Borrowing requires healthy collateral. Kamino may reject or partially fill the tx if the requested borrow exceeds the LTV ceiling.",
      "Deposit and borrow run as separate transactions; if the borrow tx fails, your collateral is already supplied and visible in Investments.",
    ],
  };
}

export const kaminoSupplyAndBorrowAdapter: ProtocolAdapter = {
  catalogItemId: CATALOG_ITEM.id,
  catalogItem: CATALOG_ITEM,
  widgets: WIDGETS,
  protocol: KAMINO_PROTOCOL_METADATA,
  readPosition,
  readRate,
  buildTransaction,
};
