import { buildComposeGraph, type GraphSpec } from "@/lib/workspace/compose-graph";
import { applyMutationsToWorkspace } from "@/lib/workspace/mutations";
import { createBuilderWorkspace } from "@/mock-data/workspace/workspace";
import type {
  WorkspaceGraphEdge,
  WorkspaceGraphNode,
} from "@/mock-data/workspace/types";

export type TemplateCategory =
  | "All"
  | "Popular"
  | "Use cases"
  | "Getting started"
  | "Node basics";

export const templateCategories: TemplateCategory[] = [
  "All",
  "Popular",
  "Use cases",
  "Getting started",
  "Node basics",
];

export type WorkspaceTemplate = {
  id: string;
  title: string;
  subtitle: string;
  category: TemplateCategory;
  riskTier: "Shallows" | "Mid-Depth" | "Deep Water";
  tags: string[];
  accent: string;
  /** Runnable graph spec compiled via `buildComposeGraph`. Omit for roadmap previews. */
  graphSpec?: GraphSpec;
};

export const workspaceTemplates: WorkspaceTemplate[] = [
  {
    id: "sanctum-inf-starter",
    title: "Sanctum Infinity SOL Staking",
    subtitle:
      "Convert SOL into INF to earn combined liquid staking yield and Sanctum LST router trading fees in one transaction.",
    category: "Getting started",
    riskTier: "Shallows",
    tags: ["SOL", "Sanctum", "INF", "Live"],
    accent: "linear-gradient(135deg, #1F3A36 0%, #0B1818 100%)",
    graphSpec: {
      nodes: [
        {
          ref: "inf",
          catalogItemId: "sanctum-inf-stake",
          widgets: { amount: 0.05, slippageBps: 25 },
        },
      ],
      summary: "Stake SOL into Sanctum Infinity (INF)",
      rationale: "Single-tx entry into Sanctum's multi-LST fee-earning basket.",
      riskTier: "Shallows",
    },
  },
  {
    id: "usdc-rate-shop-split",
    title: "Stablecoin Rate-Shop Split",
    subtitle:
      "Swap SOL to USDC and split 50/50 across Kamino and Jupiter Lend to diversify yield across Solana's top two lending venues.",
    category: "Popular",
    riskTier: "Shallows",
    tags: ["USDC", "Split", "Kamino", "Jupiter Lend"],
    accent: "linear-gradient(135deg, #203449 0%, #0B1520 100%)",
    graphSpec: {
      nodes: [
        {
          ref: "swap",
          catalogItemId: "jupiter-swap-sol-usdc",
          widgets: { inputAsset: "SOL", outputAsset: "USDC", amount: 0.1, slippageBps: 50 },
        },
        {
          ref: "split",
          catalogItemId: "split",
          widgets: { splitA: 50, splitB: 50 },
        },
        { ref: "kamino", catalogItemId: "kamino-usdc-supply" },
        { ref: "juplend", catalogItemId: "jupiter-lend-usdc-supply" },
      ],
      edges: [
        { from: "swap", to: "split" },
        { from: "split", to: "kamino", sourceHandle: "a" },
        { from: "split", to: "juplend", sourceHandle: "b" },
      ],
      summary: "Split USDC 50/50 across Kamino and Jupiter Lend",
      rationale: "Diversify stablecoin lending across Kamino and Jupiter Lend Earn.",
      riskTier: "Shallows",
    },
  },
  {
    id: "dual-lst-diversifier",
    title: "Dual-LST Yield Split",
    subtitle:
      "Convert USDC to SOL and branch 60% into JitoSOL (MEV rewards) and 40% into Sanctum INF (router fees).",
    category: "Node basics",
    riskTier: "Shallows",
    tags: ["Split", "JitoSOL", "INF"],
    accent: "linear-gradient(135deg, #2A2442 0%, #160D25 100%)",
    graphSpec: {
      nodes: [
        {
          ref: "swap",
          catalogItemId: "jupiter-swap-sol-usdc",
          widgets: { inputAsset: "USDC", outputAsset: "SOL", amount: 10, slippageBps: 50 },
        },
        {
          ref: "split",
          catalogItemId: "split",
          widgets: { splitA: 60, splitB: 40 },
        },
        { ref: "jito", catalogItemId: "jito-sol-stake" },
        { ref: "inf", catalogItemId: "sanctum-inf-stake" },
      ],
      edges: [
        { from: "swap", to: "split" },
        { from: "split", to: "jito", sourceHandle: "a" },
        { from: "split", to: "inf", sourceHandle: "b" },
      ],
      summary: "60/40 SOL LST portfolio across JitoSOL and Sanctum INF",
      rationale: "Pair MEV-boosted JitoSOL with Sanctum's multi-LST basket.",
      riskTier: "Shallows",
    },
  },
  {
    id: "sanctum-lst-rotation",
    title: "Direct LST Yield Rotation",
    subtitle:
      "Stake SOL into JitoSOL, then rotate directly into Sanctum INF via Sanctum's zero-unstake LST router.",
    category: "Use cases",
    riskTier: "Shallows",
    tags: ["Jito", "Sanctum", "LST Rotate"],
    accent: "linear-gradient(135deg, #263E2C 0%, #0D1912 100%)",
    graphSpec: {
      nodes: [
        {
          ref: "stake",
          catalogItemId: "jito-sol-stake",
          widgets: { amount: 0.05 },
        },
        {
          ref: "rotate",
          catalogItemId: "sanctum-lst-rotate",
          widgets: { inputAsset: "JitoSOL", outputAsset: "INF", slippageBps: 25 },
        },
      ],
      edges: [{ from: "stake", to: "rotate" }],
      summary: "Stake SOL into JitoSOL and rotate directly into INF",
      rationale: "Demonstrates direct LST-to-LST rotation without epoch delays.",
      riskTier: "Shallows",
    },
  },
  {
    id: "kamino-leverage-loop",
    title: "Kamino SOL Leverage Loop",
    subtitle:
      "Supply SOL as collateral on Kamino, borrow USDC at 65% LTV, swap back to SOL via Jupiter, and loop 2× for amplified SOL exposure.",
    category: "Popular",
    riskTier: "Mid-Depth",
    tags: ["SOL", "Kamino", "Leverage"],
    accent: "linear-gradient(135deg, #3A2033 0%, #1A0B17 100%)",
    graphSpec: {
      nodes: [
        {
          ref: "loop",
          catalogItemId: "kamino-leverage-loop",
          widgets: { amount: 0.1, loopCount: 2, targetLTV: 0.65 },
        },
      ],
      summary: "2× Kamino SOL leverage loop at 65% target LTV",
      rationale: "Amplified SOL exposure with bounded LTV and conservative slippage.",
      riskTier: "Mid-Depth",
    },
  },
  {
    id: "atomic-flash-collateral-swap",
    title: "Atomic Flash Collateral Swap",
    subtitle:
      "Single-transaction Kamino flash loan to swap active collateral between SOL and JitoSOL without unwinding debt.",
    category: "Use cases",
    riskTier: "Deep Water",
    tags: ["Flash Loan", "Kamino", "Sprint 3"],
    accent: "linear-gradient(135deg, #1F2A44 0%, #0A1020 100%)",
  },
];

/**
 * Compiles a runnable starter template into fresh React Flow nodes and edges
 * with unique IDs so every fork is immediately valid and ready for Flight Check.
 */
export function buildTemplateGraph(
  template: WorkspaceTemplate,
): { nodes: WorkspaceGraphNode[]; edges: WorkspaceGraphEdge[] } | null {
  if (!template.graphSpec) return null;
  const composed = buildComposeGraph(template.graphSpec);
  if (!composed.valid) return null;
  const blankWorkspace = {
    ...createBuilderWorkspace(),
    nodes: [],
    edges: [],
  };
  const applied = applyMutationsToWorkspace(blankWorkspace, composed.mutations);
  return {
    nodes: applied.workspace.nodes,
    edges: applied.workspace.edges,
  };
}
