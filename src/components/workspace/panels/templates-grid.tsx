"use client";

import { useState } from "react";
import { Check, Clock, GitFork } from "@phosphor-icons/react";

import {
  buildTemplateGraph,
  workspaceTemplates,
  type WorkspaceTemplate,
} from "@/mock-data/workspace/templates";
import { useWorkspace } from "@/providers/workspace-provider";

export function TemplatesGrid() {
  const { workspace, replaceWorkspaceGraph } = useWorkspace();
  const [loadedTemplateId, setLoadedTemplateId] = useState<string | null>(null);

  const handleForkTemplate = (template: WorkspaceTemplate) => {
    const graph = buildTemplateGraph(template);
    if (!graph) return;
    replaceWorkspaceGraph(graph.nodes, graph.edges, workspace.id);
    setLoadedTemplateId(template.id);
    window.setTimeout(() => {
      setLoadedTemplateId((current) =>
        current === template.id ? null : current,
      );
    }, 1800);
  };

  return (
    <div className="tidal-template-grid">
      {workspaceTemplates.map((template) => {
        const isLive = Boolean(template.graphSpec);
        const justLoaded = loadedTemplateId === template.id;

        if (!isLive) {
          return (
            <div
              key={template.id}
              role="group"
              aria-disabled="true"
              aria-label={`${template.title} — coming soon`}
              title="Planned for Sprint 3 — atomic flash-loan composite"
              className="tidal-template-card relative cursor-not-allowed opacity-65"
            >
              <div
                className="tidal-template-card-thumb"
                style={{ backgroundImage: template.accent }}
              />
              <div className="tidal-template-card-body">
                <div className="flex items-start justify-between gap-2">
                  <div className="text-sm font-medium text-foreground">
                    {template.title}
                  </div>
                  <span className="flex shrink-0 items-center gap-1 rounded-md border border-tidal-border bg-tidal-card/80 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-tidal-muted">
                    <Clock weight="bold" className="h-2.5 w-2.5" />
                    Soon
                  </span>
                </div>
                <p className="mt-1 text-[11px] leading-tight text-tidal-muted">
                  {template.subtitle}
                </p>
                <div className="mt-2 flex flex-wrap gap-1">
                  {template.tags.map((tag) => (
                    <span key={tag} className="tidal-template-card-tag">
                      {tag}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          );
        }

        return (
          <button
            key={template.id}
            type="button"
            onClick={() => handleForkTemplate(template)}
            className="tidal-template-card group relative cursor-pointer text-left transition-transform hover:-translate-y-0.5 hover:border-tidal-accent/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tidal-accent"
          >
            <div
              className="tidal-template-card-thumb flex items-end justify-between p-2.5"
              style={{ backgroundImage: template.accent }}
            >
              <span className="rounded bg-black/45 px-1.5 py-0.5 text-[10px] font-medium text-white/90 backdrop-blur-sm">
                {template.riskTier}
              </span>
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold text-emerald-200 ring-1 ring-emerald-400/30">
                {justLoaded ? (
                  <>
                    <Check weight="bold" className="h-2.5 w-2.5" />
                    Loaded
                  </>
                ) : (
                  <>
                    <GitFork weight="bold" className="h-2.5 w-2.5" />
                    Fork to canvas
                  </>
                )}
              </span>
            </div>
            <div className="tidal-template-card-body">
              <div className="flex items-start justify-between gap-2">
                <div className="text-sm font-medium text-foreground group-hover:text-tidal-accent">
                  {template.title}
                </div>
              </div>
              <p className="mt-1 text-[11px] leading-tight text-tidal-muted">
                {template.subtitle}
              </p>
              <div className="mt-2 flex flex-wrap gap-1">
                {template.tags.map((tag) => (
                  <span key={tag} className="tidal-template-card-tag">
                    {tag}
                  </span>
                ))}
              </div>
            </div>
          </button>
        );
      })}
    </div>
  );
}
