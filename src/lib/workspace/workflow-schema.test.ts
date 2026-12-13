import assert from "node:assert/strict";

import { buildComposeGraph } from "@/lib/workspace/compose-graph";
import { deriveExecutablePlan } from "@/lib/workspace/derive-executable-plan";
import { applyMutationsToWorkspace } from "@/lib/workspace/mutations";
import {
  TIDAL_WORKFLOW_VERSION,
  decodeWorkflowFromUrl,
  encodeWorkflowForUrl,
  hydrateWorkflowGraph,
  parseWorkflow,
  serializeWorkspace,
} from "@/lib/workspace/workflow-schema";
import {
  buildTemplateGraph,
  workspaceTemplates,
} from "@/mock-data/workspace/templates";
import { createBuilderWorkspace } from "@/mock-data/workspace/workspace";

let passed = 0;
let failed = 0;

function test(name: string, fn: () => void) {
  try {
    fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error(err);
  }
}

test("serialize -> parse -> hydrate round-trips a split strategy cleanly and strips ephemeral draftState", () => {
  const composed = buildComposeGraph({
    nodes: [
      {
        ref: "swap",
        catalogItemId: "jupiter-swap-sol-usdc",
        widgets: { inputAsset: "SOL", outputAsset: "USDC", amount: 0.5 },
      },
      { ref: "split", catalogItemId: "split", widgets: { splitA: 50, splitB: 50 } },
      { ref: "kamino", catalogItemId: "kamino-usdc-supply" },
      { ref: "juplend", catalogItemId: "jupiter-lend-usdc-supply" },
    ],
    edges: [
      { from: "swap", to: "split" },
      { from: "split", to: "kamino", sourceHandle: "a" },
      { from: "split", to: "juplend", sourceHandle: "b" },
    ],
    summary: "Rate-shop split",
    rationale: "Split USDC",
    riskTier: "Shallows",
  });
  assert.equal(composed.valid, true);

  const blankWs = { ...createBuilderWorkspace(), nodes: [], edges: [] };
  const ws = applyMutationsToWorkspace(blankWs, composed.mutations).workspace;
  const serialized = serializeWorkspace(ws);
  assert.equal(serialized.version, TIDAL_WORKFLOW_VERSION);
  assert.equal(serialized.nodes.length, 4);
  assert.equal(serialized.edges.length, 3);
  assert.ok(serialized.nodes.every((n) => n.data.draftState === undefined));

  const parsed = parseWorkflow(serialized);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  const hydrated = hydrateWorkflowGraph(parsed.workflow);
  assert.equal(hydrated.nodes.length, 4);
  assert.equal(hydrated.edges.length, 3);
  assert.equal(hydrated.edges[1]?.sourceHandle, "a");
  assert.equal(hydrated.edges[2]?.sourceHandle, "b");
});

test("URL base64url encode/decode round-trip works and rejects malformed payloads", () => {
  const composed = buildComposeGraph({
    nodes: [{ ref: "n1", catalogItemId: "sanctum-inf-stake", widgets: { amount: 0.2 } }],
    summary: "INF stake",
    rationale: "Earn INF yield",
    riskTier: "Shallows",
  });
  const blankWs = { ...createBuilderWorkspace(), nodes: [], edges: [] };
  const ws = applyMutationsToWorkspace(blankWs, composed.mutations).workspace;
  const serialized = serializeWorkspace(ws);

  const encoded = encodeWorkflowForUrl(serialized);
  assert.equal(encoded.ok, true);
  if (!encoded.ok) return;

  const decoded = decodeWorkflowFromUrl(encoded.encoded);
  assert.equal(decoded.ok, true);
  if (!decoded.ok) return;
  assert.equal(decoded.workflow.nodes.length, 1);

  assert.equal(decodeWorkflowFromUrl("%%%not-base64%%%").ok, false);
});

test("parseWorkflow rejects missing edge endpoints, duplicate node IDs, and bad versions", () => {
  assert.equal(parseWorkflow({ version: "wrong" }).ok, false);

  const badEdge = parseWorkflow({
    version: TIDAL_WORKFLOW_VERSION,
    nodes: [{ id: "n1", type: "strategy", position: { x: 0, y: 0 }, data: {} }],
    edges: [{ id: "e1", source: "n1", target: "missing" }],
    meta: { name: "Bad", createdAt: new Date().toISOString() },
  });
  assert.equal(badEdge.ok, false);

  const dupNode = parseWorkflow({
    version: TIDAL_WORKFLOW_VERSION,
    nodes: [
      { id: "n1", type: "strategy", position: { x: 0, y: 0 }, data: {} },
      { id: "n1", type: "split", position: { x: 100, y: 0 }, data: {} },
    ],
    edges: [],
    meta: { name: "Dup", createdAt: new Date().toISOString() },
  });
  assert.equal(dupNode.ok, false);
});

test("every live starter template compiles and passes deriveExecutablePlan with zero errors", () => {
  const liveTemplates = workspaceTemplates.filter((t) => Boolean(t.graphSpec));
  assert.ok(liveTemplates.length >= 5, "expected at least 5 live templates");
  for (const template of liveTemplates) {
    const graph = buildTemplateGraph(template);
    assert.ok(graph, `template "${template.id}" failed to compile`);
    const ws = {
      ...createBuilderWorkspace(),
      nodes: graph.nodes,
      edges: graph.edges,
    };
    const plan = deriveExecutablePlan(ws);
    assert.deepEqual(
      plan.errors,
      [],
      `template "${template.id}" had plan errors: ${plan.errors.join("; ")}`,
    );
  }
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
