"use client";

import { useState } from "react";
import { Play, Stop, X } from "@phosphor-icons/react";

import { FlightCheckSheet } from "@/components/workspace/flight-check-sheet";
import {
  useWorkspaceRunner,
  type WorkspaceRunState,
} from "@/hooks/workspace/use-workspace-runner";
import { cn } from "@/lib/utils";
import type { GraphExecutionEvent } from "@/lib/workspace/graph-exec";

/**
 * Floating canvas-side Run controls backed by the unified live-canvas runner
 * and the Pre-Sign Flight Check Sheet. Supports cancellation via AbortSignal.
 */
export function CanvasRunPanel() {
  const {
    state,
    planPreview,
    hasWallet,
    walletAddress,
    isRunning,
    isAnyRunActive,
    executeLiveCanvas,
    cancelRun,
    dismiss,
  } = useWorkspaceRunner();
  const [flightCheckOpen, setFlightCheckOpen] = useState(false);

  const adapterStepCount = planPreview.nodes.filter(
    (n) => n.kind === "adapter",
  ).length;

  return (
    <div className="absolute right-4 top-20 z-10 flex flex-col items-end gap-2">
      <div className="flex items-center gap-1.5">
        {isRunning && (
          <button
            type="button"
            onClick={cancelRun}
            className="flex items-center gap-1.5 rounded-md border border-red-500/40 bg-red-500/10 px-2.5 py-1.5 text-[12px] font-medium text-red-300 transition-colors hover:bg-red-500/20"
          >
            <Stop weight="fill" className="h-3 w-3" />
            Cancel
          </button>
        )}
        <button
          type="button"
          onClick={() => setFlightCheckOpen(true)}
          disabled={isAnyRunActive || !hasWallet}
          title={
            !hasWallet
              ? "Connect a wallet to run"
              : "Review pre-sign flight check and run on mainnet"
          }
          className={cn(
            "flex items-center gap-2 rounded-md border border-tidal-border bg-tidal-card px-3 py-1.5 text-[12px] font-medium text-foreground shadow-sm transition-colors",
            "hover:bg-tidal-sidebar-active",
            "disabled:cursor-not-allowed disabled:opacity-50",
          )}
        >
          <Play weight="fill" className="h-3 w-3 text-tidal-accent" />
          {isRunning
            ? "Running…"
            : adapterStepCount > 0
              ? `Review & Run (${adapterStepCount.toString()} step${adapterStepCount === 1 ? "" : "s"})`
              : "Review & Run"}
        </button>
      </div>

      {state.kind !== "idle" && (
        <RunPanel state={state} onDismiss={dismiss} />
      )}

      <FlightCheckSheet
        open={flightCheckOpen}
        onOpenChange={setFlightCheckOpen}
        plan={planPreview}
        walletAddress={walletAddress}
        isRunning={isAnyRunActive}
        onConfirmExecute={() => void executeLiveCanvas()}
      />
    </div>
  );
}

function RunPanel({
  state,
  onDismiss,
}: {
  state: Exclude<WorkspaceRunState, { kind: "idle" }>;
  onDismiss: () => void;
}) {
  return (
    <div className="w-[320px] rounded-lg border border-tidal-border bg-tidal-card p-3 shadow-lg">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="tidal-text-eyebrow">
          {state.kind === "errors"
            ? "Cannot run"
            : state.kind === "running"
              ? "Running on mainnet"
              : state.failed
                ? "Run finished with errors"
                : "Run completed"}
        </span>
        {state.kind !== "running" && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss"
            className="text-tidal-muted hover:text-foreground"
          >
            <X weight="bold" className="h-3 w-3" />
          </button>
        )}
      </div>

      {state.kind === "errors" ? (
        <ul className="flex flex-col gap-1 text-[11px] text-amber-300">
          {state.errors.map((err, i) => (
            <li key={i}>• {err}</li>
          ))}
        </ul>
      ) : (
        <ul className="flex flex-col gap-1 text-[11px]">
          {state.events.map((event, i) => (
            <li key={i} className={eventColor(event)}>
              {renderEvent(event)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function eventColor(event: GraphExecutionEvent): string {
  switch (event.kind) {
    case "node-succeeded":
    case "graph-completed":
      return "text-emerald-400";
    case "node-failed":
    case "graph-failed":
    case "graph-cancelled":
      return "text-red-400";
    case "node-skipped":
      return "text-amber-400";
    default:
      return "text-tidal-muted";
  }
}

function renderEvent(event: GraphExecutionEvent): string {
  switch (event.kind) {
    case "graph-started":
      return "→ graph started";
    case "node-started":
      return `→ ${shortNodeId(event.nodeId)}: starting`;
    case "node-succeeded":
      return `✓ ${shortNodeId(event.nodeId)}: ${event.result.txSignature ? shortSig(event.result.txSignature) : "computed"}`;
    case "node-failed":
      return `✗ ${shortNodeId(event.nodeId)}: ${event.error}`;
    case "node-skipped":
      return `○ ${shortNodeId(event.nodeId)}: skipped (${event.reason})`;
    case "graph-completed":
      return "✓ graph completed";
    case "graph-failed":
      return `✗ graph failed: ${event.reason}`;
    case "graph-cancelled":
      return "○ graph cancelled";
  }
}

function shortNodeId(id: string): string {
  if (id.length <= 24) return id;
  return `${id.slice(0, 16)}…${id.slice(-4)}`;
}

function shortSig(sig: string): string {
  if (sig.length <= 16) return sig;
  return `${sig.slice(0, 8)}…${sig.slice(-6)}`;
}
