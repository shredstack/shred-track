import { describe, expect, it } from "vitest";
import {
  numOrNull,
  numOrUndefined,
  rowToBenchmarkMovement,
  rowToBenchmarkPart,
  type CrossfitMovementRow,
  type CrossfitPartRow,
} from "./template-reader";

// These lock the shared benchmark mapper's behavior so a future change to the
// DB row shape or the DTO can't silently alter (or drop) a field — the whole
// point of centralizing the mapping. The explicit return-type annotations on
// the mappers are the compile-time half of this guard; these are the runtime
// half.

function movementRow(
  overrides: Partial<CrossfitMovementRow> = {}
): CrossfitMovementRow {
  return {
    id: "m1",
    crossfitWorkoutId: "w1",
    crossfitWorkoutPartId: "p1",
    crossfitWorkoutBlockId: null,
    movementId: "mv1",
    orderIndex: 0,
    prescribedReps: "5",
    prescribedWeightMale: "225", // numeric → string from PG
    prescribedWeightFemale: "155",
    prescribedCaloriesMale: null,
    prescribedCaloriesFemale: null,
    prescribedDistanceMale: null,
    prescribedDistanceFemale: null,
    prescribedDurationSecondsMale: null,
    prescribedDurationSecondsFemale: null,
    prescribedHeightInches: null,
    prescribedHeightInchesMale: null,
    prescribedHeightInchesFemale: null,
    prescribedWeightMaleBwMultiplier: null,
    prescribedWeightFemaleBwMultiplier: null,
    prescribedWeightPct: null,
    prescribedWeightPctSourcePartId: null,
    tempo: null,
    isMaxReps: false,
    captureDurationPerRound: false,
    isSideCadence: false,
    slotIndex: null,
    repSchemeParsed: null,
    equipmentCount: null,
    rxStandard: null,
    notes: null,
    weightSource: "prescribed",
    createdAt: new Date("2026-01-01T00:00:00Z"),
    movementName: "Deadlift",
    category: "barbell",
    isWeighted: true,
    metricType: "weight",
    // Any columns added to the table later are covered by the spread below so
    // the fixture keeps compiling; the mapper only reads the fields above.
    ...overrides,
  } as CrossfitMovementRow;
}

function partRow(overrides: Partial<CrossfitPartRow> = {}): CrossfitPartRow {
  return {
    id: "p1",
    crossfitWorkoutId: "w1",
    orderIndex: 0,
    label: "Part A",
    workoutType: "amrap",
    timeCapSeconds: null,
    amrapDurationSeconds: 120,
    emomIntervalSeconds: null,
    repScheme: null,
    rounds: null,
    structure: null,
    intervalWorkSeconds: null,
    intervalRestSeconds: null,
    intervalRounds: null,
    sideCadenceIntervalSeconds: null,
    sideCadenceOpenEnded: false,
    roundScoreAggregation: null,
    roundWindowSeconds: null,
    partnerWorkMode: null,
    restAfterSeconds: null,
    suppressTrailingRest: false,
    notes: null,
    estimatedKcalLow: null,
    estimatedKcalHigh: null,
    estimatedKcalConfidence: null,
    scoreType: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  } as CrossfitPartRow;
}

describe("numOrNull / numOrUndefined", () => {
  it("converts PG numeric strings to numbers, preserving absence", () => {
    expect(numOrNull("225")).toBe(225);
    expect(numOrNull(null)).toBeNull();
    expect(numOrUndefined("30.5")).toBe(30.5);
    expect(numOrUndefined(null)).toBeUndefined();
  });
});

describe("rowToBenchmarkMovement", () => {
  it("coerces numeric strings, booleans, and maps blockId", () => {
    const out = rowToBenchmarkMovement(
      movementRow({
        crossfitWorkoutBlockId: "b1",
        prescribedHeightInches: "24",
        isMaxReps: true,
      })
    );
    expect(out.blockId).toBe("b1");
    expect(out.prescribedWeightMale).toBe(225);
    expect(out.prescribedWeightFemale).toBe(155);
    expect(out.prescribedHeightInches).toBe(24);
    expect(out.isMaxReps).toBe(true);
    expect(out.captureDurationPerRound).toBe(false);
    expect(out.category).toBe("barbell");
    expect(out.metricType).toBe("weight");
    expect(out.weightSource).toBe("prescribed");
  });

  it("passes calorie/distance text through unchanged and preserves nulls", () => {
    const out = rowToBenchmarkMovement(
      movementRow({ prescribedCaloriesMale: "23", prescribedWeightMale: null })
    );
    expect(out.prescribedCaloriesMale).toBe("23");
    expect(out.prescribedWeightMale).toBeNull();
  });
});

describe("rowToBenchmarkPart", () => {
  it("maps part fields and attaches movements + blocks", () => {
    const movements = [rowToBenchmarkMovement(movementRow())];
    const blocks = [{ id: "b1", orderIndex: 0, title: "Buy-in" }];
    const out = rowToBenchmarkPart(partRow(), movements, blocks);
    expect(out.workoutType).toBe("amrap");
    expect(out.amrapDurationSeconds).toBe(120);
    expect(out.movements).toBe(movements);
    expect(out.blocks).toBe(blocks);
  });

  it("defaults blocks to an empty array", () => {
    const out = rowToBenchmarkPart(partRow(), []);
    expect(out.blocks).toEqual([]);
  });
});
