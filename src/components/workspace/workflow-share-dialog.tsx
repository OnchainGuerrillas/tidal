"use client";

import { useMemo, useRef, useState } from "react";
import {
  Check,
  Copy,
  DownloadSimple,
  LinkSimple,
  ShareNetwork,
  UploadSimple,
} from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import {
  decodeWorkflowFromUrl,
  encodeWorkflowForUrl,
  hydrateWorkflowGraph,
  parseWorkflow,
  serializeWorkspace,
  type ParseWorkflowResult,
} from "@/lib/workspace/workflow-schema";
import { useWorkspace } from "@/providers/workspace-provider";

type TabMode = "export" | "import";

function parseImportText(raw: string): ParseWorkflowResult | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Accept either a pasted Tidal share URL (`...?workflow=...`) or raw JSON.
  if (trimmed.includes("workflow=")) {
    try {
      const url = new URL(trimmed);
      const param = url.searchParams.get("workflow");
      if (param) return decodeWorkflowFromUrl(param);
    } catch {
      const match = /[?&]workflow=([^&\s]+)/.exec(trimmed);
      if (match?.[1]) return decodeWorkflowFromUrl(decodeURIComponent(match[1]));
    }
  }

  try {
    const parsedJson: unknown = JSON.parse(trimmed);
    return parseWorkflow(parsedJson);
  } catch {
    return { ok: false, error: "Input must be valid tidal.workflow.v1 JSON or a Tidal share link." };
  }
}

export function WorkflowShareDialog() {
  const { workspace, replaceWorkspaceGraph } = useWorkspace();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<TabMode>("export");
  const [copiedKind, setCopiedKind] = useState<"link" | "json" | null>(null);
  const [importText, setImportText] = useState("");
  const [importDone, setImportDone] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const serialized = useMemo(() => serializeWorkspace(workspace), [workspace]);
  const serializedJson = useMemo(
    () => JSON.stringify(serialized, null, 2),
    [serialized],
  );
  const encodedUrlResult = useMemo(
    () => encodeWorkflowForUrl(serialized),
    [serialized],
  );

  const importPreview = useMemo(() => parseImportText(importText), [importText]);

  const markCopied = (kind: "link" | "json") => {
    setCopiedKind(kind);
    window.setTimeout(() => {
      setCopiedKind((current) => (current === kind ? null : current));
    }, 1800);
  };

  const handleCopyShareLink = async () => {
    if (!encodedUrlResult.ok || typeof window === "undefined") return;
    const shareUrl = `${window.location.origin}/?workflow=${encodeURIComponent(encodedUrlResult.encoded)}`;
    await navigator.clipboard.writeText(shareUrl);
    markCopied("link");
  };

  const handleCopyJson = async () => {
    await navigator.clipboard.writeText(serializedJson);
    markCopied("json");
  };

  const handleDownloadJson = () => {
    const slug =
      workspace.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "") || "tidal-workflow";
    const blob = new Blob([serializedJson], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${slug}.tidal.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const handleFileSelected = async (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setImportText(text);
    setImportDone(false);
    event.target.value = "";
  };

  const handleApplyImport = () => {
    if (!importPreview || !importPreview.ok) return;
    const { nodes, edges } = hydrateWorkflowGraph(importPreview.workflow);
    replaceWorkspaceGraph(nodes, edges, workspace.id);
    setImportDone(true);
    window.setTimeout(() => {
      setImportDone(false);
      setImportText("");
      setOpen(false);
    }, 550);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          <button
            type="button"
            className="tidal-workspace-header-chip tidal-workspace-header-chip--interactive gap-1.5"
            aria-label="Share or import workflow"
          />
        }
      >
        <ShareNetwork className="h-3.5 w-3.5 text-tidal-accent" weight="bold" />
        <span>Share</span>
      </DialogTrigger>

      <DialogContent className="sm:max-w-lg">
        <DialogHeader className="pr-8">
          <DialogTitle>Share &amp; Import Workflow</DialogTitle>
          <DialogDescription>
            Export your strategy graph as a shareable link or{" "}
            <span className="font-mono text-[11px] text-foreground">
              tidal.workflow.v1
            </span>{" "}
            JSON, or import one onto this canvas.
          </DialogDescription>
        </DialogHeader>

        <div className="flex gap-1 rounded-lg border border-tidal-border bg-background/40 p-1">
          {(["export", "import"] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              onClick={() => setTab(mode)}
              className={cn(
                "flex-1 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                tab === mode
                  ? "bg-tidal-card text-foreground shadow-sm"
                  : "text-tidal-muted hover:text-foreground",
              )}
            >
              {mode === "export" ? "Export / Share" : "Import Workflow"}
            </button>
          ))}
        </div>

        {tab === "export" ? (
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between rounded-lg border border-tidal-border bg-tidal-card/60 px-3 py-2 text-xs">
              <div>
                <div className="font-medium text-foreground">{workspace.name}</div>
                <div className="text-[11px] text-tidal-muted">
                  {workspace.nodes.length} nodes · {workspace.edges.length} edges
                </div>
              </div>
              <span className="rounded bg-background/60 px-2 py-0.5 font-mono text-[10px] text-tidal-muted">
                v1
              </span>
            </div>

            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant="default"
                disabled={!encodedUrlResult.ok || workspace.nodes.length === 0}
                onClick={() => void handleCopyShareLink()}
                className="gap-1.5"
              >
                {copiedKind === "link" ? (
                  <Check className="h-3.5 w-3.5" weight="bold" />
                ) : (
                  <LinkSimple className="h-3.5 w-3.5" weight="bold" />
                )}
                {copiedKind === "link" ? "Link copied" : "Copy share link"}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={workspace.nodes.length === 0}
                onClick={() => void handleCopyJson()}
                className="gap-1.5"
              >
                {copiedKind === "json" ? (
                  <Check className="h-3.5 w-3.5" weight="bold" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                {copiedKind === "json" ? "JSON copied" : "Copy JSON"}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={workspace.nodes.length === 0}
                onClick={handleDownloadJson}
                className="gap-1.5"
              >
                <DownloadSimple className="h-3.5 w-3.5" />
                Download .json
              </Button>
            </div>

            {!encodedUrlResult.ok ? (
              <p className="text-[11px] text-amber-300">
                {encodedUrlResult.error}
              </p>
            ) : null}

            <pre className="max-h-48 overflow-auto rounded-lg border border-tidal-border bg-background/60 p-3 font-mono text-[10px] leading-relaxed text-tidal-muted">
              {serializedJson}
            </pre>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] text-tidal-muted">
                Paste a Tidal share URL or <span className="font-mono">.tidal.json</span> payload below.
              </p>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                onChange={(e) => void handleFileSelected(e)}
                className="hidden"
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => fileInputRef.current?.click()}
                className="shrink-0 gap-1.5"
              >
                <UploadSimple className="h-3.5 w-3.5" />
                Upload file
              </Button>
            </div>

            <textarea
              value={importText}
              onChange={(e) => {
                setImportText(e.target.value);
                setImportDone(false);
              }}
              placeholder='Paste tidal.workflow.v1 JSON or https://.../?workflow=...'
              rows={6}
              className="w-full rounded-lg border border-tidal-border bg-background/60 p-2.5 font-mono text-[11px] text-foreground placeholder:text-tidal-muted/70 focus:border-tidal-accent focus:outline-none"
            />

            {importPreview ? (
              importPreview.ok ? (
                <div className="flex items-center justify-between rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
                  <span>
                    Valid workflow: <strong>{importPreview.workflow.meta.name}</strong> (
                    {importPreview.workflow.nodes.length} nodes,{" "}
                    {importPreview.workflow.edges.length} edges)
                  </span>
                </div>
              ) : (
                <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-[11px] text-red-200">
                  {importPreview.error}
                </div>
              )
            ) : null}

            <div className="flex items-center justify-end gap-2">
              <Button
                type="button"
                size="sm"
                variant="default"
                disabled={!importPreview || !importPreview.ok}
                onClick={handleApplyImport}
                className="gap-1.5"
              >
                {importDone ? (
                  <>
                    <Check className="h-3.5 w-3.5" weight="bold" />
                    Loaded onto canvas
                  </>
                ) : (
                  "Load onto canvas"
                )}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
