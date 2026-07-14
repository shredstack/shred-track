import type { MovementMetricType } from "@/types/crossfit";

// ============================================
// Part rep-scheme → movement metric routing
// ============================================
//
// A part's shared "rep scheme" (e.g. "21-15-9") is really a per-round count.
// Which prescribed field that count lands in depends on how the movement is
// scored: reps for a thruster, calories for a rower, meters for a run. This
// mirrors the free-text parser's library-driven re-routing
// (workout-parser.ts) so the builder and the parser agree on the convention.
//
// Calorie- and distance-scored movements store the scheme verbatim in their
// text `prescribed_calories_*` / `prescribed_distance_*` columns, which the
// scoring engine already walks per round (see score-decomposition.ts
// `walkScheme`). So "21-15-9 Cal Row" round-trips as a genuine calorie scheme.

export type SchemeMetric = "reps" | "calories" | "distance";

// Minimal movement shape the routing helpers read from. Kept structural so
// both the builder's WorkoutBuilderMovement and any lighter DTO satisfy it.
export interface SchemeRoutableMovement {
  metricType: MovementMetricType;
  supportedMetricTypes?: MovementMetricType[] | null;
  prescribedReps?: string | null;
  prescribedCaloriesMale?: string | null;
  prescribedCaloriesFemale?: string | null;
  prescribedDistanceMale?: string | null;
  prescribedDistanceFemale?: string | null;
}

// Which metric a shared part scheme should populate for the given supported
// metrics. Reps wins when supported — that also covers weighted movements
// scored by completing reps at a load (a for_load "5x5" or "10-10-7-7"
// deadlift wave). Otherwise calories, otherwise distance. Returns null for
// duration-only movements (Rest, Plank): a count scheme there is a
// prescription mistake the caller can surface.
export function resolveSchemeMetric(
  supported: MovementMetricType[]
): SchemeMetric | null {
  if (supported.includes("reps") || supported.includes("weight")) return "reps";
  if (supported.includes("calories")) return "calories";
  if (supported.includes("distance")) return "distance";
  return null;
}

// The metric types a movement supports, preferring the explicit
// `supportedMetricTypes` list and falling back to its single `metricType`
// for rows that predate the backfill.
export function supportedMetricsFor(
  mov: SchemeRoutableMovement
): MovementMetricType[] {
  if (mov.supportedMetricTypes && mov.supportedMetricTypes.length > 0) {
    return mov.supportedMetricTypes;
  }
  return [mov.metricType];
}

// Where this movement's part scheme lands (or null if it can't take one).
export function schemeMetricForMovement(
  mov: SchemeRoutableMovement
): SchemeMetric | null {
  return resolveSchemeMetric(supportedMetricsFor(mov));
}

// The value currently held in the movement's scheme field for the given
// metric (male side for gendered metrics), trimmed.
export function schemeFieldValue(
  mov: SchemeRoutableMovement,
  metric: SchemeMetric
): string {
  if (metric === "calories") return (mov.prescribedCaloriesMale ?? "").trim();
  if (metric === "distance") return (mov.prescribedDistanceMale ?? "").trim();
  return (mov.prescribedReps ?? "").trim();
}

// True when the movement is carrying the part's shared scheme (or nothing) in
// its scheme field — i.e. it hasn't been given a divergent per-movement
// prescription. An empty field counts as inheriting so a freshly-added
// movement adopts the scheme.
export function isInheritingScheme(
  mov: SchemeRoutableMovement,
  scheme: string
): boolean {
  const metric = schemeMetricForMovement(mov);
  if (!metric) return false;
  const current = schemeFieldValue(mov, metric);
  return current === "" || current === scheme.trim();
}

// Return a copy of the movement with `scheme` written into its routed field.
// Duration-only movements are returned unchanged (there's nowhere to put it).
// Gendered metrics seed both sides with the same scheme; the user can adjust
// the female side afterward.
export function withSchemeApplied<T extends SchemeRoutableMovement>(
  mov: T,
  scheme: string
): T {
  const metric = schemeMetricForMovement(mov);
  if (!metric) return mov;
  if (metric === "calories") {
    return {
      ...mov,
      prescribedCaloriesMale: scheme,
      prescribedCaloriesFemale: scheme,
    };
  }
  if (metric === "distance") {
    return {
      ...mov,
      prescribedDistanceMale: scheme,
      prescribedDistanceFemale: scheme,
    };
  }
  return { ...mov, prescribedReps: scheme };
}
