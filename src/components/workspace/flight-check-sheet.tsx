"use client";

import { useMemo } from "react";
import { ShieldCheck, Warning } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useWalletBalances } from "@/hooks/workspace/use-wallet-balances";
import { isDesignMode } from "@/lib/app-mode";
import {
  getAdapterCatalogEntry,
  getSwapAsset,
} from "@/lib/solana/adapter-catalog";
import type { ExecutablePlan } from "@/lib/workspace/derive-executable-plan";
import { topoSort, type AdapterExecutableNode } from "@/lib/workspace/graph-exec";

type FlightCheckSheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  plan: ExecutablePlan;
  walletAddress: string | null;
  isRunning: boolean;
  onConfirmExecute: () => void;
};

type StepSummary = {
  id: string;
  index: number;
  title: string;
  protocol: string;
  inputLabel: string;
  outputAsset: string;
  estimatedTxCount: number;
  riskTag: "Shallows" | "Mid-Depth" | "Deep Water";
};

function estimateTxCount(node: AdapterExecutableNode): number {
  switch (node.catalogItemId) {
    case "kamino-supply-and-borrow":
      return 2;
    case "kamino-repay-and-withdraw":
      return 2;
    case "kamino-leverage-loop": {
      const loops =
        typeof node.widgets.loopCount === "number" ? node.widgets.loopCount : 2;
      return Math.max(2, loops * 3 - 1);
    }
    default:
      return 1;
  }
}

function inferRiskTag(
  catalogItemId: string,
): "Shallows" | "Mid-Depth" | "Deep Water" {
  if (catalogItemId === "kamino-leverage-loop") return "Deep Water";
  if (
    catalogItemId === "kamino-supply-and-borrow" ||
    catalogItemId === "kamino-repay-and-withdraw"
  ) {
    return "Mid-Depth";
  }
  return "Shallows";
}

function formatBaseUnits(amount: bigint, decimals: number): string {
  const divisor = 10n ** BigInt(decimals);
  const whole = amount / divisor;
  const frac = (amount % divisor)
    .toString()
    .padStart(decimals, "0")
    .slice(0, Math.min(4, decimals))
    .replace(/0+$/, "");
  return frac ? `${whole.toString()}.${frac}` : whole.toString();
}

export function FlightCheckSheet({
  open,
  onOpenChange,
  plan,
  walletAddress,
  isRunning,
  onConfirmExecute,
}: FlightCheckSheetProps) {
  const { state: balanceState } = useWalletBalances();

  const { steps, totalEstimatedTxs, safetyWarnings } = useMemo(() => {
    const order = topoSort(plan.nodes, plan.edges) ?? plan.nodes.map((n) => n.id);
    const nodeById = new Map(plan.nodes.map((n) => [n.id, n]));
    const builtSteps: StepSummary[] = [];
    const warnings: string[] = [...plan.warnings];

    let totalSolNeeded = 0n;
    let totalUsdcNeeded = 0n;
    let txTotal = 0;

    for (const nodeId of order) {
      const node = nodeById.get(nodeId);
      if (!node || node.kind !== "adapter") continue;
      const entry = getAdapterCatalogEntry(node.catalogItemId);
      if (!entry) continue;

      const inputSymbol =
        typeof node.widgets.inputAsset === "string" && node.widgets.inputAsset
          ? node.widgets.inputAsset
          : (entry.catalogItem.supportedInputAssets[0] ?? "tokens");
      const outputAsset =
        entry.outputAsset === "selected" &&
        typeof node.widgets.outputAsset === "string" &&
        node.widgets.outputAsset
          ? node.widgets.outputAsset
          : entry.outputAsset;
      const decimals =
        getSwapAsset(inputSymbol)?.decimals ?? entry.inputDecimals;

      const inputLabel =
        node.sourceAmount !== undefined
          ? `${formatBaseUnits(node.sourceAmount, decimals)} ${inputSymbol}`
          : `Upstream ${inputSymbol}`;

      if (node.sourceAmount !== undefined) {
        if (inputSymbol === "SOL") totalSolNeeded += node.sourceAmount;
        if (inputSymbol === "USDC") totalUsdcNeeded += node.sourceAmount;
      }

      const slippageBps = node.widgets.slippageBps;
      if (typeof slippageBps === "number" && slippageBps >= 100) {
        warnings.push(
          `${entry.catalogItem.title}: high slippage tolerance (${(slippageBps / 100).toFixed(2)}%).`,
        );
      }

      const estTxs = estimateTxCount(node);
      txTotal += estTxs;

      builtSteps.push({
        id: node.id,
        index: builtSteps.length + 1,
        title: entry.catalogItem.title,
        protocol: entry.catalogItem.protocolLabel ?? entry.catalogItem.title,
        inputLabel,
        outputAsset,
        estimatedTxCount: estTxs,
        riskTag: inferRiskTag(node.catalogItemId),
      });
    }

    if (balanceState.kind === "ready") {
      // Reserve ~0.005 SOL buffer for tx fees + rent.
      const gasBuffer = 5_000_000n;
      if (
        totalSolNeeded > 0n &&
        totalSolNeeded + gasBuffer > balanceState.balances.sol.rawAmount
      ) {
        warnings.push(
          `SOL balance (${balanceState.balances.sol.displayAmount}) may be insufficient for ${formatBaseUnits(totalSolNeeded, 9)} SOL + network fees.`,
        );
      }
      if (
        totalUsdcNeeded > 0n &&
        totalUsdcNeeded > balanceState.balances.usdc.rawAmount
      ) {
        warnings.push(
          `USDC balance (${balanceState.balances.usdc.displayAmount}) is lower than required ${formatBaseUnits(totalUsdcNeeded, 6)} USDC.`,
        );
      }
    }

    return {
      steps: builtSteps,
      totalEstimatedTxs: txTotal,
      safetyWarnings: warnings,
    };
  }, [plan, balanceState]);

  const hasErrors = plan.errors.length > 0;
  const shortWallet = walletAddress
    ? `${walletAddress.slice(0, 6)}…${walletAddress.slice(-6)}`
    : "No wallet connected";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <ShieldCheck weight="fill" className="h-5 w-5 text-tidal-accent" />
            <DialogTitle>
              {isDesignMode
                ? "Pre-Sign Flight Check (Design Mode)"
                : "Pre-Sign Flight Check — Solana Mainnet"}
            </DialogTitle>
          </div>
          <DialogDescription>
            Review every step and asset leg before signing. Your wallet signs
            each transaction in dependency order.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between rounded-lg border border-tidal-border bg-background/40 px-3 py-2 text-xs">
            <span className="text-tidal-muted">Signer wallet</span>
            <span className="font-mono text-foreground">{shortWallet}</span>
          </div>

          {hasErrors ? (
            <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-300">
              <div className="mb-1 font-medium text-red-200">
                Cannot execute — fix these graph issues first:
              </div>
              <ul className="list-inside list-disc space-y-1">
                {plan.errors.map((err, i) => (
                  <li key={i}>{err}</li>
                ))}
              </ul>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-tidal-muted">
                <span>Execution Steps ({steps.length})</span>
                <span>
                  Est. {totalEstimatedTxs} tx{totalEstimatedTxs === 1 ? "" : "s"}
                </span>
              </div>
              <ol className="flex max-h-60 flex-col gap-2 overflow-y-auto pr-1">
                {steps.map((step) => (
                  <li
                    key={step.id}
                    className="flex items-start justify-between gap-3 rounded-lg border border-tidal-border bg-background/30 px-3 py-2"
                  >
                    <div className="flex items-start gap-2.5">
                      <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-tidal-accent/15 text-[10px] font-semibold text-tidal-accent">
                        {step.index}
                      </span>
                      <div className="flex flex-col gap-0.5">
                        <span className="text-xs font-medium text-foreground">
                          {step.title}
                        </span>
                        <span className="text-[11px] text-tidal-muted">
                          {step.inputLabel} → {step.outputAsset}
                        </span>
                      </div>
                    </div>
                    <div className="flex flex-col items-end gap-1">
                      <span className="rounded-full border border-tidal-border bg-tidal-card px-2 py-0.5 text-[10px] text-tidal-accent">
                        {step.riskTag}
                      </span>
                      <span className="text-[10px] text-tidal-muted">
                        ~{step.estimatedTxCount} tx
                        {step.estimatedTxCount === 1 ? "" : "s"}
                      </span>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          )}

          {safetyWarnings.length > 0 && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200">
              <div className="mb-1 flex items-center gap-1.5 font-medium">
                <Warning weight="fill" className="h-3.5 w-3.5 text-amber-400" />
                <span>Pre-flight advisories</span>
              </div>
              <ul className="list-inside list-disc space-y-1 text-[11px]">
                {safetyWarnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            size="sm"
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button
            size="sm"
            disabled={hasErrors || !walletAddress || isRunning}
            onClick={() => {
              onOpenChange(false);
              onConfirmExecute();
            }}
          >
            {isDesignMode
              ? "Simulate Run"
              : `Sign & Execute (${totalEstimatedTxs} tx${totalEstimatedTxs === 1 ? "" : "s"})`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
