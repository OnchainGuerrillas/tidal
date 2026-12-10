/**
 * Pure yield-math helpers used by adapter strategy nodes to display
 * forward-looking projections. No React, no fetch — feed in numbers,
 * get numbers back. Easy to unit-test, easy to reason about.
 */

/**
 * Multi-year growth multiplier for an already-annualized APY fraction (0.05 = 5%).
 * APY already reflects compounding over 1 year, so projecting for `years` uses
 * (1 + apy)^years rather than e^(apy * years) (which would double-compound).
 *
 *   compoundedReturn(0.05, 1) -> 1.05
 *   compoundedReturn(0.05, 2) -> 1.1025
 */
export function compoundedReturn(apy: number, years: number): number {
  if (!Number.isFinite(apy) || !Number.isFinite(years)) return 1;
  if (apy <= 0 || years <= 0) return 1;
  return Math.pow(1 + apy, years);
}

/**
 * Project a principal forward by `years` at `apy`, returning the
 * principal + accrued interest in the same units as `principal`.
 *
 *   projectCompoundedValue(100, 0.05, 1) -> 105
 */
export function projectCompoundedValue(
  principal: number,
  apy: number,
  years: number,
): number {
  return principal * compoundedReturn(apy, years);
}

/**
 * Geometric series sum: 1 + ltv + ltv² + ... + ltv^(loopCount-1).
 * Tells you how many times your initial collateral expands across N
 * recursive supply-and-borrow loops at a given target LTV.
 *
 * Examples:
 *   leverageFactor(2, 0.5)  -> 1.5     (1 + 0.5)
 *   leverageFactor(3, 0.5)  -> 1.75    (1 + 0.5 + 0.25)
 *   leverageFactor(Infinity, 0.7) -> 3.333... (1/(1-0.7))
 */
export function leverageFactor(loopCount: number, ltv: number): number {
  if (Number.isNaN(loopCount) || !Number.isFinite(ltv)) return 1;
  if (loopCount <= 0) return 1;
  if (ltv <= 0) return 1;
  if (ltv >= 1) return 1 / (1 - 0.99);
  if (loopCount === Infinity) return 1 / (1 - ltv);

  return (1 - Math.pow(ltv, loopCount)) / (1 - ltv);
}

/**
 * Effective net yield on a leveraged supply position.
 *
 *   net = (leverageFactor × supplyApy) − ((leverageFactor − 1) × borrowApy)
 */
export function effectiveLeveragedYield(
  supplyApy: number,
  borrowApy: number,
  leverageFactor_: number,
): number {
  if (
    !Number.isFinite(supplyApy) ||
    !Number.isFinite(borrowApy) ||
    !Number.isFinite(leverageFactor_)
  ) {
    return 0;
  }
  return leverageFactor_ * supplyApy - (leverageFactor_ - 1) * borrowApy;
}

export function formatPercent(value: number, fractionDigits = 2): string {
  if (!Number.isFinite(value)) return "—";
  return `${(value * 100).toFixed(fractionDigits)}%`;
}

export function formatUsd(value: number): string {
  if (!Number.isFinite(value)) return "—";
  if (Math.abs(value) < 0.01) return `$${value.toFixed(4)}`;
  if (Math.abs(value) >= 1000) {
    return `$${value.toLocaleString("en-US", {
      maximumFractionDigits: 2,
      minimumFractionDigits: 2,
    })}`;
  }
  return `$${value.toFixed(2)}`;
}
