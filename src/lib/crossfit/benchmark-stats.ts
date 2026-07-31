import type { RoundScoreAggregation, WorkoutType } from "@/types/crossfit";

export interface ScoreRow {
  scoreId: string;
  sessionId: string | null;
  workoutDate: string;
  division: string;
  timeSeconds: number | null;
  rounds: number | null;
  remainderReps: number | null;
  weightLbs: number | null;
  totalReps: number | null;
  scoreText: string | null;
  hitTimeCap: boolean;
  createdAt: string;
}

// "Best" depends on the workout type. Rules:
//   for_time   → lowest timeSeconds; capped attempts only count if no
//                un-capped attempt exists (a capped time isn't a finish).
//   amrap      → highest totalReps (or rounds*∞ approximation via totalReps);
//                fall back to (rounds, remainderReps) lexicographic.
//   for_load   → highest weightLbs.
//   for_reps,
//   for_calories,
//   tabata     → highest totalReps.
//   max_effort → highest weightLbs (treated like a strength benchmark).
//   emom,
//   other      → most recent attempt.
export function pickBestScore(
  workoutType: WorkoutType,
  rows: ScoreRow[]
): ScoreRow | null {
  if (rows.length === 0) return null;

  const cmpAmrap = (a: ScoreRow, b: ScoreRow) => {
    const aReps = a.totalReps ?? (a.rounds ?? 0) * 1000 + (a.remainderReps ?? 0);
    const bReps = b.totalReps ?? (b.rounds ?? 0) * 1000 + (b.remainderReps ?? 0);
    return bReps - aReps;
  };

  switch (workoutType) {
    case "for_time": {
      const finished = rows.filter(
        (r) => r.timeSeconds != null && !r.hitTimeCap
      );
      const pool = finished.length > 0 ? finished : rows.filter((r) => r.timeSeconds != null);
      if (pool.length === 0) return rows[0];
      return [...pool].sort((a, b) => (a.timeSeconds ?? Infinity) - (b.timeSeconds ?? Infinity))[0];
    }
    case "timed_rounds": {
      // scores.timeSeconds is the pre-computed aggregate (slowest /
      // fastest / sum / average). Lower wins, same as for_time.
      const pool = rows.filter((r) => r.timeSeconds != null);
      if (pool.length === 0) return rows[0];
      return [...pool].sort(
        (a, b) => (a.timeSeconds ?? Infinity) - (b.timeSeconds ?? Infinity)
      )[0];
    }
    case "amrap":
      return [...rows].sort(cmpAmrap)[0];
    case "emom":
      // EMOM scores by one of: load (heaviest weight), rounds, or total reps.
      // Within a single benchmark every score shares the same mode, so a
      // weight-aware comparator that otherwise defers to the reps/rounds rule
      // ranks each mode correctly. Note-only EMOMs have no numeric key → the
      // comparator is a no-op and the first row wins.
      return [...rows].sort((a, b) => {
        if (a.weightLbs != null || b.weightLbs != null) {
          return (b.weightLbs ?? -Infinity) - (a.weightLbs ?? -Infinity);
        }
        return cmpAmrap(a, b);
      })[0];
    case "for_load":
    case "max_effort":
      return [...rows].sort(
        (a, b) => (b.weightLbs ?? -Infinity) - (a.weightLbs ?? -Infinity)
      )[0];
    case "for_reps":
    case "for_calories":
    case "tabata":
      return [...rows].sort(
        (a, b) => (b.totalReps ?? -Infinity) - (a.totalReps ?? -Infinity)
      )[0];
    default:
      return [...rows].sort(
        (a, b) => +new Date(b.createdAt) - +new Date(a.createdAt)
      )[0];
  }
}

// ============================================
// Combined "total reps" scoring (multi-part benchmarks)
//
// Some Hero WODs are scored "for total reps" across several back-to-back
// sections — e.g. Jack's Triangle (2-min max-rep deadlifts → 19-min AMRAP →
// 2-min max-rep deadlifts). The athlete logs one score per section and the
// benchmark's headline is the sum. These helpers turn per-part score rows
// into that single number. Only used when a benchmark's `score_aggregation`
// is "total_reps"; otherwise parts are scored independently (pickBestScore).
// ============================================

// Parse the leading integer out of a prescription string ("4", "21-15-9",
// "max") → 4 / 21 / null. Rep schemes and calorie counts are stored as text
// so a movement can carry a ladder or a note; for reps-per-round we only need
// the per-round count, which is the first number.
function parseLeadingInt(value: string | number | null | undefined): number | null {
  if (value == null) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const match = value.trim().match(/-?\d+/);
  if (!match) return null;
  const n = parseInt(match[0], 10);
  return Number.isFinite(n) ? n : null;
}

// Reps of prescribed work in ONE round of a part — the multiplier for an
// AMRAP/EMOM logged as "rounds + remainder". Sums each movement's prescribed
// reps and calories (calories count as reps in "total reps" scoring, the
// CrossFit convention). Distance/duration-only movements contribute 0.
// Calories are gendered; reps aren't — we take the male value, falling back
// to female, since a "total reps" WOD prescribes the same rep/cal counts to
// both (only load/height differ).
//
// Side-cadence movements are excluded: they run on the part's clock, not
// inside a round, so counting them here would multiply them by the round
// count ("AMRAP 12, every 2:00 do 12 box jumps" scored 4+25 would claim 4×12
// box jumps instead of the 6 sets the clock actually called for).
export function partRepsPerRound(
  movements: Array<{
    prescribedReps?: string | null;
    prescribedCaloriesMale?: string | number | null;
    prescribedCaloriesFemale?: string | number | null;
    isSideCadence?: boolean | null;
  }>
): number {
  let sum = 0;
  for (const m of movements) {
    if (m.isSideCadence) continue;
    const reps = parseLeadingInt(m.prescribedReps);
    if (reps != null) sum += reps;
    const cals =
      parseLeadingInt(m.prescribedCaloriesMale) ??
      parseLeadingInt(m.prescribedCaloriesFemale);
    if (cals != null) sum += cals;
  }
  return sum;
}

// One part's rep contribution to a combined "total reps" session.
//   - explicit totalReps wins (single-movement max-rep parts, for_reps, …)
//   - else rounds * repsPerRound + remainderReps (AMRAP/EMOM logged as R+r)
//   - else remainderReps (a bare rep count logged in the remainder field)
//   - else null (this part wasn't scored)
export function partRepContribution(
  row: Pick<ScoreRow, "totalReps" | "rounds" | "remainderReps">,
  repsPerRound: number | null
): number | null {
  if (row.totalReps != null) return row.totalReps;
  if (row.rounds != null) {
    return row.rounds * (repsPerRound ?? 0) + (row.remainderReps ?? 0);
  }
  if (row.remainderReps != null) return row.remainderReps;
  return null;
}

// Sum of every part's rep contribution for one benchmark session. Returns
// null only when no part was scored at all; a partially-logged session still
// yields a running total (missing parts count as 0) so the athlete sees
// progress rather than a dash.
export function combinedTotalReps(
  parts: Array<{
    row: Pick<ScoreRow, "totalReps" | "rounds" | "remainderReps">;
    repsPerRound: number | null;
  }>
): number | null {
  let total = 0;
  let scoredAny = false;
  for (const p of parts) {
    const contribution = partRepContribution(p.row, p.repsPerRound);
    if (contribution != null) {
      total += contribution;
      scoredAny = true;
    }
  }
  return scoredAny ? total : null;
}

// Format a score row into a short display string suited for the workout type.
//
// `scoreType` is the part-level scoring override (athlete-picked-weight
// feature). When 'load' on an otherwise reps/amrap/intervals part, the
// display flips to show the heaviest weight used — keeping the displayScore
// in sync with `computeSortValue`'s rank key. Default-undefined → legacy
// behavior, so every existing call site keeps working unchanged.
//
// `heaviestAthleteWeightLb` is the fallback when `scoreType === "load"` and
// `score.weightLbs` is null. This happens for athlete-picked-weight parts —
// `scores.weightLbs` is intentionally NOT populated from per-round arrays
// (see scores/route.ts), so callers must pass the derived heaviest weight
// to get a correct display.
export function formatBestScore(
  workoutType: WorkoutType,
  score: ScoreRow,
  scoreType?: "reps" | "load" | null,
  heaviestAthleteWeightLb?: number | null,
  // Timed Rounds — included in the display suffix so an athlete glancing at
  // the leaderboard can tell whether "4:32" is the slowest, fastest, sum or
  // average round. Defaults to 'slowest' (the most common case).
  roundScoreAggregation?: RoundScoreAggregation | null
): string {
  if (score.scoreText) return score.scoreText;
  if (scoreType === "load") {
    if (score.weightLbs != null) return `${score.weightLbs} lb`;
    if (heaviestAthleteWeightLb != null && heaviestAthleteWeightLb > 0) {
      return `${heaviestAthleteWeightLb} lb`;
    }
  }
  switch (workoutType) {
    case "for_time": {
      if (score.timeSeconds == null) return "—";
      const m = Math.floor(score.timeSeconds / 60);
      const s = score.timeSeconds % 60;
      const base = `${m}:${s.toString().padStart(2, "0")}`;
      return score.hitTimeCap ? `${base} (capped)` : base;
    }
    case "timed_rounds": {
      if (score.timeSeconds == null) return "—";
      const m = Math.floor(score.timeSeconds / 60);
      const s = score.timeSeconds % 60;
      const base = `${m}:${s.toString().padStart(2, "0")}`;
      const suffix =
        roundScoreAggregation === "fastest"
          ? "fastest"
          : roundScoreAggregation === "sum"
            ? "total"
            : roundScoreAggregation === "average"
              ? "avg"
              : "slowest";
      return `${base} ${suffix}`;
    }
    case "amrap": {
      if (score.totalReps != null) return `${score.totalReps} reps`;
      if (score.rounds != null) {
        return `${score.rounds}+${score.remainderReps ?? 0}`;
      }
      return "—";
    }
    case "emom": {
      // Load mode is handled above (scoreType === "load" → weight). Here we
      // cover reps mode (total reps) and rounds mode (rounds + remainder).
      if (score.totalReps != null) return `${score.totalReps} reps`;
      if (score.rounds != null) {
        return `${score.rounds}+${score.remainderReps ?? 0}`;
      }
      return "—";
    }
    case "for_load":
    case "max_effort":
      return score.weightLbs != null ? `${score.weightLbs} lb` : "—";
    case "for_reps":
    case "for_calories":
    case "tabata":
      return score.totalReps != null ? `${score.totalReps} reps` : "—";
    default:
      if (score.timeSeconds != null) {
        const m = Math.floor(score.timeSeconds / 60);
        const s = score.timeSeconds % 60;
        return `${m}:${s.toString().padStart(2, "0")}`;
      }
      if (score.totalReps != null) return `${score.totalReps} reps`;
      if (score.weightLbs != null) return `${score.weightLbs} lb`;
      return "—";
  }
}
