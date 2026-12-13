import { z } from "zod";

import { EDGE_STYLE_MAIN } from "@/lib/workspace/compose-strategy-template";
import type {
  Workspace,
  WorkspaceGraphEdge,
  WorkspaceGraphNode,
  WorkspaceNodeKind,
} from "@/mock-data/workspace/types";

export const TIDAL_WORKFLOW_VERSION = "tidal.workflow.v1" as const;
export type TidalWorkflowVersion = typeof TIDAL_WORKFLOW_VERSION;

export const MAX_WORKFLOW_NODES = 100;
export const MAX_WORKFLOW_EDGES = 200;
export const MAX_URL_WORKFLOW_CHARS = 16_000;

const WORKSPACE_NODE_KINDS = [
  "wallet",
  "amount",
  "strategy",
  "split",
  "reward",
  "destination",
] as const satisfies readonly WorkspaceNodeKind[];

const SerializedNodeSchema = z.object({
  id: z.string().min(1).max(128),
  type: z.enum(WORKSPACE_NODE_KINDS),
  position: z.object({
    x: z.number().finite(),
    y: z.number().finite(),
  }),
  data: z.record(z.string(), z.unknown()),
});

const SerializedEdgeSchema = z.object({
  id: z.string().min(1).max(128),
  source: z.string().min(1).max(128),
  target: z.string().min(1).max(128),
  sourceHandle: z.string().max(64).nullable().optional(),
  targetHandle: z.string().max(64).nullable().optional(),
  type: z.string().max(64).optional(),
  animated: z.boolean().optional(),
  style: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
  data: z
    .object({
      asset: z.string().max(64).optional(),
    })
    .optional(),
});

const WorkflowMetaSchema = z.object({
  name: z.string().min(1).max(120),
  createdAt: z.string().min(1).max(64),
  updatedAt: z.string().max(64).optional(),
  author: z.string().max(120).optional(),
  description: z.string().max(500).optional(),
});

export const TidalWorkflowV1Schema = z.object({
  version: z.literal(TIDAL_WORKFLOW_VERSION),
  nodes: z.array(SerializedNodeSchema).max(MAX_WORKFLOW_NODES),
  edges: z.array(SerializedEdgeSchema).max(MAX_WORKFLOW_EDGES),
  meta: WorkflowMetaSchema,
});

export type SerializedNode = z.infer<typeof SerializedNodeSchema>;
export type SerializedEdge = z.infer<typeof SerializedEdgeSchema>;
export type TidalWorkflowV1 = z.infer<typeof TidalWorkflowV1Schema>;

export function serializeWorkspace(workspace: Workspace): TidalWorkflowV1 {
  const now = new Date().toISOString();
  return {
    version: TIDAL_WORKFLOW_VERSION,
    nodes: workspace.nodes.map(serializeNode),
    edges: workspace.edges.map(serializeEdge),
    meta: {
      name: workspace.name.slice(0, 120) || "Untitled workflow",
      createdAt: now,
      updatedAt: now,
      description: workspace.summary?.slice(0, 500),
    },
  };
}

function serializeNode(node: WorkspaceGraphNode): SerializedNode {
  // Strip ephemeral execution/draft metadata so exported workflows always
  // re-import cleanly as ready-to-edit drafts.
  const rawData = { ...(node.data as Record<string, unknown>) };
  delete rawData.draftState;
  delete rawData.activeSnapshot;
  rawData.status = "draft";

  return {
    id: node.id,
    type: (node.type as WorkspaceNodeKind | undefined) ?? node.data.nodeKind,
    position: {
      x: Number.isFinite(node.position.x) ? Math.round(node.position.x) : 0,
      y: Number.isFinite(node.position.y) ? Math.round(node.position.y) : 0,
    },
    data: rawData,
  };
}

function serializeEdge(edge: WorkspaceGraphEdge): SerializedEdge {
  const styleEntries: Record<string, string | number> = {};
  if (edge.style && typeof edge.style === "object") {
    for (const [k, v] of Object.entries(edge.style)) {
      if (typeof v === "string" || typeof v === "number") {
        styleEntries[k] = v;
      }
    }
  }
  return {
    id: edge.id,
    source: edge.source,
    target: edge.target,
    sourceHandle: edge.sourceHandle ?? null,
    targetHandle: edge.targetHandle ?? null,
    ...(edge.type ? { type: edge.type } : {}),
    ...(typeof edge.animated === "boolean" ? { animated: edge.animated } : {}),
    ...(Object.keys(styleEntries).length > 0 ? { style: styleEntries } : {}),
    ...(edge.data?.asset ? { data: { asset: edge.data.asset } } : {}),
  };
}

export type ParseWorkflowResult =
  | { ok: true; workflow: TidalWorkflowV1 }
  | { ok: false; error: string };

export function parseWorkflow(input: unknown): ParseWorkflowResult {
  const parsed = TidalWorkflowV1Schema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue?.path?.length ? `${issue.path.join(".")}: ` : "";
    return {
      ok: false,
      error: `${path}${issue?.message ?? "invalid workflow format"}`,
    };
  }

  const workflow = parsed.data;
  const nodeIds = new Set<string>();
  for (const node of workflow.nodes) {
    if (nodeIds.has(node.id)) {
      return { ok: false, error: `duplicate node id "${node.id}"` };
    }
    nodeIds.add(node.id);
  }

  for (const edge of workflow.edges) {
    if (!nodeIds.has(edge.source)) {
      return {
        ok: false,
        error: `edge "${edge.id}" references missing source node "${edge.source}"`,
      };
    }
    if (!nodeIds.has(edge.target)) {
      return {
        ok: false,
        error: `edge "${edge.id}" references missing target node "${edge.target}"`,
      };
    }
  }

  return { ok: true, workflow };
}

/**
 * Hydrates a validated `TidalWorkflowV1` document into React Flow graph
 * nodes and edges ready to be loaded onto a workspace canvas.
 */
export function hydrateWorkflowGraph(workflow: TidalWorkflowV1): {
  nodes: WorkspaceGraphNode[];
  edges: WorkspaceGraphEdge[];
} {
  const nodes: WorkspaceGraphNode[] = workflow.nodes.map((n) => {
    const cleanData: Record<string, unknown> = {
      ...n.data,
      nodeKind: n.type,
      status: "draft",
    };
    delete cleanData.draftState;
    delete cleanData.activeSnapshot;
    return {
      id: n.id,
      type: n.type,
      position: { x: n.position.x, y: n.position.y },
      data: cleanData,
    } as WorkspaceGraphNode;
  });

  const edges: WorkspaceGraphEdge[] = workflow.edges.map((e) => ({
    id: e.id,
    source: e.source,
    target: e.target,
    sourceHandle: e.sourceHandle ?? "next",
    targetHandle: e.targetHandle ?? undefined,
    type: e.type ?? "smoothstep",
    animated: e.animated ?? true,
    style: e.style ?? EDGE_STYLE_MAIN,
    data: e.data?.asset ? { asset: e.data.asset } : undefined,
  }));

  return { nodes, edges };
}

// ---------------------------------------------------------------------------
// URL-safe base64url encoding / decoding for shareable links (`?workflow=...`)
// ---------------------------------------------------------------------------

function utf8ToBase64Url(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  const base64 =
    typeof btoa === "function"
      ? btoa(binary)
      : Buffer.from(bytes).toString("base64");
  return base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToUtf8(encoded: string): string {
  const normalized = encoded.replace(/-/g, "+").replace(/_/g, "/");
  const pad = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
  const base64 = normalized + pad;
  if (typeof atob === "function") {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  }
  return Buffer.from(base64, "base64").toString("utf8");
}

export type EncodeWorkflowUrlResult =
  | { ok: true; encoded: string }
  | { ok: false; error: string };

export function encodeWorkflowForUrl(
  workflow: TidalWorkflowV1,
): EncodeWorkflowUrlResult {
  const json = JSON.stringify(workflow);
  const encoded = utf8ToBase64Url(json);
  if (encoded.length > MAX_URL_WORKFLOW_CHARS) {
    return {
      ok: false,
      error: `Workflow is too large for a URL (${encoded.length} chars > ${MAX_URL_WORKFLOW_CHARS}). Export as JSON instead.`,
    };
  }
  return { ok: true, encoded };
}

export function decodeWorkflowFromUrl(encoded: string): ParseWorkflowResult {
  if (!encoded || encoded.length > MAX_URL_WORKFLOW_CHARS) {
    return { ok: false, error: "Invalid or oversized workflow URL payload" };
  }
  try {
    const json = base64UrlToUtf8(encoded.trim());
    const raw: unknown = JSON.parse(json);
    return parseWorkflow(raw);
  } catch {
    return { ok: false, error: "Could not decode workflow link" };
  }
}
