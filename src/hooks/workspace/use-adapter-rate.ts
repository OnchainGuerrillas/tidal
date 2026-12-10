"use client";

import { useEffect, useState } from "react";

import { isDesignMode } from "@/lib/app-mode";
import { getDesignModeAdapterRate } from "@/mock-data/design-mode/rates";

type APYQuote = {
  apy: number;
  apyBreakdown?: Record<string, number>;
  fetchedAt: number;
};

type RateResponse = {
  catalogItemId: string;
  rate: APYQuote | null;
  error?: string;
  detail?: string;
};

type State =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ready"; rate: APYQuote | null }
  | { kind: "error"; message: string };

type AsyncRateResult =
  | { catalogItemId: string; kind: "ready"; rate: APYQuote | null }
  | { catalogItemId: string; kind: "error"; message: string };

const cache = new Map<string, { rate: APYQuote | null; fetchedAt: number }>();
const inflight = new Map<string, Promise<APYQuote | null>>();
const CACHE_TTL_MS = 60_000;

async function fetchAdapterRate(catalogItemId: string): Promise<APYQuote | null> {
  const cached = cache.get(catalogItemId);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return cached.rate;
  }

  const existing = inflight.get(catalogItemId);
  if (existing) return existing;

  const promise = (async () => {
    const response = await fetch(
      `/api/solana/rates?catalogItemId=${encodeURIComponent(catalogItemId)}`,
    );
    let data: Partial<RateResponse> = {};
    try {
      data = (await response.json()) as Partial<RateResponse>;
    } catch {
      // Non-JSON gateway error; handled via response.ok below.
    }
    if (!response.ok) {
      throw new Error(
        data.detail ?? data.error ?? `HTTP ${response.status.toString()}`,
      );
    }
    const rate = data.rate ?? null;
    cache.set(catalogItemId, { rate, fetchedAt: Date.now() });
    return rate;
  })().finally(() => {
    inflight.delete(catalogItemId);
  });

  inflight.set(catalogItemId, promise);
  return promise;
}

function useDesignModeAdapterRate(catalogItemId: string | undefined): State {
  if (!catalogItemId) {
    return { kind: "idle" };
  }

  return { kind: "ready", rate: getDesignModeAdapterRate(catalogItemId) };
}

function useLiveAdapterRate(catalogItemId: string | undefined): State {
  const [result, setResult] = useState<AsyncRateResult | null>(null);

  useEffect(() => {
    if (!catalogItemId) return;

    let cancelled = false;

    fetchAdapterRate(catalogItemId).then(
      (rate) => {
        if (!cancelled) {
          setResult({ catalogItemId, kind: "ready", rate });
        }
      },
      (err) => {
        if (!cancelled) {
          setResult({
            catalogItemId,
            kind: "error",
            message: err instanceof Error ? err.message : String(err),
          });
        }
      },
    );

    return () => {
      cancelled = true;
    };
  }, [catalogItemId]);

  if (!catalogItemId) {
    return { kind: "idle" };
  }
  if (result && result.catalogItemId === catalogItemId) {
    return result.kind === "ready"
      ? { kind: "ready", rate: result.rate }
      : { kind: "error", message: result.message };
  }
  return { kind: "loading" };
}

export const useAdapterRate = isDesignMode
  ? useDesignModeAdapterRate
  : useLiveAdapterRate;

export function formatApy(apy: number): string {
  // adapter.readRate() returns APY as a fraction (0.059 = 5.9%).
  return `${(apy * 100).toFixed(2)}%`;
}
