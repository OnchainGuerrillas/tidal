import type { NodeCatalogItem } from "@/mock-data/workspace/types";

export const riskTiers = ["shallows", "mid-depth", "deep-water"] as const;
export type RiskTier = (typeof riskTiers)[number];

export type ProtocolMetadata = {
  id: string;
  name: string;
  auditCount: number;
  tvlUsd: number;
  ageMonths: number;
  riskTier: RiskTier;
  exploitHistory?: string[];
};

export type PositionSnapshot = {
  asset: string;
  rawAmount: bigint;
  displayAmount: string;
  valueUsd?: number;
  accruedYield?: {
    rawAmount: bigint;
    displayAmount: string;
    valueUsd?: number;
  };
  /**
   * Optional debt context for adapters that open borrow positions
   * (e.g., Kamino supply-and-borrow). When set, the investment
   * tracker renders this alongside the primary position so users see
   * "0.02 SOL collateral · 1 USDC borrowed" as a single line.
   */
  debt?: {
    asset: string;
    rawAmount: bigint;
    displayAmount: string;
    valueUsd?: number;
  };
  /**
   * Health factor: ratio of deposited value to borrowed value. Set
   * when the position has debt; undefined for pure-supply positions.
   * < 1.0 means underwater (liquidatable). Adapters compute this in
   * USD via on-chain oracle prices.
   */
  healthFactor?: number;
  lastUpdatedAt: number;
};

export type APYQuote = {
  apy: number;
  apyBreakdown?: Record<string, number>;
  fetchedAt: number;
};

export const widgetKinds = [
  "number",
  "percentage",
  "asset-selector",
  "address",
  "threshold",
  "deadline",
] as const;
export type WidgetKind = (typeof widgetKinds)[number];

export type WidgetSchema = {
  key: string;
  kind: WidgetKind;
  label: string;
  default?: unknown;
  min?: number;
  max?: number;
  required?: boolean;
  /**
   * Allowed values for `asset-selector` (and other future enum-like)
   * widgets. The strategy node renders these as a dropdown. Ignored for
   * `number` and other free-form kinds.
   */
  options?: string[];
};

export type ReadPositionParams = {
  walletPublicKey: string;
};

export type BuildTransactionParams = {
  walletPublicKey: string;
  inputAmount: bigint;
  widgets: Record<string, unknown>;
};

export type BuildTransactionResult = {
  /**
   * One or more base64-encoded VersionedTransactions to sign and submit
   * in order. Single-tx adapters wrap their tx in a length-1 array;
   * multi-tx adapters (e.g., Kamino deposit-and-borrow which exceeds
   * the 1232-byte single-tx limit) split init from refresh+lending.
   * The runner waits for `confirmed` between txs so subsequent txs can
   * read accounts created earlier in the sequence.
   */
  transactionsBase64: string[];
  expectedOutputAmount: bigint;
  /**
   * Optional SPL mint address (or native SOL mint) for the asset credited to
   * the user's wallet by this adapter. When present, the submit route parses
   * the confirmed transaction's actual balance delta for this mint so
   * downstream chained nodes receive real settled base units.
   */
  outputMint?: string;
  fees: {
    networkLamports: bigint;
    priorityLamports?: bigint;
  };
  warnings?: string[];
};

export type ProtocolAdapter = {
  catalogItemId: string;
  catalogItem: NodeCatalogItem;
  widgets: WidgetSchema[];
  protocol: ProtocolMetadata;
  readPosition(params: ReadPositionParams): Promise<PositionSnapshot | null>;
  readRate(): Promise<APYQuote | null>;
  buildTransaction(
    params: BuildTransactionParams,
  ): Promise<BuildTransactionResult>;
};
