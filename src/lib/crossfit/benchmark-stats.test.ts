import { describe, expect, it } from "vitest";
import {
  pickBestScore,
  partRepsPerRound,
  partRepContribution,
  combinedTotalReps,
  type ScoreRow,
} from "./benchmark-stats";

// pickBestScore is the WOD-benchmark PR surface (Fran time, Grace load,
// Cindy reps, …). The "best" is always derived as the max/min across every
// attempt, so a manually-entered benchmark and PRs detected off daily
// workouts coexist and a later *worse* attempt can never override the best.
// These tests pin that guarantee.

const row = (overrides: Partial<ScoreRow>): ScoreRow => ({
  scoreId: "s",
  sessionId: "sess",
  workoutDate: "2026-04-01",
  division: "rx",
  timeSeconds: null,
  rounds: null,
  remainderReps: null,
  weightLbs: null,
  totalReps: null,
  scoreText: null,
  hitTimeCap: false,
  createdAt: "2026-04-01T00:00:00.000Z",
  ...overrides,
});

describe("pickBestScore — best is never overridden by a worse attempt", () => {
  it("for_time: a slower attempt logged later doesn't beat the faster best", () => {
    const best = pickBestScore("for_time", [
      row({ scoreId: "fast", timeSeconds: 180, createdAt: "2026-04-01T00:00:00Z" }),
      row({ scoreId: "slow", timeSeconds: 240, createdAt: "2026-07-01T00:00:00Z" }),
    ]);
    expect(best?.scoreId).toBe("fast");
  });

  it("for_time: a capped attempt never beats a real finish", () => {
    const best = pickBestScore("for_time", [
      row({ scoreId: "finish", timeSeconds: 300, hitTimeCap: false }),
      row({ scoreId: "capped", timeSeconds: 200, hitTimeCap: true }),
    ]);
    expect(best?.scoreId).toBe("finish");
  });

  it("for_load: a lighter attempt doesn't override the heavier best", () => {
    const best = pickBestScore("for_load", [
      row({ scoreId: "heavy", weightLbs: 405 }),
      row({ scoreId: "light", weightLbs: 315 }),
    ]);
    expect(best?.scoreId).toBe("heavy");
  });

  it("amrap: fewer reps don't override the higher best", () => {
    const best = pickBestScore("amrap", [
      row({ scoreId: "more", totalReps: 320 }),
      row({ scoreId: "fewer", totalReps: 280 }),
    ]);
    expect(best?.scoreId).toBe("more");
  });

  it("is order-independent — the worse attempt loses regardless of position", () => {
    const worseFirst = pickBestScore("for_load", [
      row({ scoreId: "light", weightLbs: 315 }),
      row({ scoreId: "heavy", weightLbs: 405 }),
    ]);
    expect(worseFirst?.scoreId).toBe("heavy");
  });
});

// Combined "total reps" scoring, worked against Jack's Triangle:
//   Part A: 2-min AMRAP max-rep deadlifts
//   Part B: 19-min AMRAP of 4 pull-ups / 11 box jumps / 13 push-ups / 23-cal
//           bike  → 4 + 11 + 13 + 23 = 51 reps per round
//   Part C: 2-min AMRAP max-rep deadlifts
// A sample session of 28 / (3 rounds + 15) / 18 sums to
//   28 + (3*51 + 15) + 18 = 28 + 168 + 18 = 214 reps.
describe("partRepsPerRound", () => {
  it("sums prescribed reps and calories across a round", () => {
    expect(
      partRepsPerRound([
        { prescribedReps: "4" },
        { prescribedReps: "11" },
        { prescribedReps: "13" },
        { prescribedCaloriesMale: "23", prescribedCaloriesFemale: "23" },
      ])
    ).toBe(51);
  });

  it("falls back to the female calorie count when male is absent", () => {
    expect(
      partRepsPerRound([{ prescribedCaloriesFemale: "20" }])
    ).toBe(20);
  });

  it("ignores non-countable (distance/duration) movements", () => {
    expect(
      partRepsPerRound([{ prescribedReps: null }, { prescribedReps: "max" }])
    ).toBe(0);
  });

  it("reads the leading number out of a ladder rep scheme", () => {
    expect(partRepsPerRound([{ prescribedReps: "21-15-9" }])).toBe(21);
  });
});

describe("partRepContribution", () => {
  it("uses explicit totalReps for a max-rep part (Part A: 28 deadlifts)", () => {
    expect(
      partRepContribution({ totalReps: 28, rounds: null, remainderReps: null }, null)
    ).toBe(28);
  });

  it("expands rounds+remainder with reps-per-round (Part B: 3+15 @ 51)", () => {
    expect(
      partRepContribution({ totalReps: null, rounds: 3, remainderReps: 15 }, 51)
    ).toBe(168);
  });

  it("treats a bare remainder as reps when there are no rounds", () => {
    expect(
      partRepContribution({ totalReps: null, rounds: null, remainderReps: 18 }, 51)
    ).toBe(18);
  });

  it("returns null for an unscored part", () => {
    expect(
      partRepContribution({ totalReps: null, rounds: null, remainderReps: null }, 51)
    ).toBeNull();
  });
});

describe("combinedTotalReps", () => {
  it("sums Jack's Triangle to 214 reps", () => {
    const total = combinedTotalReps([
      { row: { totalReps: 28, rounds: null, remainderReps: null }, repsPerRound: null },
      { row: { totalReps: null, rounds: 3, remainderReps: 15 }, repsPerRound: 51 },
      { row: { totalReps: 18, rounds: null, remainderReps: null }, repsPerRound: null },
    ]);
    expect(total).toBe(214);
  });

  it("still totals a partially-logged session (missing parts count as 0)", () => {
    const total = combinedTotalReps([
      { row: { totalReps: 28, rounds: null, remainderReps: null }, repsPerRound: null },
      { row: { totalReps: null, rounds: null, remainderReps: null }, repsPerRound: 51 },
      { row: { totalReps: 18, rounds: null, remainderReps: null }, repsPerRound: null },
    ]);
    expect(total).toBe(46);
  });

  it("returns null when nothing was scored", () => {
    const total = combinedTotalReps([
      { row: { totalReps: null, rounds: null, remainderReps: null }, repsPerRound: null },
    ]);
    expect(total).toBeNull();
  });
});
