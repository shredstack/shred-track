/**
 * Convert a finish time into a field percentile using a precomputed
 * quantile table (`hyrox_public_finish_quantiles`).
 *
 * `quantileTimes[i]` is the finish time at quantile i (0..100), so the array is
 * ascending. Returns the share of the field (0–100) finishing at or faster than
 * `finishSeconds`, linearly interpolated between adjacent quantiles — the same
 * thing as `COUNT(*) FILTER (WHERE finish <= t) / COUNT(*)` over the raw rows,
 * without needing the raw rows.
 *
 * Returns null when there is no distribution to compare against.
 */
export function percentileFromQuantiles(
  quantileTimes: readonly number[],
  finishSeconds: number,
): number | null {
  const last = quantileTimes.length - 1;
  if (last < 1) return null;

  if (finishSeconds < quantileTimes[0]) return 0;
  if (finishSeconds >= quantileTimes[last]) return 100;

  // Largest i with quantileTimes[i] <= finishSeconds
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (quantileTimes[mid] <= finishSeconds) lo = mid;
    else hi = mid;
  }

  const span = quantileTimes[hi] - quantileTimes[lo];
  const frac = span > 0 ? (finishSeconds - quantileTimes[lo]) / span : 0;
  return ((lo + frac) / last) * 100;
}
