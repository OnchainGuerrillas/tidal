"use client";

import { useMemo, useState, useSyncExternalStore } from "react";
import { DownloadSimple, X } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import {
  decodeWorkflowFromUrl,
  hydrateWorkflowGraph,
} from "@/lib/workspace/workflow-schema";
import { useWorkspace } from "@/providers/workspace-provider";

function subscribeNoop() {
  return () => {};
}

function getWorkflowParamSnapshot(): string | null {
  return new URLSearchParams(window.location.search).get("workflow");
}

function getServerSnapshot(): string | null {
  return null;
}

function stripWorkflowParamFromUrl() {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (!url.searchParams.has("workflow")) return;
  url.searchParams.delete("workflow");
  window.history.replaceState(null, "", url.pathname + url.search + url.hash);
}

export function WorkflowUrlImportBanner() {
  const { workspace, replaceWorkspaceGraph } = useWorkspace();
  const rawParam = useSyncExternalStore(
    subscribeNoop,
    getWorkflowParamSnapshot,
    getServerSnapshot,
  );
  const [dismissedParam, setDismissedParam] = useState<string | null>(null);

  const decoded = useMemo(
    () => (rawParam ? decodeWorkflowFromUrl(rawParam) : null),
    [rawParam],
  );

  if (!rawParam || rawParam === dismissedParam || !decoded) {
    return null;
  }

  const handleDismiss = () => {
    setDismissedParam(rawParam);
    stripWorkflowParamFromUrl();
  };

  const handleImport = () => {
    if (!decoded.ok) {
      handleDismiss();
      return;
    }
    const { nodes, edges } = hydrateWorkflowGraph(decoded.workflow);
    replaceWorkspaceGraph(nodes, edges, workspace.id);
    setDismissedParam(rawParam);
    stripWorkflowParamFromUrl();
  };

  return (
    <div className="pointer-events-auto fixed left-1/2 top-20 z-40 flex max-w-lg -translate-x-1/2 items-center gap-3 rounded-xl border border-tidal-accent/50 bg-tidal-card/95 px-4 py-2.5 text-xs text-foreground shadow-xl backdrop-blur-md">
      {decoded.ok ? (
        <>
          <div className="min-w-0 flex-1">
            <div className="font-semibold text-foreground">
              Shared workflow: {decoded.workflow.meta.name}
            </div>
            <div className="text-[11px] text-tidal-muted">
              {decoded.workflow.nodes.length} nodes ·{" "}
              {decoded.workflow.edges.length} edges ready to load onto this canvas
            </div>
          </div>
          <Button
            type="button"
            size="sm"
            variant="default"
            onClick={handleImport}
            className="shrink-0 gap-1.5"
          >
            <DownloadSimple className="h-3.5 w-3.5" weight="bold" />
            Import
          </Button>
        </>
      ) : (
        <div className="min-w-0 flex-1 text-red-300">
          Shared workflow link could not be decoded: {decoded.error}
        </div>
      )}
      <button
        type="button"
        onClick={handleDismiss}
        aria-label="Dismiss shared workflow prompt"
        className="rounded p-1 text-tidal-muted hover:bg-white/10 hover:text-foreground"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
