"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getTidalAccessToken } from "@/hooks/get-tidal-access-token";
import { useTidalWallets } from "@/hooks/use-tidal-wallets";
import { isDesignMode } from "@/lib/app-mode";
import { designModePositions } from "@/mock-data/design-mode/positions";
import { designModeWalletAddress } from "@/mock-data/design-mode/wallet";
import { useChainStateSignal } from "@/providers/chain-state-signal-provider";
import type { NodeCatalogItem } from "@/mock-data/workspace/types";

export type LivePositionDebt = {
  asset: string;
  rawAmount: string;
  displayAmount: string;
  valueUsd?: number;
};

export type LivePosition = {
  asset: string;
  rawAmount: string;
  displayAmount: string;
  valueUsd?: number;
  debt?: LivePositionDebt;
  healthFactor?: number;
  lastUpdatedAt: number;
};

export type LiveProtocolMetadata = {
  id: string;
  name: string;
  riskTier: "shallows" | "mid-depth" | "deep-water";
  auditCount: number;
  tvlUsd: number;
  ageMonths: number;
};

export type LiveAPYQuote = {
  apy: number;
  apyBreakdown?: Record<string, number>;
  fetchedAt: number;
};

export type LivePositionEntry = {
  catalogItemId: string;
  catalogItem: NodeCatalogItem;
  protocol: LiveProtocolMetadata;
  position: LivePosition | null;
  rate: LiveAPYQuote | null;
  error: string | null;
};

type AllPositionsResponse = {
  wallet: string;
  fetchedAt: number;
  positions: LivePositionEntry[];
  error?: string;
  detail?: string;
};

type State =
  | { kind: "no-wallet" }
  | { kind: "loading"; address: string }
  | {
      kind: "ready";
      address: string;
      positions: LivePositionEntry[];
      fetchedAt: number;
    }
  | { kind: "error"; address: string; message: string };

function useDesignModeAllPositions() {
  const refetch = useCallback(async () => {}, []);

  return {
    state: {
      kind: "ready",
      address: designModeWalletAddress,
      positions: designModePositions,
      fetchedAt: Date.parse("2026-06-09T12:00:00.000Z"),
    } as State,
    refetch,
  };
}

function useLiveAllPositions() {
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
      const token = await getTidalAccessToken();
      const headers: Record<string, string> = {};
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
      const response = await fetch(
        `/api/solana/positions/all?wallet=${encodeURIComponent(address)}`,
        { headers },
      );
      let data: Partial<AllPositionsResponse> = {};
      try {
        data = (await response.json()) as Partial<AllPositionsResponse>;
      } catch {
        // Non-JSON gateway error (e.g. 502 HTML); handled below via response.ok.
      }
      if (!response.ok) {
        throw new Error(
          data.detail ?? data.error ?? `HTTP ${response.status.toString()}`,
        );
      }
      if (requestIdRef.current !== requestId) return;
      setState({
        kind: "ready",
        address,
        positions: data.positions ?? [],
        fetchedAt: data.fetchedAt ?? Date.now(),
      });
    } catch (err) {
      if (requestIdRef.current !== requestId) return;
      setState({
        kind: "error",
        address,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }, [address]);

  useEffect(() => {
    void refetch();
  }, [refetch, signal]);

  return { state, refetch };
}

export const useAllPositions = isDesignMode
  ? useDesignModeAllPositions
  : useLiveAllPositions;
