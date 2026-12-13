"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { usePathname, useRouter } from "next/navigation";

import {
  designModeSeedWorkspaces,
  createBuilderWorkspace,
} from "@/mock-data/workspace/workspace";
import { isDesignMode } from "@/lib/app-mode";
import type {
  Workspace,
  WorkspaceGraphEdge,
  WorkspaceGraphNode,
  WorkspaceKind,
  WorkspaceThread,
} from "@/mock-data/workspace/types";
import {
  applyMutationsToWorkspace,
  type GraphMutation,
} from "@/lib/workspace/mutations";
import { useWorkspaces } from "@/hooks/use-workspaces";
import { useWorkspaceGraph } from "@/hooks/use-workspace-graph";
import type { MeWorkspace } from "@/hooks/use-me";
import { getWorkspaceHref } from "@/lib/routes/workspace";

type CreateWorkspaceInput = {
  name?: string;
  summary?: string;
};

type WorkspaceContextValue = {
  workspaces: Workspace[];
  workspace: Workspace;
  activeThread: WorkspaceThread;
  recentThreads: WorkspaceThread[];
  setActiveWorkspaceId: (workspaceId: string) => void;
  createWorkspace: (input?: CreateWorkspaceInput) => Workspace;
  closeWorkspace: (workspaceId: string) => void;
  renameWorkspace: (workspaceId: string, name: string) => Promise<void>;
  updateWorkspaceGraph: (
    workspaceId: string,
    nodes: WorkspaceGraphNode[],
    edges: WorkspaceGraphEdge[]
  ) => void;
  applyGraphMutations: (
    mutations: GraphMutation[],
    workspaceId?: string
  ) => { warnings: string[] };
  replaceWorkspaceGraph: (
    nodes: WorkspaceGraphNode[],
    edges: WorkspaceGraphEdge[],
    workspaceId?: string
  ) => void;
  updateWorkspaceMeta: (
    workspaceId: string,
    updates: Partial<
      Pick<Workspace, "executionState" | "activeSnapshot" | "draftState">
    >
  ) => void;
  setActiveThreadId: (threadId: string, workspaceId?: string) => void;
  createBlankThread: (workspaceId?: string) => void;
  resolveDbWorkspaceId: (workspaceId: string) => string | null;
  resolveGraphVersion: (workspaceId: string) => number | null;
  /**
   * Monotonic counter incremented ONLY on external graph mutations (AI edits,
   * workflow import, DB hydration) so useCanvasState performs full bidirectional
   * sync without reacting to its own local drag/widget saves.
   */
  externalGraphRevision: number;
};

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

function cloneNode<TNode extends WorkspaceGraphNode>(node: TNode): TNode {
  return {
    ...node,
    position: { ...node.position },
    data: { ...node.data },
  };
}

function cloneThread(thread: WorkspaceThread): WorkspaceThread {
  return {
    ...thread,
    messages: thread.messages.map((message) => ({ ...message })),
  };
}

function cloneWorkspace(workspace: Workspace): Workspace {
  return {
    ...workspace,
    threads: workspace.threads.map(cloneThread),
    nodes: workspace.nodes.map((node) => cloneNode(node)),
    edges: workspace.edges.map((edge) => ({
      ...edge,
      style: edge.style ? { ...edge.style } : undefined,
      data: edge.data ? { ...edge.data } : undefined,
    })),
  };
}

function createId(prefix: string) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function getWorkspaceById(
  workspaces: Workspace[],
  workspaceId?: string | null
) {
  if (!workspaceId) {
    return workspaces[0] ?? null;
  }

  return (
    workspaces.find((workspace) => workspace.id === workspaceId) ??
    workspaces[0] ??
    null
  );
}

function getWorkspaceIdFromPathname(pathname: string | null) {
  const segment = pathname?.split("/").filter(Boolean)[0];

  return segment ? decodeURIComponent(segment) : null;
}

function getWorkspaceKindLabel(kind: WorkspaceKind) {
  return kind === "example" ? "Example" : "Workspace";
}

function workspaceFromDbRow(
  dbRow: MeWorkspace,
  graphNodes: WorkspaceGraphNode[] = [],
  graphEdges: WorkspaceGraphEdge[] = [],
): Workspace {
  const initialThread: WorkspaceThread = {
    id: createId("workspace-chat"),
    title: "New chat",
    preview: "A fresh chat for refining this workspace.",
    lastViewedLabel: "Created just now",
    messages: [
      {
        id: createId("workspace-chat-ai"),
        role: "ai",
        content:
          "Tell me what you want to do — I'll compose the strategy as a graph for you to review and run.",
      },
    ],
  };

  return {
    id: dbRow.slug,
    name: dbRow.name,
    summary: "",
    kind: "builder",
    isEditable: true,
    executionState: "draft",
    activeThreadId: initialThread.id,
    threads: [initialThread],
    suggestions: [],
    nodes: graphNodes,
    edges: graphEdges,
  };
}

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const routeWorkspaceId = getWorkspaceIdFromPathname(pathname);

  const [workspaces, setWorkspaces] = useState<Workspace[]>(() =>
    isDesignMode ? designModeSeedWorkspaces.map(cloneWorkspace) : [],
  );
  const [externalGraphRevision, setExternalGraphRevision] = useState(0);
  const workspacesRef = useRef<Workspace[]>(workspaces);
  useEffect(() => {
    workspacesRef.current = workspaces;
  }, [workspaces]);

  const [activeWorkspaceId, setActiveWorkspaceIdState] = useState<
    string | undefined
  >(() => {
    if (!isDesignMode) return routeWorkspaceId ?? undefined;
    const routeWorkspace = designModeSeedWorkspaces.find(
      (workspace) => workspace.id === routeWorkspaceId,
    );
    return routeWorkspace?.id ?? designModeSeedWorkspaces[0]?.id;
  });

  const {
    state: dbWorkspacesState,
    createWorkspace: createDbWorkspace,
    deleteWorkspace: deleteDbWorkspace,
    renameWorkspace: renameDbWorkspace,
  } = useWorkspaces();
  const isAuthedMode = dbWorkspacesState.status === "ready";

  const slugToDbUuidRef = useRef<Map<string, string>>(new Map());
  useEffect(() => {
    if (dbWorkspacesState.status !== "ready") return;
    const next = new Map<string, string>();
    for (const row of dbWorkspacesState.workspaces) {
      next.set(row.slug, row.id);
    }
    slugToDbUuidRef.current = next;
  }, [dbWorkspacesState]);

  const activeDbWorkspace =
    isAuthedMode && routeWorkspaceId
      ? dbWorkspacesState.workspaces.find((w) => w.slug === routeWorkspaceId) ??
        dbWorkspacesState.workspaces[0] ??
        null
      : isAuthedMode
        ? dbWorkspacesState.workspaces[0] ?? null
        : null;
  const activeDbUuid = activeDbWorkspace?.id ?? null;

  const { state: graphState, saveGraph } = useWorkspaceGraph(activeDbUuid);

  const graphVersionsRef = useRef<Map<string, number>>(new Map());
  useEffect(() => {
    if (
      graphState.status === "ready" &&
      graphState.latestVersion !== null &&
      activeDbWorkspace &&
      graphState.workspaceId === activeDbWorkspace.id
    ) {
      graphVersionsRef.current.set(
        activeDbWorkspace.slug,
        graphState.latestVersion,
      );
    }
  }, [graphState, activeDbWorkspace]);

  // Materialize freshly loaded DB graph into local state once per (slug, loadedVersion).
  // Own-save responses do not replace `graphState.graph`, so local edits are never clobbered.
  const materializedVersionRef = useRef<Map<string, number>>(new Map());
  useEffect(() => {
    if (
      graphState.status !== "ready" ||
      !activeDbWorkspace ||
      graphState.workspaceId !== activeDbWorkspace.id
    ) {
      return;
    }
    const slug = activeDbWorkspace.slug;
    const version = graphState.graph?.version ?? -1;
    if (materializedVersionRef.current.get(slug) === version) return;
    materializedVersionRef.current.set(slug, version);
    const dbNodes = (graphState.graph?.nodesJson as WorkspaceGraphNode[]) ?? [];
    const dbEdges = (graphState.graph?.edgesJson as WorkspaceGraphEdge[]) ?? [];

    setWorkspaces((current) => {
      const existing = current.find((w) => w.id === slug);
      if (existing) {
        return current.map((w) =>
          w.id === slug ? { ...w, nodes: dbNodes, edges: dbEdges } : w,
        );
      }
      const synthesized = workspaceFromDbRow(activeDbWorkspace, dbNodes, dbEdges);
      return [synthesized, ...current];
    });
    setExternalGraphRevision((r) => r + 1);
  }, [graphState, activeDbWorkspace]);

  // Keep local workspace list synchronized with DB workspace rows (additions,
  // renames, and deletions).
  useEffect(() => {
    if (dbWorkspacesState.status !== "ready") return;
    const rows = dbWorkspacesState.workspaces;
    const rowBySlug = new Map(rows.map((row) => [row.slug, row]));
    setWorkspaces((current) => {
      const retained = current
        .filter((w) => rowBySlug.has(w.id))
        .map((w) => {
          const row = rowBySlug.get(w.id)!;
          return row.name !== w.name ? { ...w, name: row.name } : w;
        });
      const retainedIds = new Set(retained.map((w) => w.id));
      const additions = rows
        .filter((row) => !retainedIds.has(row.slug))
        .map((row) => workspaceFromDbRow(row));
      if (additions.length === 0 && retained.length === current.length) {
        const unchanged = retained.every((w, i) => w === current[i]);
        if (unchanged) return current;
      }
      return [...additions, ...retained];
    });
  }, [dbWorkspacesState]);

  // First-login or post-last-delete auto-create: if authed user has 0 workspaces, create one.
  const creatingWorkspaceRef = useRef(false);
  useEffect(() => {
    if (
      dbWorkspacesState.status !== "ready" ||
      dbWorkspacesState.workspaces.length !== 0 ||
      creatingWorkspaceRef.current
    ) {
      return;
    }
    creatingWorkspaceRef.current = true;
    void (async () => {
      try {
        const created = await createDbWorkspace({ name: "My first workspace" });
        router.replace(getWorkspaceHref(created.slug));
      } catch (err) {
        console.error("[WorkspaceProvider] auto-create failed:", err);
      } finally {
        creatingWorkspaceRef.current = false;
      }
    })();
  }, [dbWorkspacesState, createDbWorkspace, router]);

  // Legacy / unowned URL redirect for authed users (skipped while a new
  // workspace creation is in flight to prevent double-redirect bounces).
  useEffect(() => {
    if (
      !isAuthedMode ||
      creatingWorkspaceRef.current ||
      dbWorkspacesState.status !== "ready" ||
      dbWorkspacesState.workspaces.length === 0 ||
      !routeWorkspaceId
    ) {
      return;
    }
    if (routeWorkspaceId.startsWith("pending-")) return;
    const matched = dbWorkspacesState.workspaces.find(
      (w) => w.slug === routeWorkspaceId,
    );
    if (!matched) {
      const fallback = dbWorkspacesState.workspaces[0];
      router.replace(getWorkspaceHref(fallback.slug));
    }
  }, [isAuthedMode, dbWorkspacesState, routeWorkspaceId, router]);

  // Keep activeWorkspaceId in sync with the active workspace across BOTH
  // authed and design modes so callers omitting workspaceId never hit stale state.
  useEffect(() => {
    const desiredId = isAuthedMode
      ? activeDbWorkspace?.slug
      : routeWorkspaceId
        ? workspaces.find((w) => w.id === routeWorkspaceId)?.id
        : workspaces[0]?.id;
    if (desiredId && desiredId !== activeWorkspaceId) {
      setActiveWorkspaceIdState(desiredId);
    }
  }, [
    isAuthedMode,
    activeDbWorkspace?.slug,
    routeWorkspaceId,
    workspaces,
    activeWorkspaceId,
  ]);

  const resolvedActiveId =
    (isAuthedMode ? activeDbWorkspace?.slug : undefined) ??
    activeWorkspaceId ??
    workspaces[0]?.id;

  const setActiveWorkspaceId = useCallback((workspaceId: string) => {
    setActiveWorkspaceIdState(workspaceId);
  }, []);

  const setActiveThreadId = useCallback(
    (threadId: string, workspaceId?: string) => {
      const targetWorkspaceId = workspaceId ?? resolvedActiveId;
      if (!targetWorkspaceId) return;

      setWorkspaces((currentWorkspaces) =>
        currentWorkspaces.map((workspace) => {
          if (workspace.id !== targetWorkspaceId) return workspace;
          if (!workspace.threads.some((thread) => thread.id === threadId)) {
            return workspace;
          }
          return { ...workspace, activeThreadId: threadId };
        }),
      );
      setActiveWorkspaceIdState(targetWorkspaceId);
    },
    [resolvedActiveId],
  );

  const createWorkspace = useCallback(
    (input?: CreateWorkspaceInput) => {
      if (isAuthedMode) {
        const placeholderSlug = `pending-${Date.now()}`;
        const placeholder: Workspace = {
          id: placeholderSlug,
          name: input?.name ?? "New workspace",
          summary: input?.summary ?? "",
          kind: "builder",
          isEditable: true,
          executionState: "draft",
          activeThreadId: createId("workspace-chat"),
          threads: [],
          suggestions: [],
          nodes: [],
          edges: [],
        };
        creatingWorkspaceRef.current = true;
        void (async () => {
          try {
            const created = await createDbWorkspace({
              name: input?.name ?? "New workspace",
            });
            setActiveWorkspaceIdState(created.slug);
            router.replace(getWorkspaceHref(created.slug));
          } catch (err) {
            console.error("[WorkspaceProvider] createWorkspace failed:", err);
          } finally {
            creatingWorkspaceRef.current = false;
          }
        })();
        return placeholder;
      }

      const nextWorkspace = createBuilderWorkspace(input);
      setWorkspaces((currentWorkspaces) => [nextWorkspace, ...currentWorkspaces]);
      setActiveWorkspaceIdState(nextWorkspace.id);
      return nextWorkspace;
    },
    [isAuthedMode, createDbWorkspace, router],
  );

  const closeWorkspace = useCallback(
    (workspaceId: string) => {
      if (isAuthedMode) {
        const dbUuid = slugToDbUuidRef.current.get(workspaceId);
        const remaining = workspacesRef.current.filter((w) => w.id !== workspaceId);
        setWorkspaces(remaining);
        if (remaining.length > 0 && workspaceId === resolvedActiveId) {
          setActiveWorkspaceIdState(remaining[0].id);
          router.replace(getWorkspaceHref(remaining[0].id));
        }
        if (dbUuid) {
          void deleteDbWorkspace(dbUuid).catch((err) => {
            console.error("[WorkspaceProvider] deleteWorkspace failed:", err);
          });
        }
        return;
      }

      setWorkspaces((currentWorkspaces) => {
        const remaining = currentWorkspaces.filter(
          (workspace) => workspace.id !== workspaceId,
        );

        if (remaining.length === 0) {
          const replacement = createBuilderWorkspace();
          setActiveWorkspaceIdState(replacement.id);
          return [replacement];
        }

        setActiveWorkspaceIdState((current) =>
          current === workspaceId ? remaining[0].id : current,
        );

        return remaining;
      });
    },
    [isAuthedMode, resolvedActiveId, router, deleteDbWorkspace],
  );

  const renameWorkspace = useCallback(
    async (workspaceId: string, name: string) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      setWorkspaces((current) =>
        current.map((w) => (w.id === workspaceId ? { ...w, name: trimmed } : w)),
      );
      if (isAuthedMode) {
        const dbUuid = slugToDbUuidRef.current.get(workspaceId);
        if (dbUuid) {
          await renameDbWorkspace(dbUuid, trimmed);
        }
      }
    },
    [isAuthedMode, renameDbWorkspace],
  );

  const updateWorkspaceGraph = useCallback(
    (
      workspaceId: string,
      nodes: WorkspaceGraphNode[],
      edges: WorkspaceGraphEdge[],
    ) => {
      const clonedNodes = nodes.map((node) => cloneNode(node));
      const clonedEdges = edges.map((edge) => ({
        ...edge,
        style: edge.style ? { ...edge.style } : undefined,
        data: edge.data ? { ...edge.data } : undefined,
      }));

      setWorkspaces((currentWorkspaces) => {
        const next = currentWorkspaces.map((workspace) =>
          workspace.id === workspaceId
            ? { ...workspace, nodes: clonedNodes, edges: clonedEdges }
            : workspace,
        );
        workspacesRef.current = next;
        return next;
      });

      if (isAuthedMode) {
        const dbUuid = slugToDbUuidRef.current.get(workspaceId);
        if (dbUuid) {
          saveGraph(clonedNodes, clonedEdges, undefined, dbUuid);
        }
      }
    },
    [isAuthedMode, saveGraph],
  );

  const applyGraphMutations = useCallback(
    (
      mutations: GraphMutation[],
      workspaceId?: string,
    ): { warnings: string[] } => {
      const targetWorkspaceId = workspaceId ?? resolvedActiveId;
      if (!targetWorkspaceId) {
        return { warnings: ["no active workspace"] };
      }

      // Compute synchronously against workspacesRef so React 18/19 batching
      // never skips saveGraph or drops returned warnings.
      const currentTarget = workspacesRef.current.find(
        (w) => w.id === targetWorkspaceId,
      );
      if (!currentTarget) {
        return { warnings: [`workspace "${targetWorkspaceId}" not found`] };
      }

      const applied = applyMutationsToWorkspace(currentTarget, mutations);
      const nextNodes = applied.workspace.nodes;
      const nextEdges = applied.workspace.edges;

      setWorkspaces((currentWorkspaces) => {
        const next = currentWorkspaces.map((w) =>
          w.id === targetWorkspaceId ? applied.workspace : w,
        );
        workspacesRef.current = next;
        return next;
      });
      setExternalGraphRevision((r) => r + 1);

      if (isAuthedMode) {
        const dbUuid = slugToDbUuidRef.current.get(targetWorkspaceId);
        if (dbUuid) {
          saveGraph(nextNodes, nextEdges, undefined, dbUuid);
        }
      }

      return { warnings: applied.warnings };
    },
    [resolvedActiveId, isAuthedMode, saveGraph],
  );

  const replaceWorkspaceGraph = useCallback(
    (
      nodes: WorkspaceGraphNode[],
      edges: WorkspaceGraphEdge[],
      workspaceId?: string,
    ) => {
      const targetWorkspaceId = workspaceId ?? resolvedActiveId;
      if (!targetWorkspaceId) return;

      const clonedNodes = nodes.map((node) => cloneNode(node));
      const clonedEdges = edges.map((edge) => ({
        ...edge,
        style: edge.style ? { ...edge.style } : undefined,
        data: edge.data ? { ...edge.data } : undefined,
      }));

      setWorkspaces((currentWorkspaces) => {
        const next = currentWorkspaces.map((workspace) =>
          workspace.id === targetWorkspaceId
            ? { ...workspace, nodes: clonedNodes, edges: clonedEdges }
            : workspace,
        );
        workspacesRef.current = next;
        return next;
      });
      setExternalGraphRevision((r) => r + 1);

      if (isAuthedMode) {
        const dbUuid = slugToDbUuidRef.current.get(targetWorkspaceId);
        if (dbUuid) {
          saveGraph(clonedNodes, clonedEdges, undefined, dbUuid);
        }
      }
    },
    [resolvedActiveId, isAuthedMode, saveGraph],
  );

  const updateWorkspaceMeta = useCallback(
    (
      workspaceId: string,
      updates: Partial<
        Pick<Workspace, "executionState" | "activeSnapshot" | "draftState">
      >,
    ) => {
      setWorkspaces((currentWorkspaces) =>
        currentWorkspaces.map((workspace) =>
          workspace.id === workspaceId ? { ...workspace, ...updates } : workspace,
        ),
      );
    },
    [],
  );

  const createBlankThread = useCallback(
    (workspaceId?: string) => {
      const targetWorkspaceId = workspaceId ?? resolvedActiveId;
      if (!targetWorkspaceId) return;

      setWorkspaces((currentWorkspaces) =>
        currentWorkspaces.map((workspace) => {
          if (workspace.id !== targetWorkspaceId) return workspace;

          const nextIndex = workspace.threads.length + 1;
          const nextThread: WorkspaceThread = {
            id: createId("workspace-chat"),
            title: `New chat ${nextIndex}`,
            preview: `A fresh chat for refining the ${getWorkspaceKindLabel(
              workspace.kind,
            ).toLowerCase()} strategy graph.`,
            lastViewedLabel: "Created just now",
            messages: [
              {
                id: createId("workspace-chat-ai"),
                role: "ai",
                content:
                  "New chat ready. We can adjust the loop, compare protocol paths, or model the impact of a new node here.",
              },
            ],
          };

          return {
            ...workspace,
            activeThreadId: nextThread.id,
            threads: [...workspace.threads, nextThread],
          };
        }),
      );

      setActiveWorkspaceIdState(targetWorkspaceId);
    },
    [resolvedActiveId],
  );

  const resolveDbWorkspaceId = useCallback((workspaceId: string): string | null => {
    return slugToDbUuidRef.current.get(workspaceId) ?? null;
  }, []);

  const resolveGraphVersion = useCallback((workspaceId: string): number | null => {
    return graphVersionsRef.current.get(workspaceId) ?? null;
  }, []);

  const fallbackWorkspace = useMemo(() => createBuilderWorkspace(), []);
  const workspace =
    getWorkspaceById(workspaces, resolvedActiveId) ?? fallbackWorkspace;
  const activeThread =
    workspace.threads.find(
      (thread) => thread.id === workspace.activeThreadId,
    ) ?? workspace.threads[0];
  const recentThreads = workspace.threads.filter(
    (thread) => thread.id !== activeThread.id,
  );

  const value = useMemo(
    () => ({
      workspaces,
      workspace,
      activeThread,
      recentThreads,
      setActiveWorkspaceId,
      createWorkspace,
      closeWorkspace,
      renameWorkspace,
      updateWorkspaceGraph,
      applyGraphMutations,
      replaceWorkspaceGraph,
      updateWorkspaceMeta,
      setActiveThreadId,
      createBlankThread,
      resolveDbWorkspaceId,
      resolveGraphVersion,
      externalGraphRevision,
    }),
    [
      workspaces,
      workspace,
      activeThread,
      recentThreads,
      setActiveWorkspaceId,
      createWorkspace,
      closeWorkspace,
      renameWorkspace,
      updateWorkspaceGraph,
      applyGraphMutations,
      replaceWorkspaceGraph,
      updateWorkspaceMeta,
      setActiveThreadId,
      createBlankThread,
      resolveDbWorkspaceId,
      resolveGraphVersion,
      externalGraphRevision,
    ],
  );

  return (
    <WorkspaceContext.Provider value={value}>
      {children}
    </WorkspaceContext.Provider>
  );
}

export function useWorkspace() {
  const context = useContext(WorkspaceContext);

  if (!context) {
    throw new Error("useWorkspace must be used within WorkspaceProvider.");
  }

  return context;
}
