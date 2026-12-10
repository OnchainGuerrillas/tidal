import "server-only";

import {
  ComputeBudgetProgram,
  type TransactionInstruction,
} from "@solana/web3.js";

import { logServerError } from "@/lib/security/errors";
import { createTtlCache } from "@/lib/security/ttl-cache";

const DEFAULT_MICRO_LAMPORTS = 25_000;
const MIN_MICRO_LAMPORTS = 10_000;
const MAX_MICRO_LAMPORTS = 500_000;

const feeEstimateCache = createTtlCache<number>(15_000, 16);

function clampPriorityFee(microLamports: number): number {
  if (!Number.isFinite(microLamports) || microLamports <= 0) {
    return DEFAULT_MICRO_LAMPORTS;
  }
  return Math.max(
    MIN_MICRO_LAMPORTS,
    Math.min(MAX_MICRO_LAMPORTS, Math.round(microLamports)),
  );
}

/**
 * Fetches a P75 ("High") priority fee estimate from Helius `getPriorityFeeEstimate`
 * for the given account/program keys, cached for 15s and clamped to safe bounds.
 * Falls back cleanly to a sane default if the RPC provider does not expose the method.
 */
export async function getPriorityFeeMicroLamports(
  accountKeys: string[],
): Promise<number> {
  const url = process.env.HELIUS_RPC_URL;
  if (!url) return DEFAULT_MICRO_LAMPORTS;

  const cacheKey = [...accountKeys].sort().join(",") || "global";

  return feeEstimateCache.getOrLoad(cacheKey, async () => {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: "tidal-fee",
          method: "getPriorityFeeEstimate",
          params: [
            {
              accountKeys: accountKeys.slice(0, 10),
              options: { priorityLevel: "High" },
            },
          ],
        }),
        signal: AbortSignal.timeout(4_000),
      });
      if (!response.ok) return DEFAULT_MICRO_LAMPORTS;
      const body = (await response.json()) as {
        result?: { priorityFeeEstimate?: number };
      };
      const estimate = body.result?.priorityFeeEstimate;
      return clampPriorityFee(estimate ?? DEFAULT_MICRO_LAMPORTS);
    } catch (err) {
      logServerError("solana:priority-fee", err);
      return DEFAULT_MICRO_LAMPORTS;
    }
  });
}

export function estimatePriorityFeeLamports(
  computeUnitLimit: number,
  microLamportsPerCu: number,
): bigint {
  // 1 lamport = 1_000_000 microlamports.
  return (BigInt(computeUnitLimit) * BigInt(microLamportsPerCu)) / 1_000_000n;
}

/**
 * Builds [setComputeUnitLimit, setComputeUnitPrice] instructions to prepend
 * onto transactions that do not already include ComputeBudget instructions.
 */
export function buildComputeBudgetIxs(params: {
  computeUnitLimit: number;
  microLamportsPerCu: number;
  includeUnitLimit?: boolean;
}): TransactionInstruction[] {
  const ixs: TransactionInstruction[] = [];
  if (params.includeUnitLimit !== false) {
    ixs.push(
      ComputeBudgetProgram.setComputeUnitLimit({
        units: params.computeUnitLimit,
      }),
    );
  }
  ixs.push(
    ComputeBudgetProgram.setComputeUnitPrice({
      microLamports: params.microLamportsPerCu,
    }),
  );
  return ixs;
}

export function hasComputeBudgetPriceIx(
  ixs: TransactionInstruction[],
): boolean {
  const cbProgram = ComputeBudgetProgram.programId.toBase58();
  return ixs.some(
    (ix) =>
      ix.programId.toBase58() === cbProgram &&
      ix.data.length > 0 &&
      ix.data[0] === 3, // SetComputeUnitPrice discriminator = 3
  );
}
