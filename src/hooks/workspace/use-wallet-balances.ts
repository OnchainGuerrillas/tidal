"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getTidalAccessToken } from "@/hooks/get-tidal-access-token";
import { useTidalWallets } from "@/hooks/use-tidal-wallets";
import { isDesignMode } from "@/lib/app-mode";
import { designModeWalletBalances } from "@/mock-data/design-mode/wallet";
import { useChainStateSignal } from "@/providers/chain-state-signal-provider";

const USDC_MINT_ADDRESS = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

export type AssetBalance = {
  rawAmount: bigint;
  displayAmount: string;
};

export type WalletBalances = {
  address: string;
  sol: AssetBalance;
  usdc: AssetBalance;
};

type State =
  | { kind: "no-wallet" }
  | { kind: "loading"; address: string }
  | { kind: "ready"; balances: WalletBalances }
  | { kind: "error"; address: string; message: string };

type RpcResponse<T> = {
  jsonrpc: "2.0";
  id: number | string;
  result?: T;
  error?: { code: number; message: string };
};

type GetBalanceResult = {
  context: { slot: number };
  value: number;
};

type ParsedTokenAccountInfo = {
  tokenAmount: {
    amount: string;
    decimals: number;
    uiAmount: number | null;
  };
};

type GetTokenAccountsResult = {
  context: { slot: number };
  value: Array<{
    account: { data: { parsed: { info: ParsedTokenAccountInfo } } };
  }>;
};

async function rpcCall<T>(
  method: string,
  params: unknown[],
  token: string | null,
): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const response = await fetch("/api/solana/rpc", {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (!response.ok) {
    throw new Error(`RPC ${method} HTTP ${response.status.toString()}`);
  }
  const data = (await response.json()) as RpcResponse<T>;
  if (data.error) {
    throw new Error(`RPC ${method} error: ${data.error.message}`);
  }
  if (data.result === undefined) {
    throw new Error(`RPC ${method} returned no result`);
  }
  return data.result;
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

async function fetchBalances(address: string): Promise<WalletBalances> {
  const token = await getTidalAccessToken();
  const [solResult, usdcResult] = await Promise.all([
    rpcCall<GetBalanceResult>(
      "getBalance",
      [address, { commitment: "confirmed" }],
      token,
    ),
    rpcCall<GetTokenAccountsResult>(
      "getTokenAccountsByOwner",
      [
        address,
        { mint: USDC_MINT_ADDRESS },
        { encoding: "jsonParsed", commitment: "confirmed" },
      ],
      token,
    ),
  ]);

  const solLamports = BigInt(solResult.value);

  let usdcRaw = 0n;
  let usdcDecimals = 6;
  for (const entry of usdcResult.value) {
    const info = entry.account.data.parsed.info;
    usdcRaw += BigInt(info.tokenAmount.amount);
    usdcDecimals = info.tokenAmount.decimals;
  }

  return {
    address,
    sol: {
      rawAmount: solLamports,
      displayAmount: `${formatTokenAmount(solLamports, 9, 4)} SOL`,
    },
    usdc: {
      rawAmount: usdcRaw,
      displayAmount: `${formatTokenAmount(usdcRaw, usdcDecimals, 2)} USDC`,
    },
  };
}

function useDesignModeWalletBalances() {
  const refetch = useCallback(async () => {}, []);

  return {
    state: { kind: "ready", balances: designModeWalletBalances } as State,
    refetch,
  };
}

function useLiveWalletBalances() {
  const { wallets } = useTidalWallets();
  const wallet = wallets[0];
  const address = wallet?.address;
  const { signal } = useChainStateSignal();
  const [state, setState] = useState<State>({ kind: "no-wallet" });
  const requestIdRef = useRef(0);

  const refetch = useCallback(async () => {
    const requestId = ++requestIdRef.current;
    if (!address) {
      setState({ kind: "no-wallet" });
      return;
    }
    setState({ kind: "loading", address });
    try {
      const balances = await fetchBalances(address);
      if (requestIdRef.current !== requestId) return;
      setState({ kind: "ready", balances });
    } catch (err) {
      if (requestIdRef.current !== requestId) return;
      setState({
        kind: "error",
        address,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }, [address]);

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    void refetch();
  }, [refetch, signal]);
  /* eslint-enable react-hooks/set-state-in-effect */

  return { state, refetch };
}

export const useWalletBalances = isDesignMode
  ? useDesignModeWalletBalances
  : useLiveWalletBalances;
