import "server-only";

import type { Connection } from "@solana/web3.js";

import { logServerError } from "@/lib/security/errors";
import { SOL_MINT_ADDRESS } from "@/lib/solana/kamino-shared";

/**
 * Reads a confirmed transaction's balance metadata and extracts the actual
 * positive net balance delta received by `walletAddress` for `outputMint`.
 *
 * Used by `/api/solana/submit-transaction` so downstream nodes in a chained
 * graph receive the real settled on-chain output rather than a pre-execution
 * estimate (which can fail downstream on slippage or LST exchange-rate drift).
 */
export async function parseConfirmedOutputDelta(params: {
  connection: Connection;
  signature: string;
  walletAddress: string;
  outputMint: string;
}): Promise<bigint | null> {
  const { connection, signature, walletAddress, outputMint } = params;

  try {
    const tx = await connection.getTransaction(signature, {
      commitment: "confirmed",
      maxSupportedTransactionVersion: 0,
    });
    const meta = tx?.meta;
    if (!tx || !meta || meta.err) return null;

    if (outputMint === SOL_MINT_ADDRESS) {
      const staticKeys = tx.transaction.message.staticAccountKeys;
      const idx = staticKeys.findIndex((k) => k.toBase58() === walletAddress);
      if (idx === -1) return null;
      const pre = BigInt(meta.preBalances[idx] ?? 0);
      const post = BigInt(meta.postBalances[idx] ?? 0);
      const fee = BigInt(meta.fee ?? 0);
      // Net positive SOL received (excluding tx fee paid by signer).
      const delta = post - pre + fee;
      return delta > 0n ? delta : null;
    }

    const preMap = new Map<number, bigint>();
    for (const entry of meta.preTokenBalances ?? []) {
      if (entry.owner === walletAddress && entry.mint === outputMint) {
        preMap.set(entry.accountIndex, BigInt(entry.uiTokenAmount.amount));
      }
    }

    let delta = 0n;
    const seenIndexes = new Set<number>();
    for (const entry of meta.postTokenBalances ?? []) {
      if (entry.owner === walletAddress && entry.mint === outputMint) {
        seenIndexes.add(entry.accountIndex);
        const post = BigInt(entry.uiTokenAmount.amount);
        const pre = preMap.get(entry.accountIndex) ?? 0n;
        delta += post - pre;
      }
    }
    for (const [accountIndex, pre] of preMap) {
      if (!seenIndexes.has(accountIndex)) {
        delta -= pre;
      }
    }

    return delta > 0n ? delta : null;
  } catch (err) {
    logServerError("solana:receipt-delta", err);
    return null;
  }
}
