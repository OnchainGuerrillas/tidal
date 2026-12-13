// Real strategy composition (Workstream #7 + Sprint 2 Split/Amount support).
//
// Lets the AI synthesize arbitrary multi-node DAG strategies — including
// protocol adapters AND compute routing nodes (`split` and `amount`) — while
// enforcing strict asset compatibility, acyclicity, and non-double-spend fan-out.

import {
  ADAPTER_CATALOG_ENTRIES,
  getAdapterCatalogEntry,
  getSwapAsset,
  decimalToBaseUnits,
  type AdapterCatalogEntry,
} from "@/lib/solana/adapter-catalog";
import {
  EDGE_STYLE_MAIN,
  newId,
  serializeExecutableNode,
  strategyNodeFromAdapter,
  type SerializableExecutableNode,
} from "@/lib/workspace/compose-strategy-template";
import type {
  ExecutableEdge,
  ExecutableNode,
} from "@/lib/workspace/graph-exec";
import type { GraphMutation } from "@/lib/workspace/mutations";
import type {
  AmountNodeType,
  SplitNodeType,
  WorkspaceGraphEdge,
  WorkspaceGraphNode,
} from "@/mock-data/workspace/types";

const SWAP_INPUT_KEY = "inputAsset";
const SWAP_OUTPUT_KEY = "outputAsset";
const AMOUNT_KEY = "amount";

export const SPLIT_CATALOG_ID = "split";
export const AMOUNT_CATALOG_ID = "amount";

// ---------------------------------------------------------------------------
// Agent-facing manifest
// ---------------------------------------------------------------------------

export type AdapterManifestWidget = {
  key: string;
  label: string;
  required: boolean;
  options?: string[];
  default?: unknown;
};

export type AdapterManifestEntry = {
  catalogItemId: string;
  title: string;
  protocol: string;
  riskTier: string;
  inputAssets: string[];
  outputAsset: string;
  description: string;
  widgets: AdapterManifestWidget[];
};

function manifestOutputAsset(entry: AdapterCatalogEntry): string {
  return entry.outputAsset === "selected"
    ? "(set via outputAsset widget)"
    : entry.outputAsset;
}

export function getAdapterManifest(): AdapterManifestEntry[] {
  return ADAPTER_CATALOG_ENTRIES.map((entry) => ({
    catalogItemId: entry.catalogItem.id,
    title: entry.catalogItem.title,
    protocol: entry.catalogItem.protocolLabel ?? entry.catalogItem.title,
    riskTier: entry.riskTier,
    inputAssets: [...entry.catalogItem.supportedInputAssets],
    outputAsset: manifestOutputAsset(entry),
    description: entry.catalogItem.description,
    widgets: entry.widgets.map((w) => ({
      key: w.key,
      label: w.label,
      required: w.required ?? false,
      ...(w.options ? { options: [...w.options] } : {}),
      ...(w.default !== undefined ? { default: w.default } : {}),
    })),
  }));
}

export function formatManifestForPrompt(): string {
  const adapterLines = getAdapterManifest().map((m) => {
    const widgetList = m.widgets
      .map((w) => {
        const opts = w.options ? `=${w.options.join("|")}` : "";
        return `${w.key}${opts}${w.required ? "*" : ""}`;
      })
      .join(", ");
    return `- ${m.catalogItemId} | ${m.protocol} (${m.riskTier}) | in: ${m.inputAssets.join("/")} -> out: ${m.outputAsset} | widgets: ${widgetList}\n    ${m.description}`;
  });

  const computeLines = [
    `- split | Routing (compute) | in: any upstream asset -> out: same asset on handle "a" (splitA%) and handle "b" (splitB%) | widgets: splitA*, splitB*\n    Branch a single upstream output across two downstream paths without double-spending. Set edge sourceHandle to "a" or "b".`,
    `- amount | Routing (compute) | in: any upstream asset -> out: same asset (percentage%) | widgets: percentage*\n    Scale an upstream output by a percentage (1-100) before routing downstream.`,
  ];

  return [...adapterLines, ...computeLines].join("\n");
}

// ---------------------------------------------------------------------------
// Graph spec (what the agent emits)
// ---------------------------------------------------------------------------

export type GraphSpecNode = {
  ref: string;
  catalogItemId: string;
  widgets?: Record<string, unknown>;
};

export type GraphSpecEdge = {
  from: string;
  to: string;
  sourceHandle?: "a" | "b" | "next";
};

export type GraphSpec = {
  nodes: GraphSpecNode[];
  edges?: GraphSpecEdge[];
  summary: string;
  rationale: string;
  riskTier: string;
  protocols?: string[];
};

export type ComposeGraphOutput = {
  valid: boolean;
  summary: string;
  protocols: string[];
  rationale: string;
  riskTier: string;
  mutations: GraphMutation[];
  executable: {
    nodes: SerializableExecutableNode[];
    edges: ExecutableEdge[];
  };
  warnings: string[];
  errors: string[];
};

// ---------------------------------------------------------------------------
// Asset / amount resolution
// ---------------------------------------------------------------------------

function hasWidget(entry: AdapterCatalogEntry, key: string): boolean {
  return entry.widgets.some((w) => w.key === key);
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function resolveOutputAsset(
  entry: AdapterCatalogEntry,
  widgets: Record<string, unknown>,
): string {
  if (hasWidget(entry, SWAP_OUTPUT_KEY)) {
    const picked = asString(widgets[SWAP_OUTPUT_KEY]);
    if (picked) return picked;
  }
  return entry.outputAsset;
}

function resolveAcceptedInputs(
  entry: AdapterCatalogEntry,
  widgets: Record<string, unknown>,
): string[] {
  if (hasWidget(entry, SWAP_INPUT_KEY)) {
    const picked = asString(widgets[SWAP_INPUT_KEY]);
    if (picked) return [picked];
  }
  return [...entry.catalogItem.supportedInputAssets];
}

function resolveInputDecimals(
  entry: AdapterCatalogEntry,
  widgets: Record<string, unknown>,
): number {
  if (hasWidget(entry, SWAP_INPUT_KEY)) {
    const picked = asString(widgets[SWAP_INPUT_KEY]);
    if (picked) {
      const asset = getSwapAsset(picked);
      if (asset) return asset.decimals;
    }
  }
  return entry.inputDecimals;
}

function resolveInputSymbol(
  entry: AdapterCatalogEntry,
  widgets: Record<string, unknown>,
): string {
  if (hasWidget(entry, SWAP_INPUT_KEY)) {
    const picked = asString(widgets[SWAP_INPUT_KEY]);
    if (picked) return picked;
  }
  return entry.catalogItem.supportedInputAssets[0] ?? "tokens";
}

function formatAmount(value: number): string {
  return Number.parseFloat(value.toFixed(6)).toString();
}

function uniqueInOrder(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of values) {
    if (!seen.has(v)) {
      seen.add(v);
      out.push(v);
    }
  }
  return out;
}

function isComputeCatalogId(id: string): boolean {
  return id === SPLIT_CATALOG_ID || id === AMOUNT_CATALOG_ID;
}

function buildSplitCanvasNode(params: {
  position: { x: number; y: number };
  asset: string;
  splitA: number;
  splitB: number;
}): SplitNodeType {
  return {
    id: newId("split"),
    type: "split",
    position: params.position,
    data: {
      nodeKind: "split",
      title: `${params.asset} split`,
      summary: `Split ${params.asset} ${params.splitA}% / ${params.splitB}% across two downstream paths.`,
      status: "draft",
      acceptedAssets: [params.asset],
      outputs: [
        {
          id: "a",
          label: "Path A",
          asset: params.asset,
          kind: "primary",
          compatibleNodeTypes: ["amount", "strategy", "split", "destination"],
          amountLabel: `${params.splitA}% ${params.asset}`,
        },
        {
          id: "b",
          label: "Path B",
          asset: params.asset,
          kind: "primary",
          compatibleNodeTypes: ["amount", "strategy", "split", "destination"],
          amountLabel: `${params.splitB}% ${params.asset}`,
        },
      ],
      holdingsLabel: `${params.splitA}% / ${params.splitB}% ${params.asset}`,
      draftState: { hasChanges: true, changedFields: ["composed-by-ai"] },
      splitA: params.splitA,
      splitB: params.splitB,
      asset: params.asset,
    },
  };
}

function buildAmountCanvasNode(params: {
  position: { x: number; y: number };
  asset: string;
  percentage: number;
}): AmountNodeType {
  return {
    id: newId("amount"),
    type: "amount",
    position: params.position,
    data: {
      nodeKind: "amount",
      title: `${params.asset} amount`,
      summary: `Route ${params.percentage}% of incoming ${params.asset} downstream.`,
      status: "draft",
      acceptedAssets: [params.asset],
      outputs: [
        {
          id: "next",
          label: "Selected amount",
          asset: params.asset,
          kind: "primary",
          compatibleNodeTypes: ["strategy", "split", "destination"],
          amountLabel: `${params.percentage}% ${params.asset}`,
        },
      ],
      holdingsLabel: `${params.percentage}% ${params.asset}`,
      draftState: { hasChanges: true, changedFields: ["composed-by-ai"] },
      sourceAsset: params.asset,
      amountLabel: `${params.percentage}% ${params.asset}`,
      amountMode: "percent",
      value: params.percentage,
      maxAmountLabel: `100% ${params.asset}`,
    },
  };
}

// ---------------------------------------------------------------------------
// Builder
// ---------------------------------------------------------------------------

export function buildComposeGraph(spec: GraphSpec): ComposeGraphOutput {
  const errors: string[] = [];
  const warnings: string[] = [];
  const rawEdges = spec.edges ?? [];

  const fail = (): ComposeGraphOutput => ({
    valid: false,
    summary: spec.summary ?? "",
    protocols: spec.protocols ?? [],
    rationale: spec.rationale ?? "",
    riskTier: spec.riskTier ?? "",
    mutations: [],
    executable: { nodes: [], edges: [] },
    warnings,
    errors,
  });

  if (!spec.nodes || spec.nodes.length === 0) {
    errors.push("graph has no nodes");
    return fail();
  }

  // 1. Unique refs & node index.
  const refSeen = new Set<string>();
  const nodeByRef = new Map<string, GraphSpecNode>();
  for (const n of spec.nodes) {
    if (refSeen.has(n.ref)) errors.push(`duplicate node ref "${n.ref}"`);
    refSeen.add(n.ref);
    nodeByRef.set(n.ref, n);
  }

  // 2. Resolve catalog entries (adapters + split/amount compute nodes).
  const entryByRef = new Map<string, AdapterCatalogEntry>();
  for (const n of spec.nodes) {
    if (isComputeCatalogId(n.catalogItemId)) continue;
    const entry = getAdapterCatalogEntry(n.catalogItemId);
    if (!entry) {
      errors.push(
        `unknown catalogItemId "${n.catalogItemId}" on node "${n.ref}"`,
      );
      continue;
    }
    entryByRef.set(n.ref, entry);
  }

  // 3. Edges must reference known refs.
  for (const e of rawEdges) {
    if (!refSeen.has(e.from)) {
      errors.push(`edge references unknown source ref "${e.from}"`);
    }
    if (!refSeen.has(e.to)) {
      errors.push(`edge references unknown target ref "${e.to}"`);
    }
  }

  if (errors.length > 0) return fail();

  // 4. Topological order + depth via Kahn's algorithm (cycle check).
  const indegree = new Map<string, number>();
  const adjacency = new Map<string, string[]>();
  const depth = new Map<string, number>();
  for (const n of spec.nodes) {
    indegree.set(n.ref, 0);
    adjacency.set(n.ref, []);
    depth.set(n.ref, 0);
  }
  for (const e of rawEdges) {
    adjacency.get(e.from)?.push(e.to);
    indegree.set(e.to, (indegree.get(e.to) ?? 0) + 1);
  }
  const queue = spec.nodes
    .filter((n) => (indegree.get(n.ref) ?? 0) === 0)
    .map((n) => n.ref);
  const topo: string[] = [];
  while (queue.length > 0) {
    const ref = queue.shift() as string;
    topo.push(ref);
    for (const next of adjacency.get(ref) ?? []) {
      depth.set(next, Math.max(depth.get(next) ?? 0, (depth.get(ref) ?? 0) + 1));
      indegree.set(next, (indegree.get(next) ?? 0) - 1);
      if ((indegree.get(next) ?? 0) === 0) queue.push(next);
    }
  }
  if (topo.length !== spec.nodes.length) {
    errors.push(
      "graph contains a cycle — strategies must be a DAG (the runner executes nodes in dependency order)",
    );
    return fail();
  }

  // 5. Assign default split handles & enforce non-double-spend fan-out.
  const outgoingCountByRef = new Map<string, number>();
  const splitAssignCount = new Map<string, number>();
  const normalizedEdges: Array<GraphSpecEdge & { resolvedHandle: string }> =
    rawEdges.map((e) => {
      outgoingCountByRef.set(e.from, (outgoingCountByRef.get(e.from) ?? 0) + 1);
      const srcNode = nodeByRef.get(e.from)!;
      if (srcNode.catalogItemId === SPLIT_CATALOG_ID) {
        const idx = splitAssignCount.get(e.from) ?? 0;
        splitAssignCount.set(e.from, idx + 1);
        const handle =
          e.sourceHandle === "a" || e.sourceHandle === "b"
            ? e.sourceHandle
            : idx === 0
              ? "a"
              : "b";
        return { ...e, resolvedHandle: handle };
      }
      return { ...e, resolvedHandle: "next" };
    });

  for (const [ref, count] of outgoingCountByRef) {
    const srcNode = nodeByRef.get(ref)!;
    if (srcNode.catalogItemId !== SPLIT_CATALOG_ID && count > 1) {
      errors.push(
        `node "${ref}" fans out to ${count} targets without a split node — insert a "split" node to divide the output without double-spending`,
      );
    }
    if (srcNode.catalogItemId === SPLIT_CATALOG_ID && count > 2) {
      errors.push(
        `split node "${ref}" supports at most 2 outgoing branches ("a" and "b"), got ${count}`,
      );
    }
  }

  // 6. Topological asset propagation & strict compatibility + widget checks.
  const outputAssetByRef = new Map<string, string>();
  const incomingRefsByRef = new Map<string, string[]>();
  for (const e of normalizedEdges) {
    const list = incomingRefsByRef.get(e.to) ?? [];
    list.push(e.from);
    incomingRefsByRef.set(e.to, list);
  }

  for (const ref of topo) {
    const n = nodeByRef.get(ref)!;
    const widgets = n.widgets ?? {};
    const incoming = incomingRefsByRef.get(ref) ?? [];
    const incomingAssets = incoming
      .map((src) => outputAssetByRef.get(src))
      .filter((a): a is string => Boolean(a));
    const uniqueIncoming = Array.from(new Set(incomingAssets));

    if (uniqueIncoming.length > 1) {
      errors.push(
        `node "${ref}" merges incompatible incoming assets (${uniqueIncoming.join(" + ")}) — add a swap first`,
      );
    }

    if (n.catalogItemId === SPLIT_CATALOG_ID) {
      if (incoming.length === 0) {
        errors.push(
          `split node "${ref}" must have an upstream adapter node feeding it (cannot be a root node)`,
        );
      }
      const splitA = typeof widgets.splitA === "number" ? widgets.splitA : 50;
      const splitB = typeof widgets.splitB === "number" ? widgets.splitB : 50;
      if (
        !Number.isFinite(splitA) ||
        !Number.isFinite(splitB) ||
        splitA < 0 ||
        splitB < 0 ||
        splitA + splitB <= 0
      ) {
        errors.push(`split node "${ref}" must have positive splitA/splitB ratios`);
      }
      if (uniqueIncoming[0]) {
        outputAssetByRef.set(ref, uniqueIncoming[0]);
      }
      continue;
    }

    if (n.catalogItemId === AMOUNT_CATALOG_ID) {
      if (incoming.length === 0) {
        errors.push(
          `amount node "${ref}" must have an upstream node feeding it (cannot be a root node)`,
        );
      }
      const pct = typeof widgets.percentage === "number" ? widgets.percentage : 50;
      if (!Number.isFinite(pct) || pct <= 0 || pct > 100) {
        errors.push(`amount node "${ref}" percentage must be between 1 and 100`);
      }
      if (uniqueIncoming[0]) {
        outputAssetByRef.set(ref, uniqueIncoming[0]);
      }
      continue;
    }

    const entry = entryByRef.get(ref)!;
    const inAsset = asString(widgets[SWAP_INPUT_KEY]);
    const outAsset = asString(widgets[SWAP_OUTPUT_KEY]);
    if (inAsset && outAsset && inAsset === outAsset) {
      errors.push(
        `node ${ref}: swap inputAsset and outputAsset must differ (both are ${inAsset})`,
      );
    }

    const accepted = resolveAcceptedInputs(entry, widgets);
    for (const srcRef of incoming) {
      const out = outputAssetByRef.get(srcRef);
      if (out && !accepted.includes(out)) {
        const srcEntry = entryByRef.get(srcRef);
        const srcLabel = srcEntry?.catalogItem.title ?? srcRef;
        errors.push(
          `edge ${srcRef}->${ref}: ${srcLabel} outputs ${out} but ${entry.catalogItem.title} accepts ${accepted.join("/")} — insert a swap or fix the wiring`,
        );
      }
    }

    outputAssetByRef.set(ref, resolveOutputAsset(entry, widgets));
  }

  if (errors.length > 0) return fail();

  // 7. Layout left-to-right by topological depth.
  const byDepth = new Map<number, string[]>();
  for (const n of spec.nodes) {
    const d = depth.get(n.ref) ?? 0;
    const bucket = byDepth.get(d);
    if (bucket) bucket.push(n.ref);
    else byDepth.set(d, [n.ref]);
  }
  const positionByRef = new Map<string, { x: number; y: number }>();
  const X0 = 200;
  const X_GAP = 360;
  const Y0 = 200;
  const Y_GAP = 220;
  for (const [d, refs] of byDepth) {
    refs.forEach((ref, i) => {
      positionByRef.set(ref, { x: X0 + d * X_GAP, y: Y0 + i * Y_GAP });
    });
  }

  // 8. Synthesize canvas + executable nodes.
  const hasIncoming = new Set(normalizedEdges.map((e) => e.to));
  const idByRef = new Map<string, string>();
  const canvasNodes: WorkspaceGraphNode[] = [];
  const executableNodes: ExecutableNode[] = [];

  for (const n of spec.nodes) {
    const widgets = n.widgets ?? {};
    const position = positionByRef.get(n.ref) ?? { x: X0, y: Y0 };

    if (n.catalogItemId === SPLIT_CATALOG_ID) {
      const splitA = typeof widgets.splitA === "number" ? Math.round(widgets.splitA) : 50;
      const splitB = typeof widgets.splitB === "number" ? Math.round(widgets.splitB) : 50;
      const asset = outputAssetByRef.get(n.ref) ?? "SOL";
      const node = buildSplitCanvasNode({ position, asset, splitA, splitB });
      idByRef.set(n.ref, node.id);
      canvasNodes.push(node);
      executableNodes.push({ id: node.id, kind: "split", splitA, splitB });
      continue;
    }

    if (n.catalogItemId === AMOUNT_CATALOG_ID) {
      const percentage =
        typeof widgets.percentage === "number" ? Math.round(widgets.percentage) : 50;
      const asset = outputAssetByRef.get(n.ref) ?? "SOL";
      const node = buildAmountCanvasNode({ position, asset, percentage });
      idByRef.set(n.ref, node.id);
      canvasNodes.push(node);
      executableNodes.push({ id: node.id, kind: "amount", percentage });
      continue;
    }

    const entry = entryByRef.get(n.ref)!;
    const isEntry = !hasIncoming.has(n.ref);

    let sourceAmount: bigint | undefined;
    let sourceAmountLabel: string | undefined;
    if (isEntry) {
      const amount = widgets[AMOUNT_KEY];
      if (typeof amount !== "number") {
        warnings.push(
          `entry node ${n.ref} (${entry.catalogItem.title}) has no numeric amount — the user must fill it before running`,
        );
      } else {
        const base = decimalToBaseUnits(
          amount,
          resolveInputDecimals(entry, widgets),
        );
        if (base === null) {
          warnings.push(
            `entry node ${n.ref}: invalid amount ${String(amount)}`,
          );
        } else {
          sourceAmount = base;
          sourceAmountLabel = `${formatAmount(amount)} ${resolveInputSymbol(entry, widgets)}`;
        }
      }
    }

    const node = strategyNodeFromAdapter({
      catalogItemId: n.catalogItemId,
      position,
      sourceAmountLabel,
      widgetValues: widgets,
    });
    idByRef.set(n.ref, node.id);
    canvasNodes.push(node);
    executableNodes.push({
      id: node.id,
      kind: "adapter",
      catalogItemId: n.catalogItemId,
      widgets,
      ...(sourceAmount !== undefined ? { sourceAmount } : {}),
    });
  }

  // 9. Synthesize edges (canvas + executable).
  const canvasEdges: WorkspaceGraphEdge[] = [];
  const executableEdges: ExecutableEdge[] = [];
  for (const e of normalizedEdges) {
    const sourceId = idByRef.get(e.from) as string;
    const targetId = idByRef.get(e.to) as string;
    const asset = outputAssetByRef.get(e.from) ?? "SOL";
    const srcNode = nodeByRef.get(e.from)!;
    let label = asset;
    if (srcNode.catalogItemId === SPLIT_CATALOG_ID) {
      const w = srcNode.widgets ?? {};
      const pct =
        e.resolvedHandle === "a"
          ? typeof w.splitA === "number"
            ? w.splitA
            : 50
          : typeof w.splitB === "number"
            ? w.splitB
            : 50;
      label = `${pct}% ${asset}`;
    }

    canvasEdges.push({
      id: `e-${sourceId}-${e.resolvedHandle}-${targetId}`,
      source: sourceId,
      sourceHandle: e.resolvedHandle,
      target: targetId,
      type: "asset",
      data: { asset: label },
      style: EDGE_STYLE_MAIN,
      animated: true,
    });
    executableEdges.push({
      source: sourceId,
      sourceHandle: e.resolvedHandle,
      target: targetId,
      asset,
    });
  }

  const protocols = uniqueInOrder(
    topo
      .map((ref) => entryByRef.get(ref))
      .filter((e): e is AdapterCatalogEntry => Boolean(e))
      .map((e) => e.catalogItem.protocolLabel ?? e.catalogItem.title),
  );

  const mutations: GraphMutation[] = [
    ...canvasNodes.map((node) => ({ kind: "add-node" as const, node })),
    ...canvasEdges.map((edge) => ({ kind: "add-edge" as const, edge })),
  ];

  return {
    valid: true,
    summary: spec.summary,
    protocols,
    rationale: spec.rationale,
    riskTier: spec.riskTier,
    mutations,
    executable: {
      nodes: executableNodes.map(serializeExecutableNode),
      edges: executableEdges,
    },
    warnings,
    errors,
  };
}
