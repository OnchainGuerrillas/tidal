"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ChatCircle, Plus } from "@phosphor-icons/react";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";

import { ChatMessage } from "@/components/tidal/chat-message";
import { getTidalAccessToken } from "@/hooks/get-tidal-access-token";
import { useTidalAuth } from "@/hooks/use-tidal-auth";
import { useTidalWallets } from "@/hooks/use-tidal-wallets";
import { PromptComposer } from "@/components/tidal/prompt-composer";
import {
  ChatPromptComposer,
  type ChatModelMode,
} from "@/components/workspace/panels/chat-prompt-composer";
import { FloatingPanelShell } from "@/components/workspace/floating-panel-shell";
import { PanelShell } from "@/components/workspace/panels/panel-shell";
import { StrategyComposeMessage } from "@/components/workspace/strategy-compose-message";
import { isDesignMode } from "@/lib/app-mode";
import { cn } from "@/lib/utils";
import { getActiveRiskTierFilter } from "@/lib/workspace/risk-tier";
import { usePreferenceProfile } from "@/providers/preference-profile-provider";
import { useWorkspace } from "@/providers/workspace-provider";
import {
  placeMutationsRelativeTo,
  type GraphMutation,
} from "@/lib/workspace/mutations";
import type {
  Workspace,
  WorkspaceThread,
} from "@/mock-data/workspace/types";
import { composeDesignModeChatPrompt } from "@/mock-data/design-mode/chat-compose";
import type { ComposeCardOutput } from "@/lib/workspace/compose-strategy-template";

type ChatPanelProps = {
  activeThread: WorkspaceThread;
  threads: WorkspaceThread[];
  onSelectThread: (threadId: string) => void;
  onClose: () => void;
  variant?: "default" | "floating";
};

// Both compose tools render through the same card: the fixed-intent
// composeStrategy and the synthesized composeGraph (Workstream #7).
type ComposeToolType = "tool-composeStrategy" | "tool-composeGraph";
type EditGraphToolType = "tool-editCanvasGraph";
type ContextReadToolType =
  | "tool-scanLiveYields"
  | "tool-getWalletAndPositions"
  | "tool-inspectCanvas";

type EditCanvasCardOutput = {
  valid: boolean;
  summary: string;
  changes: string[];
  mutations: GraphMutation[];
  warnings: string[];
  errors: string[];
};

type ToolPart = {
  type: ComposeToolType | EditGraphToolType | ContextReadToolType;
  state?: string;
  output?: unknown;
  errorText?: string;
  toolCallId?: string;
};

function isComposePart(type: string): type is ComposeToolType {
  return type === "tool-composeStrategy" || type === "tool-composeGraph";
}

function isEditGraphPart(type: string): type is EditGraphToolType {
  return type === "tool-editCanvasGraph";
}

function isContextReadPart(type: string): type is ContextReadToolType {
  return (
    type === "tool-scanLiveYields" ||
    type === "tool-getWalletAndPositions" ||
    type === "tool-inspectCanvas"
  );
}

function contextReadLabel(type: ContextReadToolType, done: boolean): string {
  switch (type) {
    case "tool-scanLiveYields":
      return done ? "Scanned live Solana yields" : "Scanning live Solana yields…";
    case "tool-getWalletAndPositions":
      return done ? "Checked wallet & active positions" : "Reading wallet & positions…";
    case "tool-inspectCanvas":
      return done ? "Inspected workspace canvas" : "Inspecting workspace canvas…";
  }
}

function serializeWorkspaceForChat(ws: Workspace) {
  return {
    id: ws.id,
    name: ws.name,
    nodes: ws.nodes.slice(0, 80).map((n) => {
      const data = n.data as Record<string, unknown>;
      const outputs = Array.isArray(data.outputs)
        ? (data.outputs as Array<{ asset?: string }>)
        : [];
      return {
        id: n.id,
        type: n.type ?? "strategy",
        title: typeof data.title === "string" ? data.title : undefined,
        catalogItemId:
          typeof data.catalogItemId === "string"
            ? data.catalogItemId
            : undefined,
        protocol:
          typeof data.protocol === "string" ? data.protocol : undefined,
        inputAsset:
          typeof data.inputAsset === "string" ? data.inputAsset : undefined,
        outputAsset: outputs[0]?.asset,
        widgetValues:
          data.widgetValues && typeof data.widgetValues === "object"
            ? (data.widgetValues as Record<string, unknown>)
            : undefined,
        splitA: typeof data.splitA === "number" ? data.splitA : undefined,
        splitB: typeof data.splitB === "number" ? data.splitB : undefined,
        amountMode:
          typeof data.amountMode === "string" ? data.amountMode : undefined,
        value: typeof data.value === "number" ? data.value : undefined,
      };
    }),
    edges: ws.edges.slice(0, 160).map((e) => ({
      id: e.id,
      source: e.source,
      sourceHandle: e.sourceHandle ?? null,
      target: e.target,
      asset:
        e.data && typeof e.data.asset === "string" ? e.data.asset : undefined,
    })),
  };
}

type ChatDisplayMessage = {
  id: string;
  role: "user" | "assistant";
  parts: Array<ToolPart | { type: "text"; text: string }>;
};

export function ChatPanel({
  activeThread,
  threads,
  onSelectThread,
  onClose,
  variant = "default",
}: ChatPanelProps) {
  const { createBlankThread, applyGraphMutations, workspace, workspaces } =
    useWorkspace();
  const { profile } = usePreferenceProfile();
  const riskTier = getActiveRiskTierFilter(profile);
  const { ready, authenticated, login, logout } = useTidalAuth();
  const { wallets } = useTidalWallets();
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [composerValue, setComposerValue] = useState("");
  const [modelMode, setModelMode] = useState<ChatModelMode>("fast");
  const [designMessages, setDesignMessages] = useState<ChatDisplayMessage[]>([]);
  const [contextWorkspaceId, setContextWorkspaceId] = useState<string | null>(
    () => workspace.id
  );

  const wallet = wallets[0];
  const walletShort = wallet
    ? `${wallet.address.slice(0, 4)}…${wallet.address.slice(-4)}`
    : null;

  const contextWorkspace =
    contextWorkspaceId === null
      ? null
      : (workspaces.find((item) => item.id === contextWorkspaceId) ?? null);

  // Latest-ref snapshot sent with every /api/chat request so Gemini 4 always
  // receives the freshest wallet, risk preference, model tier, and attached canvas.
  const chatContextRef = useRef({
    modelMode,
    walletAddress: wallet?.address,
    riskTier,
    contextWorkspace,
  });
  useEffect(() => {
    chatContextRef.current = {
      modelMode,
      walletAddress: wallet?.address,
      riskTier,
      contextWorkspace,
    };
  }, [modelMode, wallet?.address, riskTier, contextWorkspace]);

  const chatTransport = useMemo(
    () =>
      new DefaultChatTransport({
        api: "/api/chat",
        headers: async (): Promise<Record<string, string>> => {
          const token = await getTidalAccessToken();
          return token ? { Authorization: `Bearer ${token}` } : {};
        },
      }),
    [],
  );
  const { messages, sendMessage, status } = useChat({
    transport: chatTransport,
  });
  const appliedToolCallIds = useRef<Set<string>>(new Set());
  const workspaceNodesRef = useRef(workspace.nodes);
  useEffect(() => {
    workspaceNodesRef.current = (contextWorkspace ?? workspace).nodes;
  }, [contextWorkspace, workspace]);

  const workspaceOptions = workspaces.map((item) => ({
    id: item.id,
    name: item.name,
  }));

  const displayMessages = isDesignMode
    ? designMessages
    : (messages as ChatDisplayMessage[]);

  const submitPrompt = (value: string) => {
    if (!authenticated) return;

    if (!isDesignMode) {
      sendMessage(
        { text: value },
        {
          body: {
            context: {
              modelMode,
              ...(wallet?.address ? { walletPublicKey: wallet.address } : {}),
              riskTier,
              ...(contextWorkspace
                ? { workspace: serializeWorkspaceForChat(contextWorkspace) }
                : {}),
            },
          },
        },
      );
      return;
    }

    const composed = composeDesignModeChatPrompt(value);
    const id = `design-chat-${Date.now().toString(36)}-${Math.random()
      .toString(36)
      .slice(2, 7)}`;

    setDesignMessages((current) => [
      ...current,
      {
        id: `${id}-user`,
        role: "user",
        parts: [{ type: "text", text: value }],
      },
      {
        id: `${id}-assistant`,
        role: "assistant",
        parts: [
          { type: "text", text: composed.leadIn },
          {
            type: "tool-composeStrategy",
            state: "output-available",
            output: composed.output,
            toolCallId: `${id}-tool`,
          },
        ],
      },
    ]);
  };

  // Apply composed-strategy & incremental edit mutations to the active workspace
  // exactly once per tool call. Dedupe key falls back to messageId:partIndex when
  // the tool part doesn't expose a toolCallId — keeps the effect idempotent
  // across re-renders even if the AI SDK's part shape evolves.
  useEffect(() => {
    for (const message of displayMessages) {
      const parts = message.parts as ToolPart[];
      parts.forEach((part, partIndex) => {
        const compose = isComposePart(part.type);
        const edit = isEditGraphPart(part.type);
        if (!compose && !edit) return;
        if (part.state !== "output-available") return;
        const dedupeKey = part.toolCallId ?? `${message.id}:${partIndex}`;
        if (appliedToolCallIds.current.has(dedupeKey)) return;
        const output = part.output as
          | { mutations: GraphMutation[]; valid?: boolean }
          | undefined;
        if (!output) return;
        // Invalid synthesized graphs or empty edits carry no mutations — mark
        // applied so we don't reprocess, without touching the canvas.
        if (output.valid !== false && output.mutations.length > 0) {
          const mutationsToApply = compose
            ? placeMutationsRelativeTo(
                workspaceNodesRef.current,
                output.mutations,
              )
            : output.mutations;
          applyGraphMutations(
            mutationsToApply,
            chatContextRef.current.contextWorkspace?.id,
          );
        }
        appliedToolCallIds.current.add(dedupeKey);
      });
    }
  }, [displayMessages, applyGraphMutations]);

  const isBusy = !isDesignMode && (status === "submitted" || status === "streaming");

  const orderedMessages = [...displayMessages].reverse();

  const showEmptyState = displayMessages.length === 0;

  const conversationBody = (
    <>
      <div className="flex min-h-0 flex-1 flex-col-reverse gap-4 overflow-y-auto pr-1">
        {showEmptyState ? (
          <ChatEmptyState
            variant={variant}
            disabled={!authenticated || isBusy}
            onPick={(prompt) => {
              if (!authenticated) return;
              submitPrompt(prompt);
            }}
          />
        ) : null}
        {orderedMessages.map((message) => (
          <div key={message.id} className="flex flex-col gap-2">
            {message.parts.map((part, partIndex) => {
              if (part.type === "text") {
                return (
                  <ChatMessage
                    key={partIndex}
                    role={message.role === "user" ? "user" : "ai"}
                  >
                    {part.text}
                  </ChatMessage>
                );
              }
              if (isContextReadPart(part.type)) {
                const toolPart = part as ToolPart;
                const done = toolPart.state === "output-available";
                return (
                  <div
                    key={partIndex}
                    className="inline-flex w-fit items-center gap-1.5 rounded-full border border-tidal-border/70 bg-background/40 px-2.5 py-1 text-[10px] text-tidal-muted"
                  >
                    <span
                      className={cn(
                        "h-1.5 w-1.5 rounded-full",
                        done
                          ? "bg-emerald-400"
                          : "animate-pulse bg-tidal-accent",
                      )}
                    />
                    {contextReadLabel(part.type, done)}
                  </div>
                );
              }
              if (isEditGraphPart(part.type)) {
                const toolPart = part as ToolPart;
                if (toolPart.state === "output-available" && toolPart.output) {
                  const editOutput = toolPart.output as EditCanvasCardOutput;
                  return (
                    <div
                      key={partIndex}
                      className="rounded-xl border border-tidal-border bg-tidal-card/90 p-3 text-xs text-foreground shadow-sm"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-foreground">
                          {editOutput.valid ? "Canvas updated" : "Canvas edit blocked"}
                        </span>
                        <span
                          className={cn(
                            "rounded-full px-2 py-0.5 text-[10px] font-medium",
                            editOutput.valid
                              ? "bg-emerald-500/15 text-emerald-300"
                              : "bg-red-500/15 text-red-300",
                          )}
                        >
                          {editOutput.valid
                            ? `${editOutput.changes.length} ${editOutput.changes.length === 1 ? "change" : "changes"}`
                            : "Blocked"}
                        </span>
                      </div>
                      {editOutput.summary ? (
                        <p className="mt-1 text-[11px] text-tidal-muted">
                          {editOutput.summary}
                        </p>
                      ) : null}
                      {editOutput.changes.length > 0 ? (
                        <ul className="mt-2 space-y-1 border-t border-tidal-border/60 pt-2 text-[11px] text-foreground/90">
                          {editOutput.changes.map((change, idx) => (
                            <li key={idx} className="flex items-start gap-1.5">
                              <span className="mt-1 h-1 w-1 shrink-0 rounded-full bg-tidal-accent" />
                              <span>{change}</span>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                      {editOutput.warnings.length > 0 ? (
                        <ul className="mt-2 space-y-1 text-[11px] text-amber-300">
                          {editOutput.warnings.map((w, idx) => (
                            <li key={idx}>⚠ {w}</li>
                          ))}
                        </ul>
                      ) : null}
                      {editOutput.errors.length > 0 ? (
                        <ul className="mt-2 space-y-1 text-[11px] text-red-300">
                          {editOutput.errors.map((e, idx) => (
                            <li key={idx}>✕ {e}</li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  );
                }
                if (toolPart.state === "output-error") {
                  return (
                    <ChatMessage key={partIndex} role="ai">
                      Canvas edit failed: {toolPart.errorText ?? "unknown error"}
                    </ChatMessage>
                  );
                }
                return (
                  <ChatMessage key={partIndex} role="ai">
                    Updating canvas…
                  </ChatMessage>
                );
              }
              if (isComposePart(part.type)) {
                const toolPart = part as ToolPart;
                if (toolPart.state === "output-available" && toolPart.output) {
                  return (
                    <StrategyComposeMessage
                      key={partIndex}
                      output={toolPart.output as ComposeCardOutput}
                    />
                  );
                }
                if (toolPart.state === "output-error") {
                  return (
                    <ChatMessage key={partIndex} role="ai">
                      Strategy compose failed:{" "}
                      {toolPart.errorText ?? "unknown error"}
                    </ChatMessage>
                  );
                }
                return (
                  <ChatMessage key={partIndex} role="ai">
                    Composing strategy…
                  </ChatMessage>
                );
              }
              return null;
            })}
          </div>
        ))}
      </div>

      <div className="mt-4 flex shrink-0 flex-col gap-2">
        {variant === "default" ? (
          <p className="px-1 text-[11px] font-medium text-tidal-accent">
            Tell me what you want to do — I&rsquo;ll build the graph.
          </p>
        ) : null}
        {ready && variant === "default" && (
          <div className="flex items-center justify-between gap-2 rounded-md border border-tidal-border bg-tidal-card px-3 py-1.5 text-[11px]">
            {authenticated && wallet ? (
              <>
                <span className="text-tidal-muted">
                  Wallet:{" "}
                  <span className="font-mono text-foreground">
                    {walletShort}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => logout()}
                  className="text-tidal-muted hover:text-tidal-accent"
                >
                  Logout
                </button>
              </>
            ) : (
              <>
                <span className="text-tidal-muted">
                  Login to compose strategies and run on mainnet.
                </span>
                <button
                  type="button"
                  onClick={() => login()}
                  className="rounded bg-tidal-accent px-2 py-0.5 text-[11px] font-medium text-tidal-card hover:opacity-90"
                >
                  Login
                </button>
              </>
            )}
          </div>
        )}
        {variant === "floating" ? (
          <ChatPromptComposer
            value={composerValue}
            onValueChange={setComposerValue}
            disabled={!authenticated || isBusy}
            placeholder={
              !authenticated
                ? "Login to use the AI tidekeeper…"
                : isBusy
                  ? "Tidal is thinking…"
                  : "Message Tidekeeper"
            }
            contextWorkspace={
              contextWorkspace
                ? { id: contextWorkspace.id, name: contextWorkspace.name }
                : null
            }
            onContextWorkspaceChange={(next) =>
              setContextWorkspaceId(next?.id ?? null)
            }
            workspaces={workspaceOptions}
            modelMode={modelMode}
            onModelModeChange={setModelMode}
            onSubmit={(value) => {
              if (!authenticated) return;
              submitPrompt(value);
              setComposerValue("");
            }}
          />
        ) : (
          <PromptComposer
            className="w-full"
            value={composerValue}
            onValueChange={setComposerValue}
            placeholder={
              !authenticated
                ? "Login to use the AI tidekeeper…"
                : isBusy
                  ? "Tidal is thinking…"
                  : "Ask Tidal to compose a strategy"
            }
            onSubmit={({ value }) => {
              if (!authenticated) return;
              submitPrompt(value);
              setComposerValue("");
            }}
          />
        )}
      </div>
    </>
  );

  const body = (
    <div className="flex h-full min-h-0 flex-col">
      {isHistoryOpen ? (
        <ChatHistoryList
          threads={threads}
          activeThreadId={activeThread.id}
          variant={variant}
          onSelectThread={(threadId) => {
            onSelectThread(threadId);
            setIsHistoryOpen(false);
          }}
        />
      ) : (
        conversationBody
      )}
    </div>
  );

  const headerActions = (
    <>
      <button
        type="button"
        aria-label={isHistoryOpen ? "Hide chat history" : "Show chat history"}
        onClick={() => setIsHistoryOpen((current) => !current)}
        className={cn(
          "flex h-8 w-8 items-center justify-center rounded-md text-tidal-muted transition-colors hover:bg-tidal-sidebar-active hover:text-tidal-accent",
          isHistoryOpen && "bg-tidal-sidebar-active text-tidal-accent"
        )}
      >
        <ChatCircle weight="bold" className="h-4 w-4" />
      </button>
      <button
        type="button"
        aria-label="New chat"
        onClick={() => {
          createBlankThread();
          setIsHistoryOpen(false);
        }}
        className="flex h-8 w-8 items-center justify-center rounded-md text-tidal-muted transition-colors hover:bg-tidal-sidebar-active hover:text-tidal-accent"
      >
        <Plus weight="bold" className="h-4 w-4" />
      </button>
    </>
  );

  if (variant === "floating") {
    return (
      <FloatingPanelShell
        side="right"
        accent
        icon="chat_bubble"
        iconOnlyHeader
        onClose={onClose}
        headerActions={headerActions}
      >
        {body}
      </FloatingPanelShell>
    );
  }

  return (
    <PanelShell
      eyebrow="Chat"
      title={activeThread.title}
      description={activeThread.preview}
      onClose={onClose}
      actions={headerActions}
    >
      {body}
    </PanelShell>
  );
}

const STARTER_PROMPTS = [
  "Stake 0.05 SOL on Jito",
  "Lend 5 USDC on Kamino",
  "Swap 0.05 SOL to USDC and supply on Kamino",
] as const;

function ChatHistoryList({
  threads,
  activeThreadId,
  variant,
  onSelectThread,
}: {
  threads: WorkspaceThread[];
  activeThreadId: string;
  variant: "default" | "floating";
  onSelectThread: (threadId: string) => void;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className={cn("shrink-0", variant === "floating" ? "mb-4" : "mb-3")}>
        <h3
          className={cn(
            "font-medium text-tidal-accent",
            variant === "floating" ? "text-2xl" : "text-lg"
          )}
        >
          Chats
        </h3>
        <p className="mt-1 text-[13px] text-tidal-placeholder">
          Pick a conversation to continue.
        </p>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto pr-1">
        {threads.map((thread) => {
          const isActive = thread.id === activeThreadId;
          return (
            <button
              key={thread.id}
              type="button"
              onClick={() => onSelectThread(thread.id)}
              className={cn(
                "flex w-full flex-col items-start gap-1 rounded-lg border px-3 py-3 text-left transition-colors",
                isActive
                  ? "border-tidal-accent/40 bg-tidal-sidebar-active text-tidal-accent"
                  : "border-transparent text-foreground hover:border-tidal-border hover:bg-tidal-sidebar-active/60"
              )}
            >
              <span className="text-sm font-medium">{thread.title}</span>
              <span className="line-clamp-2 text-[12px] text-tidal-muted">
                {thread.preview}
              </span>
              <span className="text-[11px] text-tidal-placeholder">
                {thread.lastViewedLabel}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function ChatEmptyState({
  disabled,
  onPick,
  variant = "default",
}: {
  disabled: boolean;
  onPick: (prompt: string) => void;
  variant?: "default" | "floating";
}) {
  if (variant === "floating") {
    return (
      <div className="flex flex-1 flex-col items-center justify-center px-6 py-8 text-center">
        <h3 className="text-2xl font-medium text-tidal-accent">How can I help?</h3>
        <p className="mt-3 max-w-sm text-[13px] leading-relaxed text-[#5e707d]">
          I am the Tidekeeper, your AI assistant for researching the Solana
          ecosystem and discovering opportunities suited to your preference, and
          for building strategies on the workspace canvas.
        </p>
        <div className="mt-6 flex w-full flex-col gap-2">
          {STARTER_PROMPTS.map((prompt) => (
            <button
              key={prompt}
              type="button"
              disabled={disabled}
              onClick={() => onPick(prompt)}
              className="rounded-md border border-tidal-border bg-background/40 px-3 py-2 text-left text-[12px] text-foreground transition-colors hover:border-tidal-accent/40 hover:bg-tidal-sidebar-active disabled:cursor-not-allowed disabled:opacity-50"
            >
              {prompt}
            </button>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3 rounded-[10px] border border-tidal-border bg-tidal-card/40 p-4">
      <div className="flex flex-col gap-1">
        <span className="tidal-text-eyebrow text-tidal-accent">
          Tidekeeper
        </span>
        <p className="tidal-text-message text-foreground">
          I compose Solana DeFi strategies as runnable graphs on the canvas.
          Tell me what you want to do — staking, lending, swapping, or chained
          strategies — and I&rsquo;ll build the nodes for you to review and run.
        </p>
      </div>
      <div className="flex flex-col gap-2">
        <span className="text-[11px] uppercase tracking-wide text-tidal-muted">
          Try one
        </span>
        <div className="flex flex-col gap-1.5">
          {STARTER_PROMPTS.map((prompt) => (
            <button
              key={prompt}
              type="button"
              disabled={disabled}
              onClick={() => onPick(prompt)}
              className="rounded-md border border-tidal-border bg-background/40 px-3 py-2 text-left text-[12px] text-foreground transition-colors hover:border-tidal-accent/40 hover:bg-tidal-sidebar-active disabled:cursor-not-allowed disabled:opacity-50"
            >
              {prompt}
            </button>
          ))}
        </div>
      </div>
      <div className="rounded-md border border-tidal-border/60 bg-background/30 px-3 py-2 text-[11px] leading-relaxed text-tidal-muted">
        <span className="text-foreground">Powered by Gemini 4: </span>
        Checks live yields, your wallet, and canvas across Jito, BlazeStake,
        Kamino, and Jupiter. I never sign — you review the Flight Check and
        click Run.
      </div>
    </div>
  );
}
