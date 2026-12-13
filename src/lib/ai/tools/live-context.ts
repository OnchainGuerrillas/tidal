import "server-only";

import { address } from "@solana/kit";
import { tool } from "ai";
import { z } from "zod";

import { logServerError } from "@/lib/security/errors";
import { createTtlCache } from "@/lib/security/ttl-cache";
import {
  isValidSolanaPublicKey,
  serializePositionSnapshot,
} from "@/lib/security/validation";
import { registerAllAdapters } from "@/lib/solana/adapters";
import { getSolanaRpc } from "@/lib/solana/connection";
import { USDC_MINT_ADDRESS } from "@/lib/solana/kamino-shared";
import { listAdapters } from "@/lib/solana/registry";
import type { APYQuote, RiskTier } from "@/lib/solana/types";

export type CanvasContextNode = {
  id: string;
  type: string;
  title?: string;
  catalogItemId?: string;
  protocol?: string;
  inputAsset?: string;
  outputAsset?: string;
  widgetValues?: Record<string, unknown>;
  splitA?: number;
  splitB?: number;
  amountMode?: string;
  value?: number;
};

export type CanvasContextEdge = {
  id: string;
  source: string;
  sourceHandle?: string | null;
  target: string;
  asset?: string;
};

export type ChatCanvasContext = {
  id: string;
  name: string;
  nodes: CanvasContextNode[];
  edges: CanvasContextEdge[];
};

export type ChatExecutionContext = {
  walletPublicKey?: string;
  riskTier: RiskTier | "all";
  workspace?: ChatCanvasContext;
};

type LlamaPool = {
  chain: string;
  project: string;
  symbol: string;
  tvlUsd: number;
  apy: number;
  apyBase?: number | null;
  apyReward?: number | null;
  stablecoin?: boolean;
};

const adapterRatesCache = createTtlCache<APYQuote | null>(30_000, 64);
const llamaPoolsCache = createTtlCache<LlamaPool[]>(300_000, 2);

const ALLOWED_LLAMA_PROJECTS = new Set([
  "kamino-lend",
  "kamino-liquidity",
  "jupiter-staked-sol",
  "jupiter-lend",
  "jito",
  "sanctum-infinity",
  "blazestake",
  "marinade-liquid-staking",
]);

async function fetchSolanaLlamaPools(): Promise<LlamaPool[]> {
  return llamaPoolsCache.getOrLoad("solana-top", async () => {
    try {
      const res = await fetch("https://yields.llama.fi/pools", {
        method: "GET",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(6_000),
      });
      if (!res.ok) return [];
      const body = (await res.json()) as { data?: LlamaPool[] };
      return (body.data ?? [])
        .filter(
          (p) =>
            p.chain === "Solana" &&
            ALLOWED_LLAMA_PROJECTS.has(p.project) &&
            typeof p.tvlUsd === "number" &&
            p.tvlUsd >= 10_000_000 &&
            typeof p.apy === "number" &&
            Number.isFinite(p.apy) &&
            p.apy > 0 &&
            p.apy < 200,
        )
        .sort((a, b) => b.apy - a.apy)
        .slice(0, 15);
    } catch (err) {
      logServerError("ai:scanLiveYields:defillama", err);
      return [];
    }
  });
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

export function createLiveContextTools(ctx: ChatExecutionContext) {
  const scanLiveYields = tool({
    description:
      "Fetch real-time Solana APYs across all runnable Tidal protocol adapters (Jito, BlazeStake, Kamino, Jupiter Lend, etc.) plus top Solana DeFi Llama benchmarks. Call this before recommending or comparing yield strategies so you cite real live rates instead of guessing.",
    inputSchema: z.object({
      asset: z
        .string()
        .optional()
        .describe("Optional asset symbol filter, e.g. 'SOL' or 'USDC'."),
      riskTier: z
        .enum(["shallows", "mid-depth", "deep-water", "all"])
        .optional()
        .describe("Optional risk tier filter. Defaults to user preference."),
    }),
    execute: async ({ asset, riskTier }) => {
      registerAllAdapters();
      const effectiveTier = riskTier ?? ctx.riskTier;
      const assetUpper = asset?.trim().toUpperCase();

      const adapters = listAdapters().filter((a) => {
        if (
          effectiveTier !== "all" &&
          a.protocol.riskTier !== effectiveTier
        ) {
          return false;
        }
        if (
          assetUpper &&
          !a.catalogItem.supportedInputAssets.some(
            (s) => s.toUpperCase() === assetUpper,
          )
        ) {
          return false;
        }
        return true;
      });

      const [adapterYields, llamaPools] = await Promise.all([
        Promise.all(
          adapters.map(async (adapter) => {
            try {
              const rate = await adapterRatesCache.getOrLoad(
                adapter.catalogItemId,
                () => adapter.readRate(),
              );
              if (!rate) return null;
              return {
                catalogItemId: adapter.catalogItemId,
                title: adapter.catalogItem.title,
                protocol: adapter.protocol.name,
                riskTier: adapter.protocol.riskTier,
                inputAssets: adapter.catalogItem.supportedInputAssets,
                apyPercent: Number((rate.apy * 100).toFixed(2)),
                apyBreakdown: rate.apyBreakdown,
                tvlUsd: adapter.protocol.tvlUsd,
                auditCount: adapter.protocol.auditCount,
              };
            } catch (err) {
              logServerError(`ai:scanLiveYields:${adapter.catalogItemId}`, err);
              return null;
            }
          }),
        ),
        fetchSolanaLlamaPools(),
      ]);

      const runnable = adapterYields
        .filter((x): x is NonNullable<typeof x> => x !== null)
        .sort((a, b) => b.apyPercent - a.apyPercent);

      const benchmarks = llamaPools
        .filter((p) =>
          assetUpper ? p.symbol.toUpperCase().includes(assetUpper) : true,
        )
        .slice(0, 8)
        .map((p) => ({
          project: p.project,
          symbol: p.symbol,
          apyPercent: Number(p.apy.toFixed(2)),
          tvlUsd: Math.round(p.tvlUsd),
        }));

      return {
        fetchedAt: new Date().toISOString(),
        riskTierFilter: effectiveTier,
        runnableAdapters: runnable,
        solanaBenchmarks: benchmarks,
      };
    },
  });

  const getWalletAndPositions = tool({
    description:
      "Read the connected user's live Solana wallet balances (SOL, USDC) and active DeFi positions across all Tidal adapters (JitoSOL, bSOL, Kamino supply/borrow + health factor, Jupiter Lend). Call this when the user asks to invest idle funds, rebalance, check health factor, or unwind positions.",
    inputSchema: z.object({}),
    execute: async () => {
      const wallet = ctx.walletPublicKey;
      if (!wallet || !isValidSolanaPublicKey(wallet)) {
        return {
          connected: false,
          note: "No Solana wallet connected. Ask the user what amount/asset they want to model, or use a small demo amount.",
        };
      }

      registerAllAdapters();
      const rpc = getSolanaRpc();
      const owner = address(wallet);
      const usdcMint = address(USDC_MINT_ADDRESS);

      const [solBal, usdcAccounts, adapterPositions] = await Promise.all([
        rpc
          .getBalance(owner, { commitment: "confirmed" })
          .send()
          .catch(() => null),
        rpc
          .getTokenAccountsByOwner(
            owner,
            { mint: usdcMint },
            { encoding: "jsonParsed", commitment: "confirmed" },
          )
          .send()
          .catch(() => null),
        Promise.all(
          listAdapters().map(async (adapter) => {
            try {
              const pos = await adapter.readPosition({
                walletPublicKey: wallet,
              });
              if (!pos) return null;
              return {
                catalogItemId: adapter.catalogItemId,
                protocol: adapter.protocol.name,
                position: serializePositionSnapshot(pos),
              };
            } catch (err) {
              logServerError(`ai:walletPositions:${adapter.catalogItemId}`, err);
              return null;
            }
          }),
        ),
      ]);

      const solLamports = solBal ? BigInt(solBal.value) : 0n;
      let usdcRaw = 0n;
      for (const acc of usdcAccounts?.value ?? []) {
        const parsed = acc.account.data as {
          parsed?: { info?: { tokenAmount?: { amount?: string } } };
        };
        const amt = parsed.parsed?.info?.tokenAmount?.amount;
        if (amt) usdcRaw += BigInt(amt);
      }

      return {
        connected: true,
        walletAddress: wallet,
        balances: {
          SOL: {
            decimal: Number(formatBaseUnits(solLamports, 9, 4)),
            display: `${formatBaseUnits(solLamports, 9, 4)} SOL`,
            rawLamports: solLamports.toString(),
          },
          USDC: {
            decimal: Number(formatBaseUnits(usdcRaw, 6, 2)),
            display: `${formatBaseUnits(usdcRaw, 6, 2)} USDC`,
            rawBaseUnits: usdcRaw.toString(),
          },
        },
        activePositions: adapterPositions.filter((p) => p !== null),
      };
    },
  });

  const inspectCanvas = tool({
    description:
      "Inspect the nodes, edges, and widget parameters currently on the user's active Tidal workspace canvas. Call this before explaining, auditing, optimizing, or editing an existing graph.",
    inputSchema: z.object({}),
    execute: async () => {
      if (!ctx.workspace) {
        return {
          attached: false,
          note: "No workspace canvas context attached.",
          nodes: [],
          edges: [],
        };
      }
      return {
        attached: true,
        workspaceId: ctx.workspace.id,
        workspaceName: ctx.workspace.name,
        nodeCount: ctx.workspace.nodes.length,
        edgeCount: ctx.workspace.edges.length,
        nodes: ctx.workspace.nodes,
        edges: ctx.workspace.edges,
      };
    },
  });

  return {
    scanLiveYields,
    getWalletAndPositions,
    inspectCanvas,
  };
}
