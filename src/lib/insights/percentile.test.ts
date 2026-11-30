import { describe, expect, it } from "vitest";
import { percentileFromQuantiles } from "./percentile";

// 101 quantiles of a uniform 3600s..5600s field → quantile i = 3600 + 20i
const uniform = Array.from({ length: 101 }, (_, i) => 3600 + 20 * i);

describe("percentileFromQuantiles", () => {
  it("returns null without a usable distribution", () => {
    expect(percentileFromQuantiles([], 4000)).toBeNull();
    expect(percentileFromQuantiles([4000], 4000)).toBeNull();
  });

  it("clamps to 0 below the fastest and 100 at/after the slowest", () => {
    expect(percentileFromQuantiles(uniform, 3000)).toBe(0);
    expect(percentileFromQuantiles(uniform, 5600)).toBe(100);
    expect(percentileFromQuantiles(uniform, 9000)).toBe(100);
  });

  it("hits exact quantiles", () => {
    expect(percentileFromQuantiles(uniform, 3600)).toBe(0);
    expect(percentileFromQuantiles(uniform, 4600)).toBe(50);
    expect(percentileFromQuantiles(uniform, 5000)).toBe(70);
  });

  it("interpolates between quantiles", () => {
    expect(percentileFromQuantiles(uniform, 4610)).toBeCloseTo(50.5, 10);
  });

  it("handles flat runs of equal quantile times", () => {
    const flat = [100, 200, 200, 200, 300];
    // Largest quantile index at or below 200 is 3 of 4 → 75%
    expect(percentileFromQuantiles(flat, 200)).toBe(75);
    expect(percentileFromQuantiles(flat, 250)).toBeCloseTo(87.5, 10);
  });
});
