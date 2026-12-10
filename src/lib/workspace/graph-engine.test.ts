import assert from "node:assert/strict";

import { decimalToBaseUnits } from "@/lib/solana/adapter-catalog";
import { buildComposeStrategy, strategyNodeFromAdapter } from "@/lib/workspace/compose-strategy-template";
import { deriveExecutablePlan } from "@/lib/workspace/derive-executable-plan";
import { executeGraph, type GraphExecutionEvent } from "@/lib/workspace/graph-exec";
import { compoundedReturn, leverageFactor } from "@/lib/workspace/yield-math";
import { createBuilderWorkspace } from "@/mock-data/workspace/workspace";

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error(err);
  }
}

await test("strategyNodeFromAdapter resolves dynamic Jupiter swap input/output assets", () => {
  const node = strategyNodeFromAdapter({
    catalogItemId: "jupiter-swap-sol-usdc",
    position: { x: 0, y: 0 },
    widgetValues: { inputAsset: "USDC", outputAsset: "JitoSOL", amount: 10 },
  });
  assert.equal(node.data.inputAsset, "USDC");
  assert.deepEqual(node.data.acceptedAssets, ["USDC"]);
  assert.equal(node.data.outputs[0]?.asset, "JitoSOL");
});

await test("composeStrategy populates widgetValues for liquid-stake-sol and lend-usdc-kamino", () => {
  const stake = buildComposeStrategy({ intent: "liquid-stake-sol", sourceAmount: "50000000" });
  const stakeNode = stake.mutations[0]?.kind === "add-node" ? stake.mutations[0].node : null;
  assert.ok(stakeNode && stakeNode.type === "strategy");
  assert.equal(stakeNode.data.widgetValues?.amount, 0.05);

  const lend = buildComposeStrategy({ intent: "lend-usdc-kamino", sourceAmount: "2500000" });
  const lendNode = lend.mutations[0]?.kind === "add-node" ? lend.mutations[0].node : null;
  assert.ok(lendNode && lendNode.type === "strategy");
  assert.equal(lendNode.data.widgetValues?.amount, 2.5);
});

await test("deriveExecutablePlan rejects asset mismatch, cycles, downstream self-swap, and widget out-of-bounds", () => {
  const jito = strategyNodeFromAdapter({
    catalogItemId: "jito-sol-stake",
    position: { x: 0, y: 0 },
    widgetValues: { amount: 0.1 },
  });
  const kamino = strategyNodeFromAdapter({
    catalogItemId: "kamino-usdc-supply",
    position: { x: 300, y: 0 },
  });
  const wsMismatch = {
    ...createBuilderWorkspace(),
    nodes: [jito, kamino],
    edges: [{ id: "e1", source: jito.id, target: kamino.id, sourceHandle: "next" }],
  };
  const planMismatch = deriveExecutablePlan(wsMismatch);
  assert.ok(planMismatch.errors.some((e) => e.includes("Asset mismatch")));

  const swapBad = strategyNodeFromAdapter({
    catalogItemId: "jupiter-swap-sol-usdc",
    position: { x: 300, y: 0 },
    widgetValues: { inputAsset: "JitoSOL", outputAsset: "JitoSOL", slippageBps: 900 },
  });
  const wsDownstreamBad = {
    ...createBuilderWorkspace(),
    nodes: [jito, swapBad],
    edges: [{ id: "e1", source: jito.id, target: swapBad.id, sourceHandle: "next" }],
  };
  const planDownstream = deriveExecutablePlan(wsDownstreamBad);
  assert.ok(planDownstream.errors.some((e) => e.includes("must differ")));
  assert.ok(planDownstream.errors.some((e) => e.includes("at most 500")));

  const wsCycle = {
    ...createBuilderWorkspace(),
    nodes: [jito, kamino],
    edges: [
      { id: "e1", source: jito.id, target: kamino.id },
      { id: "e2", source: kamino.id, target: jito.id },
    ],
  };
  assert.ok(deriveExecutablePlan(wsCycle).errors.some((e) => e.includes("cycle")));
});

await test("executeGraph rejects heterogeneous fan-in and clamps negative split ratios", async () => {
  const events: GraphExecutionEvent[] = [];
  for await (const ev of executeGraph({
    nodes: [
      { id: "a", kind: "adapter", catalogItemId: "jito-sol-stake", widgets: {}, sourceAmount: 100n },
      { id: "b", kind: "adapter", catalogItemId: "kamino-usdc-supply", widgets: {}, sourceAmount: 200n },
      { id: "c", kind: "adapter", catalogItemId: "jupiter-swap-sol-usdc", widgets: {} },
    ],
    edges: [
      { source: "a", target: "c", asset: "JitoSOL" },
      { source: "b", target: "c", asset: "kUSDC" },
    ],
    runNode: async ({ inputAmount }) => ({ outputs: new Map([["next", inputAmount]]) }),
  })) {
    events.push(ev);
  }
  assert.ok(
    events.some(
      (e) => e.kind === "node-failed" && e.nodeId === "c" && e.error.includes("incompatible assets"),
    ),
  );

  const splitEvents: GraphExecutionEvent[] = [];
  for await (const ev of executeGraph({
    nodes: [
      { id: "a", kind: "adapter", catalogItemId: "jito-sol-stake", widgets: {}, sourceAmount: 1000n },
      { id: "s", kind: "split", splitA: -20, splitB: 80 },
    ],
    edges: [{ source: "a", target: "s", asset: "JitoSOL" }],
    runNode: async ({ inputAmount }) => ({ outputs: new Map([["next", inputAmount]]) }),
  })) {
    splitEvents.push(ev);
  }
  const splitDone = splitEvents.find((e) => e.kind === "node-succeeded" && e.nodeId === "s");
  assert.ok(splitDone && splitDone.kind === "node-succeeded");
  assert.equal(splitDone.result.outputs.get("a"), 0n);
  assert.equal(splitDone.result.outputs.get("b"), 1000n);
});

await test("decimalToBaseUnits and yield-math compute exact values", () => {
  assert.equal(decimalToBaseUnits(0.29, 9), 290_000_000n);
  assert.equal(decimalToBaseUnits(0, 9), null);
  assert.equal(decimalToBaseUnits(-1, 6), null);
  assert.equal(Number(compoundedReturn(0.05, 1).toFixed(6)), 1.05);
  assert.equal(Number(leverageFactor(Infinity, 0.5).toFixed(6)), 2);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
