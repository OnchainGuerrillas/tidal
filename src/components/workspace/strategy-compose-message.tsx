"use client";

import { useState } from "react";

import { FlightCheckSheet } from "@/components/workspace/flight-check-sheet";
import { useWorkspaceRunner } from "@/hooks/workspace/use-workspace-runner";
import { cn } from "@/lib/utils";
import type { ComposeCardOutput } from "@/lib/workspace/compose-strategy-template";
import type { GraphExecutionEvent } from "@/lib/workspace/graph-exec";

type StrategyComposeMessageProps = {
  output: ComposeCardOutput;
};

/**
 * Renders an AI-composed strategy card in chat. Clicking "Review & Run" opens
 * the unified Pre-Sign Flight Check Sheet over the LIVE canvas graph (honoring
 * any manual widget or edge edits the user made after composition).
 */
export function StrategyComposeMessage({
  output,
}: StrategyComposeMessageProps) {
  const {
    state,
    planPreview,
    hasWallet,
    walletAddress,
    isRunning,
    isAnyRunActive,
    executeLiveCanvas,
    cancelRun,
  } = useWorkspaceRunner();
  const [flightCheckOpen, setFlightCheckOpen] = useState(false);

  const hasComposeErrors = (output.errors?.length ?? 0) > 0;
  const events =
    state.kind === "running" || state.kind === "done" ? state.events : [];

  return (
    <div className="flex flex-col gap-2 rounded-[10px] border border-tidal-accent/40 bg-tidal-accent/5 p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="tidal-text-eyebrow text-tidal-accent">
          Composed strategy
        </span>
        <span className="rounded-full bg-tidal-accent/10 px-2 py-0.5 text-[10px] font-medium text-tidal-accent">
          {output.riskTier}
        </span>
      </div>
      <p className="tidal-text-message">{output.summary}</p>
      {output.protocols.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {output.protocols.map((protocol, i) => (
            <span key={`${protocol}-${i}`} className="flex items-center gap-1.5">
              <span className="rounded-md border border-tidal-border bg-tidal-card px-1.5 py-0.5 text-[10px] font-medium text-foreground">
                {protocol}
              </span>
              {i < output.protocols.length - 1 && (
                <span className="text-[10px] text-tidal-muted">→</span>
              )}
            </span>
          ))}
        </div>
      )}
      {output.rationale && (
        <p className="text-[11px] leading-relaxed text-tidal-muted">
          {output.rationale}
        </p>
      )}
      {output.errors && output.errors.length > 0 && (
        <ul className="list-inside list-disc text-[11px] text-red-400">
          {output.errors.map((e, i) => (
            <li key={i}>{e}</li>
          ))}
        </ul>
      )}
      {output.warnings.length > 0 && (
        <ul className="list-inside list-disc text-[11px] text-amber-400">
          {output.warnings.map((w, i) => (
            <li key={i}>{w}</li>
          ))}
        </ul>
      )}
      <div className="flex items-center gap-2 pt-1">
        <button
          type="button"
          onClick={() => setFlightCheckOpen(true)}
          disabled={isAnyRunActive || !hasWallet || hasComposeErrors}
          className={cn(
            "rounded-md border border-tidal-border bg-tidal-card px-3 py-1 text-[12px] font-medium text-foreground transition-colors hover:bg-tidal-sidebar-active disabled:cursor-not-allowed disabled:opacity-50",
          )}
        >
          {isRunning
            ? "Running…"
            : state.kind === "done"
              ? "Review & Run again"
              : "Review & Run"}
        </button>
        {isRunning && (
          <button
            type="button"
            onClick={cancelRun}
            className="rounded-md border border-red-500/40 bg-red-500/10 px-2 py-1 text-[11px] font-medium text-red-300 hover:bg-red-500/20"
          >
            Cancel
          </button>
        )}
        {!hasWallet && (
          <span className="text-[11px] text-tidal-muted">
            Connect a wallet to run
          </span>
        )}
        <span className="text-[11px] text-tidal-muted">
          {output.executable.nodes.length} node
          {output.executable.nodes.length === 1 ? "" : "s"}
        </span>
      </div>
      {events.length > 0 && (
        <ul className="flex flex-col gap-1 border-t border-tidal-border pt-2 text-[11px]">
          {events.map((event, i) => (
            <li key={i} className={eventColor(event)}>
              {renderEvent(event)}
            </li>
          ))}
        </ul>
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
      return `→ ${event.nodeId}: starting`;
    case "node-succeeded":
      return `✓ ${event.nodeId}: ${event.result.txSignature ? shortSig(event.result.txSignature) : "computed"}`;
    case "node-failed":
      return `✗ ${event.nodeId}: ${event.error}`;
    case "node-skipped":
      return `○ ${event.nodeId}: skipped (${event.reason})`;
    case "graph-completed":
      return "✓ graph completed";
    case "graph-failed":
      return `✗ graph failed: ${event.reason}`;
    case "graph-cancelled":
      return "○ graph cancelled";
  }
}

function shortSig(sig: string): string {
  if (sig.length <= 16) return sig;
  return `${sig.slice(0, 8)}…${sig.slice(-6)}`;
}
