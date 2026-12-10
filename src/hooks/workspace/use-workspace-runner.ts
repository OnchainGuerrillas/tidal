"use client";

import { useCallback, useMemo, useState } from "react";

import { useRecordRun, type RunStatus } from "@/hooks/use-record-run";
import { useTidalWallets } from "@/hooks/use-tidal-wallets";
import { useAdapterNodeRunner } from "@/hooks/workspace/use-adapter-node-runner";
import {
  deriveExecutablePlan,
  type ExecutablePlan,
} from "@/lib/workspace/derive-executable-plan";
import {
  executeGraph,
  type GraphExecutionEvent,
} from "@/lib/workspace/graph-exec";
import { useChainStateSignal } from "@/providers/chain-state-signal-provider";
import { useRunStatus } from "@/providers/run-status-provider";
import { useWorkspace } from "@/providers/workspace-provider";

export type WorkspaceRunState =
  | { kind: "idle" }
  | { kind: "errors"; errors: string[] }
  | { kind: "running"; events: GraphExecutionEvent[] }
  | { kind: "done"; events: GraphExecutionEvent[]; failed: boolean };

function summarizeRun(
  events: GraphExecutionEvent[],
  failed: boolean,
): { status: RunStatus; txSignatures: string[]; failureNodeId: string | null } {
  const txSignatures: string[] = [];
  let failureNodeId: string | null = null;
  let succeededCount = 0;

  for (const event of events) {
    if (event.kind === "node-succeeded") {
      succeededCount += 1;
      if (event.result.txSignatures && event.result.txSignatures.length > 0) {
        txSignatures.push(...event.result.txSignatures);
      } else if (event.result.txSignature) {
        txSignatures.push(event.result.txSignature);
      }
    } else if (event.kind === "node-failed" && !failureNodeId) {
      failureNodeId = event.nodeId;
    }
  }

  let status: RunStatus;
  if (!failed) {
    status = "success";
  } else if (succeededCount > 0) {
    status = "partial";
  } else {
    status = "failed";
  }

  return { status, txSignatures, failureNodeId };
}

/**
 * Single source-of-truth execution hook shared by CanvasRunPanel and
 * StrategyComposeMessage. Always derives the executable plan from the live
 * canvas (`workspace`), enforces a global active-run lock via RunStatusProvider,
 * supports AbortController cancellation, and records all multi-tx signatures.
 */
export function useWorkspaceRunner() {
  const { workspace, resolveDbWorkspaceId, resolveGraphVersion } = useWorkspace();
  const { wallets } = useTidalWallets();
  const runNode = useAdapterNodeRunner();
  const { bumpSignal } = useChainStateSignal();
  const {
    isAnyRunActive,
    runningWorkspaceId,
    beginRun,
    cancelActiveRun,
    endRun,
    applyEvent,
  } = useRunStatus();
  const { recordRun } = useRecordRun();

  const [state, setState] = useState<WorkspaceRunState>({ kind: "idle" });
  const hasWallet = wallets.length > 0;
  const walletAddress = wallets[0]?.address ?? null;

  const planPreview: ExecutablePlan = useMemo(
    () => deriveExecutablePlan(workspace),
    [workspace],
  );

  const executeLiveCanvas = useCallback(async () => {
    const plan = deriveExecutablePlan(workspace);
    if (plan.errors.length > 0) {
      setState({ kind: "errors", errors: plan.errors });
      return;
    }

    const controller = beginRun(workspace.id);
    if (!controller) {
      setState({
        kind: "errors",
        errors: ["Another graph execution is already in progress."],
      });
      return;
    }

    setState({ kind: "running", events: [] });
    const events: GraphExecutionEvent[] = [];
    let failed = false;
    const startedAt = new Date();
    const workspaceIdAtStart = workspace.id;

    try {
      for await (const event of executeGraph({
        nodes: plan.nodes,
        edges: plan.edges,
        runNode,
        signal: controller.signal,
      })) {
        events.push(event);
        applyEvent(event, workspaceIdAtStart);
        if (
          event.kind === "node-failed" ||
          event.kind === "graph-failed" ||
          event.kind === "graph-cancelled"
        ) {
          failed = true;
        }
        setState({ kind: "running", events: [...events] });
      }
    } finally {
      endRun(workspaceIdAtStart);
      setState({ kind: "done", events: [...events], failed });
      bumpSignal();

      const dbWorkspaceId = resolveDbWorkspaceId(workspaceIdAtStart);
      const signerAddress = wallets[0]?.address;
      if (dbWorkspaceId && signerAddress) {
        const summary = summarizeRun(events, failed);
        void recordRun({
          workspaceId: dbWorkspaceId,
          graphVersion: resolveGraphVersion(workspaceIdAtStart) ?? 0,
          walletAddress: signerAddress,
          status: summary.status,
          txSignatures: summary.txSignatures,
          events,
          failureNodeId: summary.failureNodeId,
          startedAt,
          completedAt: new Date(),
        });
      }
    }
  }, [
    workspace,
    beginRun,
    runNode,
    applyEvent,
    endRun,
    bumpSignal,
    resolveDbWorkspaceId,
    resolveGraphVersion,
    wallets,
    recordRun,
  ]);

  const dismiss = useCallback(() => {
    setState({ kind: "idle" });
  }, []);

  return {
    state,
    planPreview,
    hasWallet,
    walletAddress,
    isRunning: state.kind === "running" || runningWorkspaceId === workspace.id,
    isAnyRunActive,
    executeLiveCanvas,
    cancelRun: cancelActiveRun,
    dismiss,
  };
}
