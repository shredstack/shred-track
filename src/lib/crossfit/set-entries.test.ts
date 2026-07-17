import { describe, expect, it } from "vitest";
import { qualifyingTopSetWeight } from "@/lib/crossfit/set-entries";
import type { SetEntry } from "@/types/crossfit";

describe("qualifyingTopSetWeight", () => {
  it("returns the heaviest set that met its prescription", () => {
    // Entries are index-aligned with the scheme's set positions.
    const entries: SetEntry[] = [
      { weight: 155, reps: 3 },
      { weight: 175, reps: 2 },
      { weight: 205, reps: 1 },
    ];
    expect(qualifyingTopSetWeight(entries, "3-2-1")).toBe(205);
  });

  it("excludes a failed rep (reps: 0) even when it is the heaviest weight", () => {
    // Sarah's case: a 3-3-2-2-1-1-1-1 ladder where the heaviest final single
    // failed. The score is the heaviest COMPLETED single (205), not the 225
    // she missed.
    const entries: SetEntry[] = [
      { weight: 135, reps: 3 },
      { weight: 155, reps: 3 },
      { weight: 165, reps: 2 },
      { weight: 175, reps: 2 },
      { weight: 190, reps: 1 },
      { weight: 200, reps: 1 },
      { weight: 205, reps: 1 },
      { weight: 225, reps: 0 },
    ];
    expect(qualifyingTopSetWeight(entries, "3-3-2-2-1-1-1-1")).toBe(205);
  });

  it("excludes a set logged below its prescribed reps from the score", () => {
    // 3-3-3-3, last set only made 2 → not part of the top-set score.
    const entries: SetEntry[] = [
      { weight: 185, reps: 3 },
      { weight: 205, reps: 3 },
      { weight: 215, reps: 2 },
    ];
    expect(qualifyingTopSetWeight(entries, "3-3-3-3")).toBe(205);
  });

  it("treats a set with no logged reps as having hit the prescription", () => {
    const entries: SetEntry[] = [{ weight: 225 }, { weight: 205 }];
    expect(qualifyingTopSetWeight(entries, "5-5-5")).toBe(225);
  });

  it("counts every completed set when the scheme is unknown", () => {
    const entries: SetEntry[] = [
      { weight: 225, reps: 2 },
      { weight: 200, reps: 1 },
    ];
    expect(qualifyingTopSetWeight(entries, null)).toBe(225);
  });

  it("does not let a failed set win via the no-qualifier fallback", () => {
    // Every set fell short of prescription AND the top one failed. The failed
    // set (0 reps) must never be the fallback score — the 205 two-rep does.
    const entries: SetEntry[] = [
      { weight: 205, reps: 2 },
      { weight: 225, reps: 0 },
    ];
    expect(qualifyingTopSetWeight(entries, "3-3")).toBe(205);
  });

  it("returns 0 when every set is a failed lift", () => {
    const entries: SetEntry[] = [
      { weight: 225, reps: 0 },
      { weight: 230, reps: 0 },
    ];
    expect(qualifyingTopSetWeight(entries, "1-1")).toBe(0);
  });
});
