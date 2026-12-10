"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { getTidalAccessToken } from "@/hooks/get-tidal-access-token";
import { useTidalAuth } from "@/hooks/use-tidal-auth";

const DEBOUNCE_MS = 500;

export type WorkspaceGraphSnapshot = {
  id: string;
  workspaceId: string;
  version: number;
  nodesJson: unknown[];
  edgesJson: unknown[];
  metadataJson: Record<string, unknown> | null;
  createdAt: string;
};

export type WorkspaceGraphState =
  | { status: "unauthenticated" }
  | { status: "no-workspace" }
  | { status: "loading" }
  | {
      status: "ready";
      workspaceId: string;
      graph: WorkspaceGraphSnapshot | null;
      latestVersion: number | null;
      saving: boolean;
    }
  | { status: "error"; error: string };

type FetchedState =
  | {
      workspaceId: string;
      status: "ready";
      graph: WorkspaceGraphSnapshot | null;
    }
  | { workspaceId: string; status: "error"; error: string }
  | null;

type PendingPayload = {
  targetWorkspaceId: string;
  nodes: unknown[];
  edges: unknown[];
  metadata?: Record<string, unknown>;
};

/**
 * Loads the latest graph version for a workspace and exposes a debounced
 * saveGraph(nodes, edges) that PUTs a new version.
 *
 * Isolation guarantees:
 * 1. Fetched snapshots are keyed by workspaceId so switching workspaces never
 *    bleeds workspace A's graph into workspace B.
 * 2. Pending save payloads capture their targetWorkspaceId at enqueue time so
 *    an in-flight save or queued flush for A can never overwrite B.
 * 3. Successful own-saves update `latestSavedVersion` without replacing
 *    `fetched.graph`, so save echoes never clobber in-flight local edits.
 */
export function useWorkspaceGraph(workspaceId: string | null) {
  const { ready, authenticated } = useTidalAuth();
  const [fetched, setFetched] = useState<FetchedState>(null);
  const [savedVersions, setSavedVersions] = useState<Record<string, number>>({});
  const [saving, setSaving] = useState(false);
  const [loadNonce, setLoadNonce] = useState(0);

  const pendingPayloadRef = useRef<PendingPayload | null>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlightRef = useRef(false);

  const refresh = useCallback(() => {
    setLoadNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!ready || !authenticated || !workspaceId) return;

    let cancelled = false;

    (async () => {
      try {
        const token = await getTidalAccessToken();
        if (!token) {
          if (!cancelled) {
            setFetched({
              workspaceId,
              status: "error",
              error: "Missing access token",
            });
          }
          return;
        }
        const res = await fetch(
          `/api/workspaces/${encodeURIComponent(workspaceId)}`,
          { headers: { authorization: `Bearer ${token}` } },
        );
        if (!res.ok) {
          if (!cancelled) {
            setFetched({
              workspaceId,
              status: "error",
              error: `Failed to load graph (${res.status})`,
            });
          }
          return;
        }
        const data = (await res.json()) as {
          workspace: unknown;
          graph: WorkspaceGraphSnapshot | null;
        };
        if (!cancelled) {
          setFetched({ workspaceId, status: "ready", graph: data.graph });
        }
      } catch (err) {
        if (!cancelled) {
          setFetched({
            workspaceId,
            status: "error",
            error: err instanceof Error ? err.message : "Failed to load graph",
          });
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [ready, authenticated, workspaceId, loadNonce]);

  const flushSave = useCallback(async () => {
    const payload = pendingPayloadRef.current;
    if (!payload) {
      inFlightRef.current = false;
      setSaving(false);
      return;
    }

    const { targetWorkspaceId, nodes, edges, metadata } = payload;
    pendingPayloadRef.current = null;
    inFlightRef.current = true;
    setSaving(true);

    try {
      const token = await getTidalAccessToken();
      if (!token) throw new Error("Not authenticated");
      const res = await fetch(
        `/api/workspaces/${encodeURIComponent(targetWorkspaceId)}`,
        {
          method: "PUT",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ nodes, edges, metadata }),
        },
      );
      if (!res.ok) {
        throw new Error(`Save failed (${res.status})`);
      }
      const data = (await res.json()) as { graph: WorkspaceGraphSnapshot };
      // Track the new version number for run_history without re-materializing
      // local canvas state (prevents save echoes from clobbering in-flight edits).
      setSavedVersions((prev) => ({
        ...prev,
        [targetWorkspaceId]: data.graph.version,
      }));
    } catch (err) {
      console.error("[useWorkspaceGraph] save failed:", err);
    } finally {
      inFlightRef.current = false;
      setSaving(false);

      if (pendingPayloadRef.current) {
        void flushSave();
      }
    }
  }, []);

  // Flush any pending save for the outgoing workspace immediately on switch
  // instead of cancelling the debounce timer and losing edits or bleeding into
  // the incoming workspace.
  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
        if (!inFlightRef.current && pendingPayloadRef.current) {
          void flushSave();
        }
      }
    };
  }, [workspaceId, flushSave]);

  const saveGraph = useCallback(
    (
      nodes: unknown[],
      edges: unknown[],
      metadata?: Record<string, unknown>,
      explicitTargetWorkspaceId?: string,
    ) => {
      const targetId = explicitTargetWorkspaceId ?? workspaceId;
      if (!targetId || !authenticated) return;

      pendingPayloadRef.current = {
        targetWorkspaceId: targetId,
        nodes,
        edges,
        metadata,
      };

      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = setTimeout(() => {
        debounceTimerRef.current = null;
        if (inFlightRef.current) return;
        void flushSave();
      }, DEBOUNCE_MS);
    },
    [workspaceId, authenticated, flushSave],
  );

  const state: WorkspaceGraphState = useMemo(() => {
    if (!ready) return { status: "loading" };
    if (!authenticated) return { status: "unauthenticated" };
    if (!workspaceId) return { status: "no-workspace" };
    if (fetched === null || fetched.workspaceId !== workspaceId) {
      return { status: "loading" };
    }
    if (fetched.status === "ready") {
      const fetchedVersion = fetched.graph?.version ?? null;
      const savedVersion = savedVersions[workspaceId] ?? null;
      const latestVersion =
        savedVersion !== null && (fetchedVersion === null || savedVersion > fetchedVersion)
          ? savedVersion
          : fetchedVersion;
      return {
        status: "ready",
        workspaceId,
        graph: fetched.graph,
        latestVersion,
        saving,
      };
    }
    return { status: "error", error: fetched.error };
  }, [ready, authenticated, workspaceId, fetched, savedVersions, saving]);

  return { state, saveGraph, refresh };
}
