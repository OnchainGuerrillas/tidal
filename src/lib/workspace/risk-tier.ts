import type { PreferenceProfile, RiskAppetiteLabel } from "@/mock-data/shell/types";
import type { RiskTier } from "@/lib/solana/types";

export type RiskTierFilter = RiskTier | "all";

const TIER_ORDER: Record<RiskTier, number> = {
  shallows: 1,
  "mid-depth": 2,
  "deep-water": 3,
};

export function riskAppetiteToTier(label: RiskAppetiteLabel | undefined): RiskTierFilter {
  switch (label) {
    case "Low Risk":
      return "shallows";
    case "Medium Risk":
      return "mid-depth";
    case "High Risk":
      return "deep-water";
    case "Show me options for all":
    default:
      return "all";
  }
}

export function getActiveRiskTierFilter(profile: PreferenceProfile): RiskTierFilter {
  const checked = profile.riskOptions.find((option) => option.checked);
  return riskAppetiteToTier(checked?.label);
}

/**
 * Progressive risk filtering: Shallows allows Shallows only; Mid-Depth allows
 * Shallows + Mid-Depth; Deep Water or "all" allows all tiers.
 */
export function isRiskTierAllowed(
  itemTier: RiskTier,
  allowedMaxTier: RiskTierFilter,
): boolean {
  if (allowedMaxTier === "all") return true;
  return TIER_ORDER[itemTier] <= TIER_ORDER[allowedMaxTier];
}

export function formatRiskTierLabel(tier: RiskTierFilter): string {
  switch (tier) {
    case "shallows":
      return "Shallows";
    case "mid-depth":
      return "Mid-Depth";
    case "deep-water":
      return "Deep Water";
    case "all":
      return "All tiers";
  }
}
