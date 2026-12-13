import "server-only";

import { tool } from "ai";
import { z } from "zod";

import type { ChatCanvasContext } from "@/lib/ai/tools/live-context";
import { getAdapterCatalogEntry } from "@/lib/solana/adapter-catalog";
import { EDGE_STYLE_MAIN } from "@/lib/workspace/compose-strategy-template";
import type { GraphMutation } from "@/lib/workspace/mutations";

const widgetValue = z.union([z.number(), z.string(), z.boolean()]);

const EditOperationSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("update-widgets"),
    nodeId: z.string().min(1),
    widgets: z.record(z.string(), widgetValue),
  }),
  z.object({
    op: z.literal("replace-adapter"),
    nodeId: z.string().min(1),
    newCatalogItemId: z.string().min(1),
    widgets: z.record(z.string(), widgetValue).optional(),
  }),
  z.object({
    op: z.literal("remove-node"),
    nodeId: z.string().min(1),
  }),
  z.object({
    op: z.literal("remove-edge"),
    edgeId: z.string().min(1),
  }),
  z.object({
    op: z.literal("connect-nodes"),
    sourceId: z.string().min(1),
    targetId: z.string().min(1),
    sourceHandle: z.enum(["next", "a", "b"]).optional(),
    asset: z.string().min(1).max(32),
  }),
]);

export type EditGraphOutput = {
  valid: boolean;
  summary: string;
  changes: string[];
  mutations: GraphMutation[];
  warnings: string[];
  errors: string[];
};

export function createEditCanvasGraphTool(workspace?: ChatCanvasContext) {
  return tool({
    description:
      "Incrementally edit the user's EXISTING canvas graph in place — update widget values (amounts, LTV, slippage, split ratios), switch a node's protocol adapter (e.g. Kamino -> Jupiter Lend), remove nodes/edges, or wire edges between existing nodes. Call `inspectCanvas` first so you have the exact existing `nodeId`s and `edgeId`s.",
    inputSchema: z.object({
      summary: z
        .string()
        .describe("Short plain-English summary of the edits applied."),
      operations: z
        .array(EditOperationSchema)
        .min(1)
        .max(20)
        .describe("Ordered list of in-place edits to apply to the active canvas."),
    }),
    execute: async ({ summary, operations }): Promise<EditGraphOutput> => {
      if (!workspace) {
        return {
          valid: false,
          summary,
          changes: [],
          mutations: [],
          warnings: [],
          errors: [
            "No workspace canvas context is attached. Use composeGraph to create a new strategy instead.",
          ],
        };
      }

      const knownNodes = new Map(workspace.nodes.map((n) => [n.id, n]));
      const knownEdges = new Set(workspace.edges.map((e) => e.id));
      const mutations: GraphMutation[] = [];
      const changes: string[] = [];
      const warnings: string[] = [];
      const errors: string[] = [];

      for (const op of operations) {
        switch (op.op) {
          case "update-widgets": {
            const existing = knownNodes.get(op.nodeId);
            if (!existing) {
              errors.push(`update-widgets: node "${op.nodeId}" not found on canvas`);
              continue;
            }
            if (existing.type === "split") {
              const splitA =
                typeof op.widgets.splitA === "number"
                  ? op.widgets.splitA
                  : existing.splitA ?? 50;
              const splitB =
                typeof op.widgets.splitB === "number"
                  ? op.widgets.splitB
                  : existing.splitB ?? 50;
              mutations.push({
                kind: "update-node-data",
                nodeId: op.nodeId,
                data: {
                  splitA,
                  splitB,
                  holdingsLabel: `${splitA}% / ${splitB}% ${existing.inputAsset ?? ""}`.trim(),
                  draftState: { hasChanges: true, changedFields: ["edited-by-ai"] },
                },
              });
              changes.push(`Updated split "${existing.title ?? op.nodeId}" to ${splitA}% / ${splitB}%`);
              continue;
            }
            if (existing.type === "amount") {
              const pct =
                typeof op.widgets.percentage === "number"
                  ? op.widgets.percentage
                  : existing.value ?? 50;
              mutations.push({
                kind: "update-node-data",
                nodeId: op.nodeId,
                data: {
                  amountMode: "percent",
                  value: pct,
                  draftState: { hasChanges: true, changedFields: ["edited-by-ai"] },
                },
              });
              changes.push(`Updated amount node "${existing.title ?? op.nodeId}" to ${pct}%`);
              continue;
            }

            const mergedWidgets = {
              ...(existing.widgetValues ?? {}),
              ...op.widgets,
            };
            const dataPatch: Record<string, unknown> = {
              widgetValues: mergedWidgets,
              draftState: { hasChanges: true, changedFields: ["edited-by-ai"] },
            };
            if (typeof op.widgets.inputAsset === "string" && op.widgets.inputAsset) {
              dataPatch.inputAsset = op.widgets.inputAsset;
              dataPatch.acceptedAssets = [op.widgets.inputAsset];
            }
            if (typeof op.widgets.outputAsset === "string" && op.widgets.outputAsset) {
              dataPatch.outputs = [
                {
                  id: "next",
                  label: "Swapped output",
                  asset: op.widgets.outputAsset,
                  kind: "primary",
                  compatibleNodeTypes: ["amount", "strategy", "split", "destination"],
                },
              ];
            }
            mutations.push({
              kind: "update-node-data",
              nodeId: op.nodeId,
              data: dataPatch,
            });
            changes.push(
              `Updated ${existing.title ?? op.nodeId}: ${Object.entries(op.widgets)
                .map(([k, v]) => `${k}=${String(v)}`)
                .join(", ")}`,
            );
            break;
          }

          case "replace-adapter": {
            const existing = knownNodes.get(op.nodeId);
            if (!existing) {
              errors.push(`replace-adapter: node "${op.nodeId}" not found on canvas`);
              continue;
            }
            const entry = getAdapterCatalogEntry(op.newCatalogItemId);
            if (!entry) {
              errors.push(`replace-adapter: unknown adapter "${op.newCatalogItemId}"`);
              continue;
            }
            const item = entry.catalogItem;
            const mergedWidgets = {
              ...(existing.widgetValues ?? {}),
              ...(op.widgets ?? {}),
            };
            const inputAsset =
              typeof mergedWidgets.inputAsset === "string" && mergedWidgets.inputAsset
                ? mergedWidgets.inputAsset
                : item.supportedInputAssets[0];
            const outputAsset =
              entry.outputAsset === "selected"
                ? (typeof mergedWidgets.outputAsset === "string" &&
                  mergedWidgets.outputAsset
                    ? mergedWidgets.outputAsset
                    : "USDC")
                : entry.outputAsset;

            mutations.push({
              kind: "update-node-data",
              nodeId: op.nodeId,
              data: {
                title: item.title,
                summary: item.description,
                protocol: item.protocolLabel ?? item.title,
                action: entry.actionLabel,
                catalogItemId: item.id,
                apy: entry.apyDisplay,
                apyType: entry.apyType,
                inputAsset,
                acceptedAssets: [...item.supportedInputAssets],
                outputs: [
                  {
                    id: entry.primaryHandleId,
                    label: entry.primaryHandleLabel,
                    asset: outputAsset,
                    kind: "primary",
                    compatibleNodeTypes: ["amount", "strategy", "split", "destination"],
                  },
                ],
                widgetValues: mergedWidgets,
                draftState: { hasChanges: true, changedFields: ["edited-by-ai"] },
              },
            });
            changes.push(
              `Switched ${existing.title ?? op.nodeId} → ${item.title}`,
            );
            break;
          }

          case "remove-node": {
            const existing = knownNodes.get(op.nodeId);
            if (!existing) {
              warnings.push(`remove-node: node "${op.nodeId}" already absent`);
              continue;
            }
            mutations.push({ kind: "remove-node", nodeId: op.nodeId });
            knownNodes.delete(op.nodeId);
            changes.push(`Removed node "${existing.title ?? op.nodeId}"`);
            break;
          }

          case "remove-edge": {
            if (!knownEdges.has(op.edgeId)) {
              warnings.push(`remove-edge: edge "${op.edgeId}" not found`);
              continue;
            }
            mutations.push({ kind: "remove-edge", edgeId: op.edgeId });
            knownEdges.delete(op.edgeId);
            changes.push(`Removed edge "${op.edgeId}"`);
            break;
          }

          case "connect-nodes": {
            if (!knownNodes.has(op.sourceId)) {
              errors.push(`connect-nodes: source "${op.sourceId}" not found`);
              continue;
            }
            if (!knownNodes.has(op.targetId)) {
              errors.push(`connect-nodes: target "${op.targetId}" not found`);
              continue;
            }
            const handle = op.sourceHandle ?? "next";
            const edgeId = `e-${op.sourceId}-${handle}-${op.targetId}`;
            mutations.push({
              kind: "add-edge",
              edge: {
                id: edgeId,
                source: op.sourceId,
                sourceHandle: handle,
                target: op.targetId,
                type: "asset",
                data: { asset: op.asset },
                style: EDGE_STYLE_MAIN,
                animated: true,
              },
            });
            changes.push(`Connected ${op.sourceId} → ${op.targetId} (${op.asset})`);
            break;
          }
        }
      }

      if (errors.length > 0) {
        return {
          valid: false,
          summary,
          changes: [],
          mutations: [],
          warnings,
          errors,
        };
      }

      return {
        valid: true,
        summary,
        changes,
        mutations,
        warnings,
        errors: [],
      };
    },
  });
}
