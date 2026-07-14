// ---------------------------------------------------------------------------
// Shared read-side mapping for crossfit_workout templates (parts + movements).
//
// Every surface that reads a benchmark/workout template out of the DB used to
// hand-roll its own `.select({...})` column list AND its own row→DTO `.map()`.
// That duplication is how a Smart Builder field silently vanished on one route
// but not another (a column left out of one select → dropped, then wiped on
// the next edit-save).
//
// This module removes the two failure modes:
//   1. `crossfitMovementColumns` selects EVERY movement column via
//      getTableColumns(), so a new DB column can never be "forgotten" in a
//      query — consumers select the full set and ignore what they don't need.
//   2. `rowToBenchmarkMovement` / `rowToBenchmarkPart` are the single, EXPLICITLY
//      TYPED mappers for the benchmark DTO. Add a required field to
//      BenchmarkMovement/BenchmarkWorkoutPart and the compiler flags the mapper
//      here — one place — instead of it silently dropping at runtime.
//
// Consumers whose wire shape genuinely differs (session-reader's display shape,
// the gym builder-rehydration endpoint) keep their own mappers but should build
// them from `crossfitMovementColumns` + the transform helpers below, so at least
// the column selection can't drift.
// ---------------------------------------------------------------------------

import { asc, eq, getTableColumns, inArray, type InferSelectModel } from "drizzle-orm";
import { db } from "@/db";
import {
  crossfitWorkoutBlocks,
  crossfitWorkoutMovements,
  crossfitWorkoutParts,
  movements,
} from "@/db/schema";
import type {
  BenchmarkMovement,
  BenchmarkWorkoutBlock,
  BenchmarkWorkoutPart,
  IntervalRoundSpec,
  MovementCategory,
  MovementMetricType,
  PartScoreType,
  RoundScoreAggregation,
  WeightSource,
  WorkoutPartStructure,
  WorkoutType,
} from "@/types/crossfit";

// Drizzle select fragment: ALL crossfit_workout_movements columns plus the
// movement-library fields every renderer needs (name + how it's measured).
// Use as `db.select(crossfitMovementColumns).from(crossfitWorkoutMovements)
//   .innerJoin(movements, eq(movements.id, crossfitWorkoutMovements.movementId))`.
// Because the movement columns come from getTableColumns(), adding a column to
// the table automatically flows through here — nothing to update per consumer.
export const crossfitMovementColumns = {
  ...getTableColumns(crossfitWorkoutMovements),
  movementName: movements.canonicalName,
  category: movements.category,
  isWeighted: movements.isWeighted,
  metricType: movements.metricType,
};

// The row shape produced by `crossfitMovementColumns`: every movement column
// (inferred from the table so it can't drift) plus the four joined fields.
export type CrossfitMovementRow = InferSelectModel<
  typeof crossfitWorkoutMovements
> & {
  movementName: string;
  category: string;
  isWeighted: boolean;
  metricType: string;
};

// Parts are read with a bare `.select()` (all columns), so the full table
// model is the row shape.
export type CrossfitPartRow = InferSelectModel<typeof crossfitWorkoutParts>;

// --- Transform helpers (DB row value → DTO value) --------------------------

// Postgres `numeric` columns come back as strings; the benchmark DTO exposes
// them as numbers. Null stays null.
export function numOrNull(value: string | number | null): number | null {
  return value != null ? Number(value) : null;
}

// Same, but collapsing absent values to `undefined` (session-reader's
// convention). Kept here so both conventions share one implementation.
export function numOrUndefined(
  value: string | number | null
): number | undefined {
  return value != null ? Number(value) : undefined;
}

// --- Benchmark DTO mappers -------------------------------------------------

// One movement row → BenchmarkMovement. Explicitly typed so a new required
// field on BenchmarkMovement fails the build here rather than dropping at
// runtime. Enum-ish text columns are cast (the DB stores valid values; the
// column types are plain `text`).
export function rowToBenchmarkMovement(m: CrossfitMovementRow): BenchmarkMovement {
  return {
    id: m.id,
    movementId: m.movementId,
    movementName: m.movementName,
    orderIndex: m.orderIndex,
    blockId: m.crossfitWorkoutBlockId,
    category: m.category as MovementCategory,
    isWeighted: m.isWeighted,
    metricType: m.metricType as MovementMetricType,
    prescribedReps: m.prescribedReps,
    prescribedWeightMale: numOrNull(m.prescribedWeightMale),
    prescribedWeightFemale: numOrNull(m.prescribedWeightFemale),
    prescribedCaloriesMale: m.prescribedCaloriesMale,
    prescribedCaloriesFemale: m.prescribedCaloriesFemale,
    prescribedDistanceMale: m.prescribedDistanceMale,
    prescribedDistanceFemale: m.prescribedDistanceFemale,
    prescribedDurationSecondsMale: m.prescribedDurationSecondsMale,
    prescribedDurationSecondsFemale: m.prescribedDurationSecondsFemale,
    prescribedHeightInches: numOrNull(m.prescribedHeightInches),
    prescribedHeightInchesMale: numOrNull(m.prescribedHeightInchesMale),
    prescribedHeightInchesFemale: numOrNull(m.prescribedHeightInchesFemale),
    prescribedWeightMaleBwMultiplier: numOrNull(
      m.prescribedWeightMaleBwMultiplier
    ),
    prescribedWeightFemaleBwMultiplier: numOrNull(
      m.prescribedWeightFemaleBwMultiplier
    ),
    prescribedWeightPct: numOrNull(m.prescribedWeightPct),
    prescribedWeightPctSourcePartId: m.prescribedWeightPctSourcePartId,
    tempo: m.tempo,
    isMaxReps: !!m.isMaxReps,
    captureDurationPerRound: !!m.captureDurationPerRound,
    isSideCadence: !!m.isSideCadence,
    slotIndex: m.slotIndex,
    equipmentCount: m.equipmentCount,
    rxStandard: m.rxStandard,
    notes: m.notes,
    weightSource: m.weightSource as WeightSource,
  };
}

// Fetch the block rows for a set of benchmark templates, grouped by part id,
// ready to hand to `rowToBenchmarkPart`. Returned empty for benchmarks with no
// blocks (the common case). Both benchmark routes share this so a part's block
// groupings round-trip through the admin editor instead of being dropped.
export async function fetchBenchmarkBlocksByPart(
  benchmarkIds: string[]
): Promise<Map<string, BenchmarkWorkoutBlock[]>> {
  const byPart = new Map<string, BenchmarkWorkoutBlock[]>();
  if (benchmarkIds.length === 0) return byPart;
  const rows = await db
    .select({
      id: crossfitWorkoutBlocks.id,
      crossfitWorkoutPartId: crossfitWorkoutBlocks.crossfitWorkoutPartId,
      orderIndex: crossfitWorkoutBlocks.orderIndex,
      title: crossfitWorkoutBlocks.title,
    })
    .from(crossfitWorkoutBlocks)
    .innerJoin(
      crossfitWorkoutParts,
      eq(crossfitWorkoutParts.id, crossfitWorkoutBlocks.crossfitWorkoutPartId)
    )
    .where(inArray(crossfitWorkoutParts.crossfitWorkoutId, benchmarkIds))
    .orderBy(asc(crossfitWorkoutBlocks.orderIndex));
  for (const b of rows) {
    const list = byPart.get(b.crossfitWorkoutPartId) ?? [];
    list.push({ id: b.id, orderIndex: b.orderIndex, title: b.title });
    byPart.set(b.crossfitWorkoutPartId, list);
  }
  return byPart;
}

// One part row + its already-mapped movements (and optional blocks) →
// BenchmarkWorkoutPart. `blocks` defaults to [] to match the benchmark routes,
// which don't hydrate block rows.
export function rowToBenchmarkPart(
  p: CrossfitPartRow,
  partMovements: BenchmarkMovement[],
  blocks: BenchmarkWorkoutBlock[] = []
): BenchmarkWorkoutPart {
  return {
    id: p.id,
    orderIndex: p.orderIndex,
    label: p.label,
    workoutType: p.workoutType as WorkoutType,
    timeCapSeconds: p.timeCapSeconds,
    amrapDurationSeconds: p.amrapDurationSeconds,
    emomIntervalSeconds: p.emomIntervalSeconds,
    repScheme: p.repScheme,
    rounds: p.rounds,
    structure: p.structure as WorkoutPartStructure | null,
    intervalWorkSeconds: p.intervalWorkSeconds,
    intervalRestSeconds: p.intervalRestSeconds,
    intervalRounds: p.intervalRounds as IntervalRoundSpec[] | null,
    sideCadenceIntervalSeconds: p.sideCadenceIntervalSeconds,
    sideCadenceOpenEnded: p.sideCadenceOpenEnded,
    scoreType: p.scoreType as PartScoreType | null,
    roundScoreAggregation: p.roundScoreAggregation as RoundScoreAggregation | null,
    roundWindowSeconds: p.roundWindowSeconds,
    notes: p.notes,
    movements: partMovements,
    blocks,
  };
}
