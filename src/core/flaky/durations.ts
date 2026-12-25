/** Nearest-rank percentile (p in 0..1); null for no values. */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  // The epsilon keeps float noise in p * n (e.g. 114.00000000000001) from skipping a rank.
  const rank = Math.max(1, Math.ceil(p * sorted.length - 1e-9));
  return sorted[rank - 1] ?? null;
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const hi = sorted[mid] ?? 0;
  return sorted.length % 2 === 1 ? hi : ((sorted[mid - 1] ?? 0) + hi) / 2;
}

/** 03 §2.6: slow when p95 > 3 × the suite median p95. */
export const isSlow = (p95: number, suiteMedianP95: number | null): boolean =>
  suiteMedianP95 !== null && p95 > 3 * suiteMedianP95;
