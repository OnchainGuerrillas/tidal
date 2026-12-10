"use client";

import { useCallback } from "react";
import {
  useSignTransaction,
  useWallets,
} from "@privy-io/react-auth/solana";

import { getTidalAccessToken } from "@/hooks/get-tidal-access-token";
import { isDesignMode } from "@/lib/app-mode";
import type {
  NodeRunInput,
  NodeRunner,
  NodeRunResult,
} from "@/lib/workspace/graph-exec";

type BuildTransactionResponse = {
  transactionsBase64?: string[];
  expectedOutputAmount?: string;
  outputMint?: string;
  fees?: { networkLamports?: string; priorityLamports?: string };
  warnings?: string[];
  error?: string;
  detail?: string;
};

type SubmitResponse = {
  signature?: string;
  actualOutputAmount?: string;
  error?: string;
  detail?: string;
};

function uint8ArrayToBase64(bytes: Uint8Array): string {
  let out = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(out);
}

function base64ToUint8Array(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function safeJson<T>(response: Response): Promise<Partial<T>> {
  try {
    return (await response.json()) as Partial<T>;
  } catch {
    return {};
  }
}

function useDesignModeAdapterNodeRunner(): NodeRunner {
  return useCallback(
    async ({ inputAmount }: NodeRunInput): Promise<NodeRunResult> => ({
      outputs: new Map([["next", inputAmount]]),
    }),
    [],
  );
}

function useLiveAdapterNodeRunner(): NodeRunner {
  const { wallets } = useWallets();
  const { signTransaction } = useSignTransaction();

  return useCallback(
    async ({ node, inputAmount }: NodeRunInput): Promise<NodeRunResult> => {
      const wallet = wallets[0];
      if (!wallet) {
        throw new Error("No Solana wallet connected.");
      }

      const token = await getTidalAccessToken();
      const authHeaders: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (token) {
        authHeaders.Authorization = `Bearer ${token}`;
      }

      const buildResp = await fetch("/api/solana/build-transaction", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          catalogItemId: node.catalogItemId,
          walletPublicKey: wallet.address,
          inputAmount: inputAmount.toString(),
          widgets: node.widgets,
        }),
      });
      const buildData = await safeJson<BuildTransactionResponse>(buildResp);
      if (!buildResp.ok) {
        throw new Error(
          buildData.detail ||
            buildData.error ||
            `build HTTP ${buildResp.status.toString()}`,
        );
      }
      if (
        !buildData.transactionsBase64 ||
        buildData.transactionsBase64.length === 0
      ) {
        throw new Error("build response missing transactionsBase64");
      }

      const signatures: string[] = [];
      let settledOutputAmount: bigint | null = null;

      for (let i = 0; i < buildData.transactionsBase64.length; i++) {
        const txBase64 = buildData.transactionsBase64[i];
        const signed = await signTransaction({
          transaction: base64ToUint8Array(txBase64),
          wallet,
        });
        const signedBase64 = uint8ArrayToBase64(signed.signedTransaction);

        const isLastTx = i === buildData.transactionsBase64.length - 1;
        const submitResp = await fetch("/api/solana/submit-transaction", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            transactionBase64: signedBase64,
            ...(isLastTx && buildData.outputMint
              ? {
                  walletPublicKey: wallet.address,
                  outputMint: buildData.outputMint,
                }
              : {}),
          }),
        });
        const submitData = await safeJson<SubmitResponse>(submitResp);
        if (!submitResp.ok || !submitData.signature) {
          const priorNote =
            signatures.length > 0
              ? ` (${signatures.length} earlier tx settled)`
              : "";
          throw new Error(
            `tx ${(i + 1).toString()}/${buildData.transactionsBase64.length.toString()}${priorNote}: ${
              submitData.detail ||
              submitData.error ||
              `submit HTTP ${submitResp.status.toString()}`
            }`,
          );
        }
        signatures.push(submitData.signature);
        if (submitData.actualOutputAmount) {
          try {
            settledOutputAmount = BigInt(submitData.actualOutputAmount);
          } catch {
            // Fall back to expectedOutputAmount if malformed.
          }
        }
      }

      const outputAmount =
        settledOutputAmount !== null
          ? settledOutputAmount
          : buildData.expectedOutputAmount
            ? BigInt(buildData.expectedOutputAmount)
            : 0n;

      return {
        txSignature: signatures[signatures.length - 1],
        txSignatures: signatures,
        outputs: new Map([["next", outputAmount]]),
      };
    },
    [wallets, signTransaction],
  );
}

export const useAdapterNodeRunner = isDesignMode
  ? useDesignModeAdapterNodeRunner
  : useLiveAdapterNodeRunner;
