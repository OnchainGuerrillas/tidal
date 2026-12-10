"use client";

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import type { GraphExecutionEvent } from "@/lib/workspace/graph-exec";
import { useWorkspace } from "@/providers/workspace-provider";

export type RunNodeStatus = "running" | "succeeded" | "failed" | "skipped";

type RunStatusValue = {
  /** Per-node status for the currently active workspace. */
  statusByNodeId: ReadonlyMap<string, RunNodeStatus>;
  /** True while ANY graph execution is actively running. */
  isAnyRunActive: boolean;
  /** Workspace ID currently executing, if any. */
  runningWorkspaceId: string | null;
  /** Latest streamed events for the currently active workspace. */
  activeEvents: GraphExecutionEvent[];
  /** Acquire the global execution lock; returns AbortController or null if already running. */
  beginRun: (workspaceId: string) => AbortController | null;
  /** Cancel the active run cleanly at the next node boundary. */
  cancelActiveRun: () => void;
  /** Release the global execution lock after run completion. */
  endRun: (workspaceId: string) => void;
  /** Update per-workspace node status and event stream from a GraphExecutionEvent. */
  applyEvent: (event: GraphExecutionEvent, workspaceId?: string) => void;
  /** Clear run status for the active (or specified) workspace. */
  reset: (workspaceId?: string) => void;
};

const RunStatusContext = createContext<RunStatusValue | null>(null);
const EMPTY_MAP: ReadonlyMap<string, RunNodeStatus> = new Map();
const EMPTY_EVENTS: GraphExecutionEvent[] = [];

export function RunStatusProvider({ children }: { children: ReactNode }) {
  const { workspace } = useWorkspace();
  const activeWorkspaceId = workspace.id;

  const [statusByWorkspace, setStatusByWorkspace] = useState<
    Record<string, Map<string, RunNodeStatus>>
  >({});
  const [eventsByWorkspace, setEventsByWorkspace] = useState<
    Record<string, GraphExecutionEvent[]>
  >({});
  const [runningWorkspaceId, setRunningWorkspaceId] = useState<string | null>(
    null,
  );

  const runningRef = useRef<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  const beginRun = useCallback((workspaceId: string): AbortController | null => {
    if (runningRef.current !== null) {
      return null;
    }
    const controller = new AbortController();
    runningRef.current = workspaceId;
    abortControllerRef.current = controller;
    setRunningWorkspaceId(workspaceId);
    setEventsByWorkspace((prev) => ({ ...prev, [workspaceId]: [] }));
    return controller;
  }, []);

  const cancelActiveRun = useCallback(() => {
    abortControllerRef.current?.abort();
  }, []);

  const endRun = useCallback((workspaceId: string) => {
    if (runningRef.current === workspaceId) {
      runningRef.current = null;
      abortControllerRef.current = null;
      setRunningWorkspaceId(null);
    }
  }, []);

  const reset = useCallback(
    (workspaceId?: string) => {
      const targetId = workspaceId ?? activeWorkspaceId;
      setStatusByWorkspace((prev) => ({ ...prev, [targetId]: new Map() }));
      setEventsByWorkspace((prev) => ({ ...prev, [targetId]: [] }));
    },
    [activeWorkspaceId],
  );

  const applyEvent = useCallback(
    (event: GraphExecutionEvent, workspaceId?: string) => {
      const targetId = workspaceId ?? activeWorkspaceId;

      setEventsByWorkspace((prev) => ({
        ...prev,
        [targetId]: [...(prev[targetId] ?? []), event],
      }));

      switch (event.kind) {
        case "graph-started":
          setStatusByWorkspace((prev) => ({ ...prev, [targetId]: new Map() }));
          return;
        case "node-started":
        case "node-succeeded":
        case "node-failed":
        case "node-skipped": {
          const status: RunNodeStatus =
            event.kind === "node-started"
              ? "running"
              : event.kind === "node-succeeded"
                ? "succeeded"
                : event.kind === "node-failed"
                  ? "failed"
                  : "skipped";
          setStatusByWorkspace((prev) => {
            const nextMap = new Map(prev[targetId] ?? []);
            nextMap.set(event.nodeId, status);
            return { ...prev, [targetId]: nextMap };
          });
          return;
        }
        default:
          return;
      }
    },
    [activeWorkspaceId],
  );

  const statusByNodeId = statusByWorkspace[activeWorkspaceId] ?? EMPTY_MAP;
  const activeEvents = eventsByWorkspace[activeWorkspaceId] ?? EMPTY_EVENTS;

  const value = useMemo<RunStatusValue>(
    () => ({
      statusByNodeId,
      isAnyRunActive: runningWorkspaceId !== null,
      runningWorkspaceId,
      activeEvents,
      beginRun,
      cancelActiveRun,
      endRun,
      applyEvent,
      reset,
    }),
    [
      statusByNodeId,
      runningWorkspaceId,
      activeEvents,
      beginRun,
      cancelActiveRun,
      endRun,
      applyEvent,
      reset,
    ],
  );

  return (
    <RunStatusContext.Provider value={value}>
      {children}
    </RunStatusContext.Provider>
  );
}

export function useRunStatus(): RunStatusValue {
  const ctx = useContext(RunStatusContext);
  if (!ctx) {
    throw new Error("useRunStatus must be used inside RunStatusProvider");
  }
  return ctx;
}

export function useNodeRunStatus(nodeId: string): RunNodeStatus | null {
  const { statusByNodeId } = useRunStatus();
  return statusByNodeId.get(nodeId) ?? null;
}
