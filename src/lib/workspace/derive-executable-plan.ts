import {
  decimalToBaseUnits,
  getAdapterCatalogEntry,
  getSwapAsset,
  type AdapterCatalogEntry,
} from "@/lib/solana/adapter-catalog";
import {
  topoSort,
  type ExecutableEdge,
  type ExecutableNode,
} from "@/lib/workspace/graph-exec";
import type {
  AmountNodeData,
  SplitNodeData,
  StrategyNodeData,
  Workspace,
  WorkspaceGraphNode,
} from "@/mock-data/workspace/types";

export type ExecutablePlan = {
  nodes: ExecutableNode[];
  edges: ExecutableEdge[];
  errors: string[];
  /** Non-blocking notices (e.g. visual-only nodes skipped during execution). */
  warnings: string[];
};

export function isExecutableCanvasNode(node: WorkspaceGraphNode): boolean {
  if (node.type === "split" || node.type === "amount") return true;
  if (node.type === "strategy") {
    return Boolean((node.data as StrategyNodeData).catalogItemId);
  }
  return false;
}

function isAdapterStrategyNode(
  node: WorkspaceGraphNode,
): node is WorkspaceGraphNode & { data: StrategyNodeData } {
  if (node.type !== "strategy") return false;
  const data = node.data as StrategyNodeData;
  return Boolean(data.catalogItemId);
}

function isSplitNode(
  node: WorkspaceGraphNode,
): node is WorkspaceGraphNode & { data: SplitNodeData } {
  return node.type === "split";
}

function isAmountNode(
  node: WorkspaceGraphNode,
): node is WorkspaceGraphNode & { data: AmountNodeData } {
  return node.type === "amount";
}

function resolveAdapterOutputAsset(
  entry: AdapterCatalogEntry,
  widgetValues: Record<string, unknown>,
): string {
  if (entry.outputAsset === "selected") {
    const picked = widgetValues.outputAsset;
    if (typeof picked === "string" && picked.length > 0) return picked;
  }
  return entry.outputAsset;
}

function resolveAdapterAcceptedInputs(
  entry: AdapterCatalogEntry,
  widgetValues: Record<string, unknown>,
): string[] {
  if (entry.widgets.some((w) => w.key === "inputAsset")) {
    const picked = widgetValues.inputAsset;
    if (typeof picked === "string" && picked.length > 0) return [picked];
  }
  return [...entry.catalogItem.supportedInputAssets];
}

/**
 * Walk a Workspace and produce the validated inputs `executeGraph` needs to run
 * a user-built or AI-composed graph on mainnet.
 *
 * Enforces:
 * - At least one runnable adapter node
 * - Acyclicity (DAG via Kahn topological sort)
 * - Typed asset compatibility along every executable edge (including through
 *   Split / Amount pass-through nodes) and homogeneous fan-in
 * - Required widgets, min/max numeric bounds, and non-self swaps on ALL nodes
 * - Root Split/Amount nodes rejected (they have no source asset/amount)
 *
 * Pure function — no React, no fetch, no side effects.
 */
export function deriveExecutablePlan(workspace: Workspace): ExecutablePlan {
  const errors: string[] = [];
  const warnings: string[] = [];

  const adapterNodes = workspace.nodes.filter(isAdapterStrategyNode);
  const splitNodes = workspace.nodes.filter(isSplitNode);
  const amountNodes = workspace.nodes.filter(isAmountNode);
  const visualOnlyStrategyNodes = workspace.nodes.filter(
    (n) => n.type === "strategy" && !(n.data as StrategyNodeData).catalogItemId,
  );

  if (visualOnlyStrategyNodes.length > 0) {
    const names = visualOnlyStrategyNodes
      .map((n) => (n.data as StrategyNodeData).title || n.id)
      .join(", ");
    warnings.push(
      `Visual-only node(s) skipped during execution (no mainnet adapter yet): ${names}.`,
    );
  }

  if (adapterNodes.length === 0) {
    errors.push(
      "No runnable strategy nodes on the canvas yet. Drop one from the picker (Jito / BlazeStake / Kamino / Jupiter) or ask the AI to compose a strategy.",
    );
    return { nodes: [], edges: [], errors, warnings };
  }

  const executableIds = new Set<string>([
    ...adapterNodes.map((n) => n.id),
    ...splitNodes.map((n) => n.id),
    ...amountNodes.map((n) => n.id),
  ]);

  const rawExecutableEdges: ExecutableEdge[] = workspace.edges
    .filter((e) => executableIds.has(e.source) && executableIds.has(e.target))
    .map((e) => ({
      source: e.source,
      sourceHandle: e.sourceHandle ?? undefined,
      target: e.target,
    }));

  const targetIds = new Set(rawExecutableEdges.map((e) => e.target));

  const splitExecutables: ExecutableNode[] = splitNodes.map((node) => {
    if (!targetIds.has(node.id)) {
      errors.push(
        `Split node "${node.data.title || node.id}" has no executable upstream node — connect an adapter node into it first.`,
      );
    }
    const splitA = Number.isFinite(node.data.splitA) ? node.data.splitA : 50;
    const splitB = Number.isFinite(node.data.splitB) ? node.data.splitB : 50;
    if (splitA < 0 || splitB < 0 || splitA + splitB <= 0) {
      errors.push(
        `Split node "${node.data.title || node.id}" must have non-negative ratios summing above 0.`,
      );
    }
    return {
      id: node.id,
      kind: "split" as const,
      splitA: Math.max(0, splitA),
      splitB: Math.max(0, splitB),
    };
  });

  const amountExecutables: ExecutableNode[] = amountNodes.map((node) => {
    if (!targetIds.has(node.id)) {
      errors.push(
        `Amount node "${node.data.title || node.id}" has no executable upstream node — connect an adapter node into it first.`,
      );
    }
    if (node.data.amountMode === "fixed") {
      errors.push(
        `Amount node "${node.data.title || node.id}": fixed-amount mode isn't runnable yet. Switch to percent mode, or set a strategy node's amount widget directly.`,
      );
    }
    const rawValue =
      typeof node.data.value === "number" && Number.isFinite(node.data.value)
        ? node.data.value
        : 50;
    if (rawValue <= 0 || rawValue > 100) {
      errors.push(
        `Amount node "${node.data.title || node.id}": percentage must be between 1 and 100.`,
      );
    }
    return {
      id: node.id,
      kind: "amount" as const,
      percentage: rawValue,
    };
  });

  const adapterEntryById = new Map<string, AdapterCatalogEntry>();
  const adapterWidgetsById = new Map<string, Record<string, unknown>>();
  const adapterTitleById = new Map<string, string>();

  const adapterExecutables: ExecutableNode[] = adapterNodes.map((node) => {
    const data = node.data;
    const catalogItemId = data.catalogItemId!;
    const entry = getAdapterCatalogEntry(catalogItemId);
    const widgetValues = data.widgetValues ?? {};

    if (!entry) {
      errors.push(
        `Node "${node.id}" references unknown adapter "${catalogItemId}".`,
      );
      return {
        id: node.id,
        kind: "adapter" as const,
        catalogItemId,
        widgets: widgetValues,
      };
    }

    adapterEntryById.set(node.id, entry);
    adapterWidgetsById.set(node.id, widgetValues);
    adapterTitleById.set(node.id, entry.catalogItem.title);

    const isEntry = !targetIds.has(node.id);

    // Validate required widgets + min/max numeric bounds on ALL adapter nodes.
    for (const widget of entry.widgets) {
      const value = widgetValues[widget.key];
      const skipRequiredAmount = widget.key === "amount" && !isEntry;

      if (widget.required && !skipRequiredAmount) {
        if (value === undefined || value === null || value === "") {
          errors.push(
            `${entry.catalogItem.title}: missing required input "${widget.label}".`,
          );
          continue;
        }
      }

      if (value !== undefined && value !== null && value !== "") {
        if (widget.kind === "number" || widget.kind === "percentage") {
          if (typeof value !== "number" || !Number.isFinite(value)) {
            if (!skipRequiredAmount) {
              errors.push(
                `${entry.catalogItem.title}: "${widget.label}" must be a finite number.`,
              );
            }
          } else {
            if (widget.min !== undefined && value < widget.min) {
              errors.push(
                `${entry.catalogItem.title}: "${widget.label}" must be at least ${widget.min.toString()}.`,
              );
            }
            if (widget.max !== undefined && value > widget.max) {
              errors.push(
                `${entry.catalogItem.title}: "${widget.label}" must be at most ${widget.max.toString()}.`,
              );
            }
          }
        }
        if (
          widget.kind === "asset-selector" &&
          widget.options &&
          (typeof value !== "string" || !widget.options.includes(value))
        ) {
          errors.push(
            `${entry.catalogItem.title}: unsupported asset "${String(value)}" for "${widget.label}".`,
          );
        }
      }
    }

    // Validate swap input/output pair on EVERY swap node (both entry and downstream).
    const inputAssetWidget = widgetValues.inputAsset;
    const outputAssetWidget = widgetValues.outputAsset;
    if (
      typeof inputAssetWidget === "string" &&
      typeof outputAssetWidget === "string" &&
      inputAssetWidget.length > 0 &&
      inputAssetWidget === outputAssetWidget
    ) {
      errors.push(
        `${entry.catalogItem.title}: input and output assets must differ (both are ${inputAssetWidget}).`,
      );
    }

    let sourceAmount: bigint | undefined;
    if (isEntry) {
      const amountValue = widgetValues.amount;
      if (typeof amountValue !== "number" || !Number.isFinite(amountValue)) {
        errors.push(
          `${entry.catalogItem.title}: entry node needs a numeric "amount".`,
        );
      } else {
        const swapAsset =
          typeof inputAssetWidget === "string"
            ? getSwapAsset(inputAssetWidget)
            : undefined;
        const decimals = swapAsset?.decimals ?? entry.inputDecimals;
        const baseUnits = decimalToBaseUnits(amountValue, decimals);
        if (baseUnits === null || baseUnits <= 0n) {
          errors.push(
            `${entry.catalogItem.title}: amount must be greater than zero.`,
          );
        } else if (
          inputAssetWidget !== undefined &&
          inputAssetWidget !== null &&
          inputAssetWidget !== "" &&
          !swapAsset
        ) {
          errors.push(
            `${entry.catalogItem.title}: unsupported input asset "${String(inputAssetWidget)}".`,
          );
        } else {
          sourceAmount = baseUnits;
        }
      }
    }

    return {
      id: node.id,
      kind: "adapter" as const,
      catalogItemId,
      widgets: widgetValues,
      sourceAmount,
    };
  });

  const executableNodes: ExecutableNode[] = [
    ...adapterExecutables,
    ...splitExecutables,
    ...amountExecutables,
  ];

  // Cycle detection before execution starts.
  const topoOrder = topoSort(executableNodes, rawExecutableEdges);
  if (!topoOrder) {
    errors.push(
      "Graph contains a cycle — strategies must be a directed acyclic graph (DAG).",
    );
    return { nodes: executableNodes, edges: rawExecutableEdges, errors, warnings };
  }

  // Propagate canonical output assets in topological order and validate edge
  // compatibility + homogeneous fan-in.
  const outputAssetByNodeId = new Map<string, string>();
  const executableEdges: ExecutableEdge[] = [];

  for (const nodeId of topoOrder) {
    const incoming = rawExecutableEdges.filter((e) => e.target === nodeId);
    const incomingAssets: string[] = [];

    for (const edge of incoming) {
      const srcAsset = outputAssetByNodeId.get(edge.source);
      if (srcAsset) {
        incomingAssets.push(srcAsset);
      }
      executableEdges.push({
        ...edge,
        asset: srcAsset,
      });
    }

    const uniqueIncoming = Array.from(new Set(incomingAssets));
    const entry = adapterEntryById.get(nodeId);
    const title = adapterTitleById.get(nodeId) ?? nodeId;

    if (uniqueIncoming.length > 1) {
      errors.push(
        `${title}: cannot merge different assets (${uniqueIncoming.join(" + ")}) into one input — add a swap first.`,
      );
    }

    if (entry) {
      const widgets = adapterWidgetsById.get(nodeId) ?? {};
      const accepted = resolveAdapterAcceptedInputs(entry, widgets);
      for (const inAsset of uniqueIncoming) {
        if (!accepted.includes(inAsset)) {
          errors.push(
            `Asset mismatch into ${title}: receives ${inAsset}, but accepts ${accepted.join("/")}. Insert a swap to bridge them.`,
          );
        }
      }
      outputAssetByNodeId.set(
        nodeId,
        resolveAdapterOutputAsset(entry, widgets),
      );
    } else if (uniqueIncoming.length === 1) {
      // Split / Amount nodes preserve their incoming canonical asset.
      outputAssetByNodeId.set(nodeId, uniqueIncoming[0]);
    }
  }

  return { nodes: executableNodes, edges: executableEdges, errors, warnings };
}
