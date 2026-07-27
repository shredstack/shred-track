// ---------------------------------------------------------------------------
// Endurance benchmarks: shared helpers
// ---------------------------------------------------------------------------
//
// One benchmark template per endurance-applicable monostructural movement
// (Run, Row, SkiErg, Bike), anchored via crossfit_workouts.endurance_movement_id.
// The "fastest time per distance" views are derived at query time — there are
// no stored PR rows, exactly like the weightlifting rep-max system.
//
// A qualifying effort is a for_time (or timed_rounds) part whose SOLE movement
// is the endurance movement, scored in distance. The distance is the fixed
// prescription (e.g. 1600 m); the time (scores.timeSeconds, lower is better)
// is the score. A run buried among other movements is never attributed, the
// same guard weightlifting uses (exactly one for_load part + one movement).
//
// Unification: row & ski erg map to HYROX stations ("Rowing" / "SkiErg"), so
// this module also reads hyrox_station_benchmarks and merges them into the
// same distance buckets. The reverse — surfacing CrossFit efforts in the HYROX
// portal — reuses deriveEnduranceEfforts from /api/hyrox/benchmarks. Result: a
// row/ski effort logged in either portal shows up in both.
//
// See weightlifting-benchmarks.ts — this is its time-direction twin.

import { and, eq, inArray } from "drizzle-orm";
import {
  crossfitWorkoutMovements,
  crossfitWorkoutParts,
  crossfitWorkouts,
  hyroxStationBenchmarks,
  movements,
  scores,
  workoutSessions,
} from "@/db/schema";
import { computeWorkoutFingerprint } from "@/lib/crossfit/fingerprint";
import { buildFingerprintInput } from "@/lib/crossfit/upsert-template";
import {
  ENDURANCE_BUCKETS,
  KIND_TO_HYROX_STATION,
  enduranceKindForMovement,
  parseDistanceMeters,
  snapToBucket,
  type EnduranceKind,
} from "@/lib/crossfit/endurance-buckets";
import type { DB } from "@/db";
import type {
  BenchmarkAttempt,
  EnduranceDistanceVariant,
} from "@/types/crossfit";

// Re-export the pure bucket helpers so server callers can import everything
// from this module. Client components import them from endurance-buckets.ts
// directly (no DB dependency).
export {
  ENDURANCE_BUCKETS,
  ENDURANCE_MOVEMENT_KINDS,
  KIND_TO_HYROX_STATION,
  enduranceKindForMovement,
  parseDistanceMeters,
  snapToBucket,
  type EnduranceKind,
  type DistanceBucket,
} from "@/lib/crossfit/endurance-buckets";

// A Drizzle transaction object exposes the same query surface as the db
// client for our purposes. Helpers accept either.
type TxOrDb = DB | Parameters<Parameters<DB["transaction"]>[0]>[0];

// ---------------------------------------------------------------------------
// Effort readers
// ---------------------------------------------------------------------------

// A single distance-attributed time effort, already snapped to a bucket.
export interface EnduranceEffort {
  scoreId: string; // synthetic for HYROX ("hyrox:<id>") and per-round ("<id>:rN")
  sessionId: string | null;
  workoutDate: string; // YYYY-MM-DD
  division: string;
  timeSeconds: number;
  hitTimeCap: boolean;
  distanceMeters: number; // the snapped bucket, not the raw prescription
  source: string | null;
  notes: string | null;
  createdAt: string;
}

// Derive endurance efforts from the athlete's CrossFit history for one
// movement. Only single-movement for_time / timed_rounds parts qualify (a run
// among other movements isn't a clean single-distance effort). timed_rounds
// with per-round durations contributes one effort per round at the per-round
// prescribed distance — so "Run 400m × 4" yields four 400 m data points.
export async function deriveEnduranceEfforts(
  tx: TxOrDb,
  userId: string,
  movementId: string,
  kind: EnduranceKind
): Promise<EnduranceEffort[]> {
  const rows = await tx
    .select({
      scoreId: scores.id,
      sessionId: scores.workoutSessionId,
      workoutDate: workoutSessions.workoutDate,
      source: workoutSessions.source,
      division: scores.division,
      timeSeconds: scores.timeSeconds,
      hitTimeCap: scores.hitTimeCap,
      roundDurationsSeconds: scores.roundDurationsSeconds,
      notes: scores.notes,
      createdAt: scores.createdAt,
      partId: crossfitWorkoutParts.id,
      partWorkoutType: crossfitWorkoutParts.workoutType,
      prescribedDistanceMale: crossfitWorkoutMovements.prescribedDistanceMale,
      prescribedDistanceFemale:
        crossfitWorkoutMovements.prescribedDistanceFemale,
      prescribedReps: crossfitWorkoutMovements.prescribedReps,
    })
    .from(scores)
    .innerJoin(
      workoutSessions,
      eq(workoutSessions.id, scores.workoutSessionId)
    )
    .innerJoin(
      crossfitWorkoutParts,
      eq(crossfitWorkoutParts.id, scores.crossfitWorkoutPartId)
    )
    .innerJoin(
      crossfitWorkoutMovements,
      eq(
        crossfitWorkoutMovements.crossfitWorkoutPartId,
        crossfitWorkoutParts.id
      )
    )
    .where(
      and(
        eq(scores.userId, userId),
        inArray(crossfitWorkoutParts.workoutType, ["for_time", "timed_rounds"]),
        eq(crossfitWorkoutMovements.movementId, movementId)
      )
    );

  if (rows.length === 0) return [];

  // Exclude multi-movement parts: the part's time is only attributable to this
  // movement when it is the sole movement on the part. This count query is
  // deliberately NOT filtered by movementId — it counts EVERY movement on each
  // candidate part so a part carrying our movement plus any other is rejected.
  const partIds = [...new Set(rows.map((r) => r.partId))];
  const countRows = await tx
    .select({
      partId: crossfitWorkoutMovements.crossfitWorkoutPartId,
    })
    .from(crossfitWorkoutMovements)
    .where(inArray(crossfitWorkoutMovements.crossfitWorkoutPartId, partIds));
  const countByPart = new Map<string, number>();
  for (const c of countRows) {
    countByPart.set(c.partId, (countByPart.get(c.partId) ?? 0) + 1);
  }

  const efforts: EnduranceEffort[] = [];
  for (const r of rows) {
    if ((countByPart.get(r.partId) ?? 0) !== 1) continue;

    const meters = parseDistanceMeters(
      r.prescribedDistanceMale ?? r.prescribedDistanceFemale ?? r.prescribedReps
    );
    if (meters == null) continue;
    const bucket = snapToBucket(kind, meters);
    if (!bucket) continue;

    const base = {
      sessionId: r.sessionId,
      workoutDate: r.workoutDate,
      division: r.division,
      source: r.source,
      notes: r.notes,
      createdAt: r.createdAt.toISOString(),
      distanceMeters: bucket.meters,
    };

    const roundDurations = r.roundDurationsSeconds;
    if (
      r.partWorkoutType === "timed_rounds" &&
      Array.isArray(roundDurations) &&
      roundDurations.length > 0
    ) {
      roundDurations.forEach((sec, idx) => {
        if (sec == null || sec <= 0) return;
        efforts.push({
          ...base,
          scoreId: `${r.scoreId}:r${idx}`,
          timeSeconds: sec,
          hitTimeCap: false,
        });
      });
    } else if (r.timeSeconds != null && r.timeSeconds > 0) {
      efforts.push({
        ...base,
        scoreId: r.scoreId,
        timeSeconds: r.timeSeconds,
        hitTimeCap: r.hitTimeCap,
      });
    }
  }
  return efforts;
}

// Derive endurance efforts from the athlete's HYROX station benchmarks for a
// kind. Only row & ski bridge to a HYROX station. Legacy rows with a null
// distance assume the canonical 1 km station distance.
export async function deriveHyroxEnduranceEfforts(
  tx: TxOrDb,
  userId: string,
  kind: EnduranceKind
): Promise<EnduranceEffort[]> {
  const station = KIND_TO_HYROX_STATION[kind];
  if (!station) return [];

  const rows = await tx
    .select({
      id: hyroxStationBenchmarks.id,
      timeSeconds: hyroxStationBenchmarks.timeSeconds,
      distanceMeters: hyroxStationBenchmarks.distanceMeters,
      loggedAt: hyroxStationBenchmarks.loggedAt,
      source: hyroxStationBenchmarks.source,
      notes: hyroxStationBenchmarks.notes,
    })
    .from(hyroxStationBenchmarks)
    .where(
      and(
        eq(hyroxStationBenchmarks.userId, userId),
        eq(hyroxStationBenchmarks.station, station)
      )
    );

  const efforts: EnduranceEffort[] = [];
  for (const r of rows) {
    if (r.timeSeconds == null || r.timeSeconds <= 0) continue;
    const bucket = snapToBucket(kind, r.distanceMeters ?? 1000);
    if (!bucket) continue;
    const loggedAt = r.loggedAt ?? new Date(0);
    efforts.push({
      scoreId: `hyrox:${r.id}`,
      sessionId: null,
      workoutDate: loggedAt.toISOString().slice(0, 10),
      division: "rx",
      timeSeconds: r.timeSeconds,
      hitTimeCap: false,
      distanceMeters: bucket.meters,
      source: r.source ? `hyrox:${r.source}` : "hyrox",
      notes: r.notes,
      createdAt: loggedAt.toISOString(),
    });
  }
  return efforts;
}

// ---------------------------------------------------------------------------
// "Best per distance" — like pickBestPerRepTarget but min-time, capped-excluded
// ---------------------------------------------------------------------------

// Bucket efforts by distance and return the fastest (lowest time) per bucket.
// Capped attempts are excluded — a capped run/row didn't cover the distance,
// so its time doesn't correspond to it. Ties break to the older workoutDate so
// matching a PR doesn't steal the original PR's date.
export function pickBestPerDistance(
  efforts: EnduranceEffort[]
): Map<number, EnduranceEffort> {
  const best = new Map<number, EnduranceEffort>();
  for (const e of efforts) {
    if (e.hitTimeCap) continue;
    if (!Number.isFinite(e.timeSeconds) || e.timeSeconds <= 0) continue;
    const cur = best.get(e.distanceMeters);
    if (
      !cur ||
      e.timeSeconds < cur.timeSeconds ||
      (e.timeSeconds === cur.timeSeconds && e.workoutDate < cur.workoutDate)
    ) {
      best.set(e.distanceMeters, e);
    }
  }
  return best;
}

function effortToAttempt(e: EnduranceEffort, isPR: boolean): BenchmarkAttempt {
  return {
    scoreId: e.scoreId,
    sessionId: e.sessionId,
    workoutDate: e.workoutDate,
    division: e.division,
    timeSeconds: e.timeSeconds,
    rounds: null,
    remainderReps: null,
    weightLbs: null,
    totalReps: null,
    scoreText: null,
    hitTimeCap: e.hitTimeCap,
    notes: e.notes,
    createdAt: e.createdAt,
    isPR,
    source: e.source,
  };
}

// Full per-distance variant list for one endurance movement, merging CrossFit
// efforts + bridged HYROX station benchmarks. One variant per canonical bucket
// (empty variants included so the tabs UI can prompt "log this distance").
export async function computeEnduranceVariants(
  tx: TxOrDb,
  userId: string,
  movementId: string,
  movementCanonicalName: string
): Promise<EnduranceDistanceVariant[]> {
  const kind = enduranceKindForMovement(movementCanonicalName);
  if (!kind) return [];

  const [cf, hx] = await Promise.all([
    deriveEnduranceEfforts(tx, userId, movementId, kind),
    deriveHyroxEnduranceEfforts(tx, userId, kind),
  ]);
  const all = [...cf, ...hx];
  const best = pickBestPerDistance(all);

  const attemptsByDist = new Map<number, EnduranceEffort[]>();
  for (const e of all) {
    const list = attemptsByDist.get(e.distanceMeters) ?? [];
    list.push(e);
    attemptsByDist.set(e.distanceMeters, list);
  }

  return ENDURANCE_BUCKETS[kind].map((b) => {
    const list = (attemptsByDist.get(b.meters) ?? []).sort(
      (a, z) =>
        z.workoutDate.localeCompare(a.workoutDate) ||
        z.createdAt.localeCompare(a.createdAt)
    );
    const prEffort = best.get(b.meters) ?? null;
    return {
      distanceMeters: b.meters,
      label: b.label,
      attempts: list.map((e) =>
        effortToAttempt(e, prEffort != null && e.scoreId === prEffort.scoreId)
      ),
      pr: prEffort
        ? {
            timeSeconds: prEffort.timeSeconds,
            workoutDate: prEffort.workoutDate,
            scoreId: prEffort.scoreId,
          }
        : null,
    };
  });
}

// ---------------------------------------------------------------------------
// Upsert: ensure an endurance benchmark template exists for a movement
// ---------------------------------------------------------------------------

interface MovementSeed {
  id: string;
  canonicalName: string;
}

// Idempotent upsert of the single system template anchored to `movement.id`
// (one for_time part, one movement). Mirrors ensureWeightliftingBenchmark.
// Wrap callers in a transaction so readers never see a half-built benchmark.
export async function ensureEnduranceBenchmark(
  tx: TxOrDb,
  movement: MovementSeed
): Promise<string> {
  const [existing] = await tx
    .select({ id: crossfitWorkouts.id })
    .from(crossfitWorkouts)
    .where(
      and(
        eq(crossfitWorkouts.enduranceMovementId, movement.id),
        eq(crossfitWorkouts.isSystem, true),
        eq(crossfitWorkouts.isBenchmark, true)
      )
    )
    .limit(1);

  // Content fingerprint: one for_time part with one movement. Stable across
  // movements (only the movementId varies), unique per movement.
  const fingerprint = computeWorkoutFingerprint(
    buildFingerprintInput({
      title: movement.canonicalName,
      scope: { kind: "system" },
      workoutType: "for_time",
      isBenchmark: true,
      isSystem: true,
      parts: [
        {
          workoutType: "for_time",
          movements: [{ movementId: movement.id }],
        },
      ],
    })
  );

  const description = `Endurance benchmark for ${movement.canonicalName} — track your fastest time at each distance.`;

  let templateId: string;
  if (existing) {
    templateId = existing.id;
    await tx
      .update(crossfitWorkouts)
      .set({
        title: movement.canonicalName,
        description,
        workoutType: "for_time",
        category: "endurance",
        repScheme: null,
        isSystem: true,
        isBenchmark: true,
        enduranceMovementId: movement.id,
        contentFingerprint: fingerprint,
        updatedAt: new Date(),
      })
      .where(eq(crossfitWorkouts.id, templateId));

    // Rebuild parts + movements idempotently (cascade clears movement rows).
    await tx
      .delete(crossfitWorkoutParts)
      .where(eq(crossfitWorkoutParts.crossfitWorkoutId, templateId));
  } else {
    const [inserted] = await tx
      .insert(crossfitWorkouts)
      .values({
        title: movement.canonicalName,
        description,
        workoutType: "for_time",
        category: "endurance",
        repScheme: null,
        isSystem: true,
        isBenchmark: true,
        enduranceMovementId: movement.id,
        contentFingerprint: fingerprint,
      })
      .returning({ id: crossfitWorkouts.id });
    templateId = inserted.id;
  }

  const [part] = await tx
    .insert(crossfitWorkoutParts)
    .values({
      crossfitWorkoutId: templateId,
      orderIndex: 0,
      workoutType: "for_time",
    })
    .returning({ id: crossfitWorkoutParts.id });

  await tx.insert(crossfitWorkoutMovements).values({
    crossfitWorkoutId: templateId,
    crossfitWorkoutPartId: part.id,
    movementId: movement.id,
    orderIndex: 0,
  });

  // Flag the movement so the browse guard in GET /api/benchmarks (which filters
  // on isEnduranceBenchmark) surfaces this template. Setting it here — rather
  // than only in the seed — keeps the invariant "a benchmark template exists ⇒
  // its movement is flagged" true for every caller of this helper.
  await tx
    .update(movements)
    .set({ isEnduranceBenchmark: true })
    .where(eq(movements.id, movement.id));

  return templateId;
}
