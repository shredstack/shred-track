// Tests for the side-cadence split and the AMRAP decomposition that depends
// on it. The driving example throughout is "Double Under Domination":
//
//   AMRAP 12:00 — 24 Double-Unders + 12 Toes-to-Bar
//   Every 2:00 (from 0:00) — 12 Box Jumps
//
// A score of "4 + 25" on that workout means 4 full rounds of the DU/T2B
// couplet plus 25 reps into the 5th — and, independently, 6 sets of box jumps,
// because the box jumps are prescribed against the clock, not the rounds.

import { describe, expect, it } from "vitest";
import {
  hasSideCadence,
  sideCadenceClockSeconds,
  sideCadenceSetCount,
  splitSideCadence,
} from "./side-cadence";
import {
  decomposeAmrapScore,
  genderAffectsDecomposition,
} from "./score-decomposition";
import { partRepsPerRound } from "./benchmark-stats";
import type {
  WorkoutPartDisplay,
  WorkoutMovementDisplay,
  ScoreDisplay,
} from "@/types/crossfit";

function mov(
  id: string,
  movementName: string,
  overrides: Partial<WorkoutMovementDisplay> = {}
): WorkoutMovementDisplay {
  return {
    id,
    movementId: `canonical-${id}`,
    movementName,
    category: "gymnastics",
    orderIndex: 0,
    workoutBlockId: null,
    isWeighted: false,
    metricType: "reps",
    ...overrides,
  } as WorkoutMovementDisplay;
}

function duDomination(
  overrides: Partial<WorkoutPartDisplay> = {}
): WorkoutPartDisplay {
  return {
    id: "part-1",
    orderIndex: 0,
    label: null,
    workoutType: "amrap",
    amrapDurationSeconds: 720,
    timeCapSeconds: null,
    sideCadenceIntervalSeconds: 120,
    sideCadenceOpenEnded: false,
    blocks: [],
    movements: [
      mov("m-du", "Double-Under", { prescribedReps: "24", orderIndex: 0 }),
      mov("m-t2b", "Toes-to-Bar", { prescribedReps: "12", orderIndex: 1 }),
      mov("m-bj", "Box Jump", {
        prescribedReps: "12",
        orderIndex: 2,
        isSideCadence: true,
      }),
    ],
    ...overrides,
  } as WorkoutPartDisplay;
}

describe("splitSideCadence", () => {
  it("separates the cadence movements from the main task, preserving order", () => {
    const { main, cadence } = splitSideCadence(duDomination().movements);
    expect(main.map((m) => m.movementName)).toEqual([
      "Double-Under",
      "Toes-to-Bar",
    ]);
    expect(cadence.map((m) => m.movementName)).toEqual(["Box Jump"]);
  });

  it("leaves everything in `main` when nothing is flagged", () => {
    const { main, cadence } = splitSideCadence([
      mov("a", "Thruster"),
      mov("b", "Pull-Up"),
    ]);
    expect(main).toHaveLength(2);
    expect(cadence).toHaveLength(0);
  });
});

describe("hasSideCadence", () => {
  it("is true when an interval is set and a movement is flagged onto it", () => {
    expect(hasSideCadence(duDomination())).toBe(true);
  });

  it("is false when the interval is set but no movement is flagged — a\n     half-finished authoring state must not blank the movement list", () => {
    const part = duDomination();
    part.movements = part.movements.map((m) => ({
      ...m,
      isSideCadence: false,
    }));
    expect(hasSideCadence(part)).toBe(false);
  });

  it("is false when a movement is flagged but no interval was entered", () => {
    expect(
      hasSideCadence(duDomination({ sideCadenceIntervalSeconds: undefined }))
    ).toBe(false);
  });
});

describe("sideCadenceSetCount", () => {
  it("counts the 0:00 set — 12:00 on a 2:00 cadence is 6 sets, not 5", () => {
    expect(sideCadenceSetCount(duDomination())).toBe(6);
  });

  it("rounds up when the clock isn't a multiple of the interval", () => {
    // 13:00 → sets at 0/2/4/6/8/10/12.
    expect(
      sideCadenceSetCount(duDomination({ amrapDurationSeconds: 780 }))
    ).toBe(7);
  });

  it("returns null for an open-ended cadence (depends on the athlete)", () => {
    expect(
      sideCadenceSetCount(duDomination({ sideCadenceOpenEnded: true }))
    ).toBeNull();
  });

  it("returns null when there's no clock to count against", () => {
    expect(
      sideCadenceSetCount(duDomination({ amrapDurationSeconds: undefined }))
    ).toBeNull();
  });

  it("falls back to the time cap off an AMRAP (e.g. a capped for_time)", () => {
    const part = duDomination({
      workoutType: "for_time",
      amrapDurationSeconds: undefined,
      timeCapSeconds: 600,
    });
    expect(sideCadenceClockSeconds(part)).toBe(600);
    expect(sideCadenceSetCount(part)).toBe(5);
  });
});

describe("partRepsPerRound", () => {
  it("excludes side-cadence movements from the round multiplier", () => {
    // 24 DU + 12 T2B = 36. The 12 box jumps belong to the clock, not a round.
    expect(partRepsPerRound(duDomination().movements)).toBe(36);
  });
});

describe("decomposeAmrapScore with a side cadence", () => {
  const score = { rounds: 4, remainderReps: 25 } as ScoreDisplay;

  it("walks rounds over the main movements only", () => {
    const d = decomposeAmrapScore(duDomination(), score, "F");
    expect(d).not.toBeNull();
    expect(d!.completedRounds).toBe(4);
    for (const r of d!.rounds.filter((r) => r.full)) {
      expect(r.movements.map((m) => m.movementName)).toEqual([
        "Double-Under",
        "Toes-to-Bar",
      ]);
    }
  });

  it("drains the remainder across the main movements — 25 = 24 DU + 1 T2B", () => {
    const d = decomposeAmrapScore(duDomination(), score, "F")!;
    const partial = d.rounds.find((r) => !r.full)!;
    expect(partial.movements).toEqual([
      expect.objectContaining({
        movementName: "Double-Under",
        prescribed: 24,
        completed: 24,
      }),
      expect.objectContaining({
        movementName: "Toes-to-Bar",
        prescribed: 12,
        completed: 1,
      }),
    ]);
    expect(d.partialMovementName).toBe("Toes-to-Bar");
    expect(d.partialReps).toBe(1);
  });

  it("keeps the cadence out of per-movement round totals", () => {
    const d = decomposeAmrapScore(duDomination(), score, "F")!;
    expect(d.perMovementTotals.map((t) => t.movementName)).toEqual([
      "Double-Under",
      "Toes-to-Bar",
    ]);
    // 4 full rounds + the partial: 4×24 + 24 = 120 DU, 4×12 + 1 = 49 T2B.
    expect(d.perMovementTotals.find((t) => t.movementName === "Double-Under")!.total).toBe(120);
    expect(d.perMovementTotals.find((t) => t.movementName === "Toes-to-Bar")!.total).toBe(49);
  });

  it("reports the cadence off the clock — 6 sets × 12 = 72 box jumps,\n     independent of the 4 rounds scored", () => {
    const d = decomposeAmrapScore(duDomination(), score, "F")!;
    expect(d.sideCadence).toEqual({
      intervalSeconds: 120,
      sets: 6,
      movements: [
        {
          workoutMovementId: "m-bj",
          movementName: "Box Jump",
          perSet: 12,
          total: 72,
          unit: "reps",
        },
      ],
    });
  });

  it("gives the same cadence total for a different score — the clock, not\n     the rounds, sets it", () => {
    const big = decomposeAmrapScore(
      duDomination(),
      { rounds: 8, remainderReps: 0 } as ScoreDisplay,
      "F"
    )!;
    expect(big.sideCadence!.movements[0].total).toBe(72);
  });

  it("leaves `total` null when the cadence is open-ended", () => {
    const d = decomposeAmrapScore(
      duDomination({ sideCadenceOpenEnded: true }),
      score,
      "F"
    )!;
    expect(d.sideCadence!.sets).toBeNull();
    expect(d.sideCadence!.movements[0]).toMatchObject({
      perSet: 12,
      total: null,
    });
  });

  it("omits the cadence block entirely on a plain AMRAP", () => {
    const plain = duDomination({ sideCadenceIntervalSeconds: undefined });
    plain.movements = plain.movements.map((m) => ({
      ...m,
      isSideCadence: false,
    }));
    const d = decomposeAmrapScore(plain, score, "F")!;
    expect(d.sideCadence).toBeUndefined();
    expect(d.perMovementTotals).toHaveLength(3);
  });

  it("returns null when every movement is a cadence movement — there is no\n     main task to walk rounds over", () => {
    const part = duDomination();
    part.movements = part.movements.map((m) => ({
      ...m,
      isSideCadence: true,
    }));
    expect(decomposeAmrapScore(part, score, "F")).toBeNull();
  });
});

describe("genderAffectsDecomposition", () => {
  const score = { rounds: 4, remainderReps: 25 } as ScoreDisplay;

  it("is false when the whole part prescribes the same work to both sides", () => {
    expect(genderAffectsDecomposition(duDomination(), score)).toBe(false);
  });

  it("is true when a MAIN movement is gendered", () => {
    const part = duDomination();
    part.movements = [
      mov("m-cal", "Echo Bike", {
        metricType: "calories",
        prescribedCaloriesMale: "20",
        prescribedCaloriesFemale: "16",
      }),
      part.movements[2], // the box-jump cadence
    ];
    expect(genderAffectsDecomposition(part, score)).toBe(true);
  });

  it("is true when only the CADENCE movement is gendered — the cadence is\n     kept out of perMovementTotals, so it needs its own comparison or the\n     'set your gender' nudge silently never fires", () => {
    // "AMRAP 12: 24 DU + 12 T2B, every 2:00 do 15/12 cal Assault Bike" —
    // identical main task for both sides, gendered cadence target.
    const part = duDomination();
    part.movements = [
      part.movements[0],
      part.movements[1],
      mov("m-bike", "Assault Bike", {
        isSideCadence: true,
        metricType: "calories",
        prescribedCaloriesMale: "15",
        prescribedCaloriesFemale: "12",
      }),
    ];

    // Precondition: the main task really is identical across sides, so the
    // old perMovementTotals-only comparison would have returned false.
    const m = decomposeAmrapScore(part, score, "M")!;
    const f = decomposeAmrapScore(part, score, "F")!;
    expect(m.perMovementTotals).toEqual(f.perMovementTotals);
    // ...while the rendered cadence numbers genuinely differ: 6 × 15 vs 6 × 12.
    expect(m.sideCadence!.movements[0].total).toBe(90);
    expect(f.sideCadence!.movements[0].total).toBe(72);

    expect(genderAffectsDecomposition(part, score)).toBe(true);
  });

  it("is false when a cadence movement carries only one side's value — both\n     sides fall back to the same number, so a nudge would be noise", () => {
    const part = duDomination();
    part.movements = [
      part.movements[0],
      part.movements[1],
      mov("m-bike", "Assault Bike", {
        isSideCadence: true,
        metricType: "calories",
        prescribedCaloriesMale: "15",
      }),
    ];
    expect(genderAffectsDecomposition(part, score)).toBe(false);
  });
});
