"use client";

import { useCallback, useEffect, useState } from "react";

import { getTidalAccessToken } from "@/hooks/get-tidal-access-token";
import { useTidalAuth } from "@/hooks/use-tidal-auth";
import { isDesignMode } from "@/lib/app-mode";

import type { MeWorkspace } from "@/hooks/use-me";

export type WorkspacesState =
  | { status: "unauthenticated" }
  | { status: "loading" }
  | { status: "ready"; workspaces: MeWorkspace[] }
  | { status: "error"; error: string };

type FetchedState =
  | { status: "ready"; workspaces: MeWorkspace[] }
  | { status: "error"; error: string }
  | null;

type CreateWorkspaceInput = {
  name: string;
  slug?: string;
};

const designModeWorkspacesState: WorkspacesState = {
  status: "unauthenticated",
};

function useDesignModeWorkspaces() {
  const refresh = useCallback(() => {}, []);

  const createWorkspace = useCallback(
    async (input: CreateWorkspaceInput): Promise<MeWorkspace> => {
      throw new Error(
        `createWorkspace("${input.name}") is unavailable in design mode`,
      );
    },
    [],
  );

  const deleteWorkspace = useCallback(async (_id: string): Promise<void> => {
    void _id;
  }, []);

  const renameWorkspace = useCallback(
    async (_id: string, _name: string): Promise<MeWorkspace> => {
      void _id;
      throw new Error(`renameWorkspace("${_name}") is unavailable in design mode`);
    },
    [],
  );

  return {
    state: designModeWorkspacesState,
    createWorkspace,
    deleteWorkspace,
    renameWorkspace,
    refresh,
  };
}

function useLiveWorkspaces() {
  const { ready, authenticated } = useTidalAuth();
  const [fetched, setFetched] = useState<FetchedState>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);

  const refresh = useCallback(() => {
    setRefreshNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!ready || !authenticated) return;

    let cancelled = false;

    (async () => {
      try {
        const token = await getTidalAccessToken();
        if (!token) {
          if (!cancelled) {
            setFetched({ status: "error", error: "Missing access token" });
          }
          return;
        }
        const res = await fetch("/api/workspaces", {
          headers: { authorization: `Bearer ${token}` },
        });
        if (!res.ok) {
          if (!cancelled) {
            setFetched({
              status: "error",
              error: `Failed to load workspaces (${res.status})`,
            });
          }
          return;
        }
        const data = (await res.json()) as { workspaces: MeWorkspace[] };
        if (!cancelled) setFetched({ status: "ready", workspaces: data.workspaces });
      } catch (err) {
        if (!cancelled) {
          setFetched({
            status: "error",
            error: err instanceof Error ? err.message : "Failed to load workspaces",
          });
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [ready, authenticated, refreshNonce]);

  const createWorkspace = useCallback(
    async (input: CreateWorkspaceInput): Promise<MeWorkspace> => {
      const token = await getTidalAccessToken();
      if (!token) throw new Error("Not authenticated");
      const res = await fetch("/api/workspaces", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(input),
      });
      if (!res.ok) {
        throw new Error(`Failed to create workspace (${res.status})`);
      }
      const data = (await res.json()) as { workspace: MeWorkspace };
      // Synchronously update local list before callers navigate to the new slug
      // so the unowned-URL redirect never bounces back to workspaces[0].
      setFetched((prev) =>
        prev?.status === "ready"
          ? {
              status: "ready",
              workspaces: [
                data.workspace,
                ...prev.workspaces.filter((w) => w.id !== data.workspace.id),
              ],
            }
          : { status: "ready", workspaces: [data.workspace] },
      );
      return data.workspace;
    },
    [],
  );

  const deleteWorkspace = useCallback(async (id: string): Promise<void> => {
    const token = await getTidalAccessToken();
    if (!token) throw new Error("Not authenticated");
    const res = await fetch(`/api/workspaces/${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${token}` },
    });
    if (!res.ok && res.status !== 404) {
      throw new Error(`Failed to delete workspace (${res.status})`);
    }
    setFetched((prev) =>
      prev?.status === "ready"
        ? {
            status: "ready",
            workspaces: prev.workspaces.filter((w) => w.id !== id),
          }
        : prev,
    );
  }, []);

  const renameWorkspace = useCallback(
    async (id: string, name: string): Promise<MeWorkspace> => {
      const token = await getTidalAccessToken();
      if (!token) throw new Error("Not authenticated");
      const res = await fetch(`/api/workspaces/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ name }),
      });
      if (!res.ok) {
        throw new Error(`Failed to rename workspace (${res.status})`);
      }
      const data = (await res.json()) as { workspace: MeWorkspace };
      setFetched((prev) =>
        prev?.status === "ready"
          ? {
              status: "ready",
              workspaces: prev.workspaces.map((w) =>
                w.id === id ? data.workspace : w,
              ),
            }
          : prev,
      );
      return data.workspace;
    },
    [],
  );

  const state: WorkspacesState = !ready
    ? { status: "loading" }
    : !authenticated
      ? { status: "unauthenticated" }
      : (fetched ?? { status: "loading" });

  return {
    state,
    createWorkspace,
    deleteWorkspace,
    renameWorkspace,
    refresh,
  };
}

export const useWorkspaces = isDesignMode
  ? useDesignModeWorkspaces
  : useLiveWorkspaces;
