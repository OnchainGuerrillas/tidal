import "server-only";

import { tool } from "ai";
import { z } from "zod";

import {
  buildComposeGraph,
  type ComposeGraphOutput,
  type GraphSpec,
} from "@/lib/workspace/compose-graph";

const widgetValue = z.union([z.number(), z.string(), z.boolean()]);

const inputSchema = z.object({
  nodes: z
    .array(
      z.object({
        ref: z
          .string()
          .describe(
            "Short handle for this node, unique within the graph (e.g. 'n1'). Referenced by edges.",
          ),
        catalogItemId: z
          .string()
          .describe(
            "Adapter catalogItemId from the manifest (e.g. 'jupiter-swap-sol-usdc'), OR 'split' (compute branching node with splitA/splitB), OR 'amount' (percentage scaling node).",
          ),
        widgets: z
          .record(z.string(), widgetValue)
          .optional()
          .describe(
            "Widget values keyed by the node's widget keys. For adapters: decimal amounts, inputAsset/outputAsset, slippageBps. For 'split': splitA and splitB (e.g. 60 and 40). For 'amount': percentage (1-100).",
          ),
      }),
    )
    .min(1)
    .describe("The strategy's nodes, including adapters and any split/amount routing nodes."),
  edges: z
    .array(
      z.object({
        from: z.string(),
        to: z.string(),
        sourceHandle: z
          .enum(["a", "b", "next"])
          .optional()
          .describe(
            "Output handle on the source node. Required ('a' or 'b') when branching out of a 'split' node; defaults to 'next' for all other nodes.",
          ),
      }),
    )
    .optional()
    .describe(
      "Directed edges connecting node refs. The output asset of `from` must be accepted as input by `to`. Insert a 'split' node before branching to two targets.",
    ),
  summary: z
    .string()
    .describe("One-sentence plain-English description of the whole strategy."),
  rationale: z
    .string()
    .describe(
      "Why this composition works — which protocols, live APY rationale, and risk profile. Under ~160 chars.",
    ),
  riskTier: z
    .string()
    .describe("One of: Shallows | Mid-Depth | Deep Water."),
  protocols: z
    .array(z.string())
    .optional()
    .describe("Optional; protocols are derived from the nodes for accuracy."),
});

export const composeGraphTool = tool({
  description:
    "Synthesize a multi-node Solana DeFi strategy (including branching Split / Amount portfolios) as a Tidal canvas graph by wiring together adapters from the manifest. Returns graph mutations that materialize the nodes/edges on the workspace. If `errors` is non-empty, fix the graph and call composeGraph again.",
  inputSchema,
  execute: async (input): Promise<ComposeGraphOutput> =>
    buildComposeGraph(input as GraphSpec),
});
