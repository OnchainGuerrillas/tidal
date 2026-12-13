"use client";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

type CapabilitySectionProps = {
  title: string;
  tone: "live" | "soon";
  items: string[];
};

function CapabilitySection({ title, tone, items }: CapabilitySectionProps) {
  const toneClasses =
    tone === "live"
      ? "border-emerald-500/30 bg-emerald-500/5 text-emerald-300"
      : "border-tidal-border bg-tidal-card/40 text-tidal-muted";

  return (
    <section className="flex flex-col gap-2">
      <div
        className={`rounded-md border px-2 py-1 text-[10px] font-semibold uppercase tracking-wider ${toneClasses} self-start`}
      >
        {title}
      </div>
      <ul className="flex flex-col gap-1 pl-1 text-[12px] leading-snug text-foreground">
        {items.map((item) => (
          <li key={item} className="flex gap-2">
            <span
              className={
                tone === "live"
                  ? "mt-1.5 inline-block h-1 w-1 shrink-0 rounded-full bg-emerald-400"
                  : "mt-1.5 inline-block h-1 w-1 shrink-0 rounded-full bg-tidal-muted"
              }
            />
            <span>{item}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function WhatsLiveDialog({ compact = false }: { compact?: boolean }) {
  return (
    <Dialog>
      <DialogTrigger
        render={
          <Button
            variant="outline"
            className={
              compact
                ? "h-8 gap-1.5 border-emerald-500/30 bg-emerald-500/5 text-[0.6875rem] text-emerald-300 hover:bg-emerald-500/10"
                : "h-8 gap-1.5 border-emerald-500/30 bg-emerald-500/5 text-[0.6875rem] text-emerald-300 hover:bg-emerald-500/10"
            }
            size="sm"
          />
        }
      >
        <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
        What&rsquo;s live
      </DialogTrigger>
      <DialogContent>
        <DialogHeader className="pr-10">
          <DialogTitle>Tidal alpha — what&rsquo;s testable today</DialogTitle>
          <DialogDescription>
            We&rsquo;re in an alpha state. The list below is honest about what
            you can exercise end-to-end right now versus what&rsquo;s coming.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4 p-1">
          <CapabilitySection
            title="Live on mainnet"
            tone="live"
            items={[
              "Liquid staking — Jito (JitoSOL), BlazeStake (bSOL), Sanctum Infinity (INF), and direct LST-to-LST rotation",
              "Lending & rate-shopping — Kamino (supply, withdraw, borrow, repay, leverage loop) and Jupiter Lend Earn (USDC supply + withdraw)",
              "Swaps — Jupiter Swap across SOL / USDC / USDT / JitoSOL / mSOL / bSOL / INF with capped dynamic priority fees",
              "AI strategist (Gemini 4 Hydrogen & Neon) — scans live yields, wallet balances, and canvas state to synthesize Split/Amount graphs or edit your canvas in place",
              "Pre-Sign Flight Check — review every step, input/output asset, and fee estimate before signing on mainnet",
              "Shareable workflows & live starter templates — export/import tidal.workflow.v1 JSON, share links, and 1-click forkable strategies",
            ]}
          />
          <CapabilitySection
            title="Coming next"
            tone="soon"
            items={[
              "Atomic single-tx Kamino flash-loan leverage loops and collateral swaps",
              "Living Yield Autopilot — visual Trigger & Guardrail nodes with Tide Brief alerts and Telegram notifications",
              "Policy-bounded autonomous execution via Privy delegated signers",
              "Perps & delta-neutral staking yield (Jupiter Perps)",
            ]}
          />
          <p className="rounded-md border border-tidal-border bg-background/30 px-3 py-2 text-[11px] text-tidal-muted">
            Found a bug or have a question?{" "}
            <span className="text-foreground">Just hit the chat panel</span> —
            it&rsquo;s the fastest way to get our attention right now.
          </p>
        </div>
      </DialogContent>
    </Dialog>
  );
}
