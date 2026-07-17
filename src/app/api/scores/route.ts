import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import {
  communityMemberships,
  crossfitWorkoutMovements,
  crossfitWorkoutParts,
  crossfitWorkouts,
  familyMembers,
  scores,
  scoreMovementDetails,
  workoutSessions,
} from "@/db/schema";
import { and, eq, desc, asc, inArray } from "drizzle-orm";
import { getSessionUser } from "@/lib/session";
import {
  normalizeSetEntries,
  qualifyingTopSetWeight,
} from "@/lib/crossfit/set-entries";
import { validateAndAggregateRoundDurations } from "@/lib/crossfit/round-aggregation";
import { invalidateCrossfitInsightsCache } from "@/lib/crossfit/insights/cache";
import type { SetEntry } from "@/types/crossfit";
import { computeScoreEstimate } from "@/lib/calories/orchestrator";
import { workingWeightFromSetData } from "@/lib/calories/one-rep-max";
import { buildAppleHealthMetadata } from "@/lib/apple-health/build-metadata";
import { refreshStrengthForMovement } from "@/lib/crossfit/strength-updater";
import type { SuggestedWeightMethod } from "@/db/schema";

// ============================================
// Request types
// ============================================

interface SuggestedWeightSnapshotInput {
  lowLb: number;
  highLb: number;
  confidence?: "high" | "medium" | "low" | null;
  method?: SuggestedWeightMethod | null;
}

interface MovementDetailInput {
  workoutMovementId: string;
  wasRx?: boolean;
  actualWeight?: number;
  actualReps?: string;
  modification?: string;
  substitutionMovementId?: string;
  // Accept either the canonical shape or the legacy number[] for backward
  // compatibility — old clients that haven't shipped yet may still send it.
  setEntries?: Array<SetEntry | number>;
  actualDurationSeconds?: number;
  actualHeightInches?: number;
  actualRepsPerRound?: number[];
  actualDurationSecondsPerRound?: number[];
  actualWeightLbsPerRound?: number[];
  notes?: string;
  // Snapshot of the suggestion that was on screen when the athlete picked
  // their weight. Display + analytics only — never used to override the
  // actual logged weight. See suggested_working_weight_and_template_history_spec.md.
  suggestedWeight?: SuggestedWeightSnapshotInput;
}

interface ScorePostBody {
  // In the unified schema `workoutId` is the workout_sessions.id (the
  // session.id that GET returns post-cutover). The field name is preserved
  // for client backwards-compat; it stops being a `workouts.id` once the
  // legacy table is dropped. `workoutPartId` is a crossfit_workout_parts.id.
  workoutId?: string;
  workoutPartId?: string;
  // Dependents (family_memberships): account holder logging on behalf
  // of a dependent. When set, the row's user_id is the dependent's id
  // (must be a family_members.dependent_user_id of the caller in the
  // session's gym). When null, the row's user_id is the caller.
  forUserId?: string;
  division: "rx" | "scaled" | "rx_plus";
  timeSeconds?: number;
  rounds?: number;
  remainderReps?: number;
  weightLbs?: number;
  totalReps?: number;
  scoreText?: string;
  hitTimeCap?: boolean;
  notes?: string;
  rpe?: number;
  woreVest?: boolean;
  vestWeightLb?: number;
  // Per-round durations for a timed_rounds part. Length must equal the
  // part's `rounds` value. The server computes the aggregate per the part's
  // roundScoreAggregation and writes it to scores.timeSeconds so the
  // leaderboard's ascending-time sort works without special-case math.
  roundDurationsSeconds?: number[];
  // For partner parts in `single_at_a_time` mode — one entry per athlete.
  // The primary score column carries the aggregate (sum or other rule).
  perAthleteResults?: { athleteLabel: string; value: number }[];
  // Live-logger bracket. When omitted, the calorie estimator falls back to
  // the score's own time fields and (last resort) the part's time cap.
  startedAt?: string;
  endedAt?: string;
  movementDetails?: MovementDetailInput[];
  // Legacy name used by client before multi-part landed.
  movementScalings?: MovementDetailInput[];
}

// GET /api/scores — list user's scores
//
// `?workoutId=X` filters to a single session's scores. Post-cutover the
// param is a workout_sessions.id (the field name is preserved for client
// backwards-compat). The no-param list joins through workout_sessions +
// crossfit_workouts for the title/type/date columns the history feed
// shows.
export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const workoutId = req.nextUrl.searchParams.get("workoutId");

  const rows = workoutId
    ? await db
        .select()
        .from(scores)
        .where(eq(scores.workoutSessionId, workoutId))
        .orderBy(desc(scores.createdAt))
    : await db
        .select({
          id: scores.id,
          // Wire-field name kept as `workoutId` for client backwards-compat;
          // post-cutover this carries the workout_sessions.id.
          workoutId: scores.workoutSessionId,
          workoutPartId: scores.crossfitWorkoutPartId,
          division: scores.division,
          timeSeconds: scores.timeSeconds,
          rounds: scores.rounds,
          remainderReps: scores.remainderReps,
          weightLbs: scores.weightLbs,
          totalReps: scores.totalReps,
          scoreText: scores.scoreText,
          hitTimeCap: scores.hitTimeCap,
          notes: scores.notes,
          rpe: scores.rpe,
          createdAt: scores.createdAt,
          // Session title override wins, fall back to template title.
          workoutTitle: crossfitWorkouts.title,
          sessionTitle: workoutSessions.title,
          workoutType: crossfitWorkouts.workoutType,
          workoutDate: workoutSessions.workoutDate,
        })
        .from(scores)
        .innerJoin(
          workoutSessions,
          eq(workoutSessions.id, scores.workoutSessionId)
        )
        .innerJoin(
          crossfitWorkouts,
          eq(crossfitWorkouts.id, workoutSessions.crossfitWorkoutId)
        )
        .where(eq(scores.userId, user.id))
        .orderBy(desc(scores.createdAt))
        .limit(50);

  // Collapse the session-title override into the workoutTitle the client
  // expects.
  const shaped = Array.isArray(rows)
    ? rows.map((r) => {
        if ("sessionTitle" in r) {
          const { sessionTitle, workoutTitle, ...rest } = r;
          return { ...rest, workoutTitle: sessionTitle ?? workoutTitle };
        }
        return r;
      })
    : rows;
  return NextResponse.json(shaped);
}

// POST /api/scores — log a score against a workout session + template part.
//
// Unified-schema cutover: `workoutId` in the body resolves to a
// `workout_sessions.id`; `workoutPartId` resolves to a
// `crossfit_workout_parts.id`. Legacy clients that only send `workoutId`
// auto-resolve to the session's template's first part. The score row
// itself is written with `workoutSessionId` + `crossfitWorkoutPartId`
// populated and the legacy `workoutId` / `workoutPartId` columns left
// null (a separate migration drops the NOT NULL on the legacy column).
export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await req.json()) as ScorePostBody;
  const { workoutId: rawSessionId, workoutPartId: rawPartId, division } = body;

  if (!division) {
    return NextResponse.json({ error: "division is required" }, { status: 400 });
  }

  // Resolve sessionId + part-id (now a crossfit_workout_parts.id). A
  // legacy client that sends only sessionId gets auto-resolved to the
  // session's template's first part.
  let workoutSessionId = rawSessionId;
  let crossfitWorkoutPartId = rawPartId;

  if (!crossfitWorkoutPartId) {
    if (!workoutSessionId) {
      return NextResponse.json(
        { error: "workoutPartId or workoutId is required" },
        { status: 400 }
      );
    }
    const [session] = await db
      .select({ crossfitWorkoutId: workoutSessions.crossfitWorkoutId })
      .from(workoutSessions)
      .where(eq(workoutSessions.id, workoutSessionId))
      .limit(1);
    if (!session?.crossfitWorkoutId) {
      return NextResponse.json(
        { error: "Session has no template (warm-up / stretching cannot be scored)" },
        { status: 400 }
      );
    }
    const [firstPart] = await db
      .select({ id: crossfitWorkoutParts.id })
      .from(crossfitWorkoutParts)
      .where(eq(crossfitWorkoutParts.crossfitWorkoutId, session.crossfitWorkoutId))
      .orderBy(asc(crossfitWorkoutParts.orderIndex))
      .limit(1);
    if (!firstPart) {
      return NextResponse.json(
        { error: "Template has no parts" },
        { status: 400 }
      );
    }
    crossfitWorkoutPartId = firstPart.id;
  } else if (!workoutSessionId) {
    // A part id was supplied but no session id. The part belongs to a
    // template; we need the SESSION the athlete logged this score against,
    // not just the template. Without a session context (e.g. a benchmark
    // score with no day attached) we can't write a valid row — that's an
    // unsupported flow in the unified schema (every score is tied to a
    // dated session). Return a clear error.
    return NextResponse.json(
      { error: "workoutId (session id) is required" },
      { status: 400 }
    );
  }

  // Resolve effective user_id. "Log for" override (spec §8) lets an
  // account holder log scores on behalf of a dependent in the same gym.
  let effectiveUserId = user.id;
  if (body.forUserId && body.forUserId !== user.id) {
    const [s] = await db
      .select({ communityId: workoutSessions.communityId })
      .from(workoutSessions)
      .where(eq(workoutSessions.id, workoutSessionId!))
      .limit(1);
    if (!s?.communityId) {
      return NextResponse.json(
        { error: "Can only log for a dependent in a gym workout" },
        { status: 400 }
      );
    }
    const [link] = await db
      .select({ id: familyMembers.id })
      .from(familyMembers)
      .where(
        and(
          eq(familyMembers.accountHolderUserId, user.id),
          eq(familyMembers.dependentUserId, body.forUserId),
          eq(familyMembers.communityId, s.communityId)
        )
      )
      .limit(1);
    if (!link) {
      return NextResponse.json(
        { error: "You don't manage that dependent in this gym" },
        { status: 403 }
      );
    }
    // Defense in depth: the family link is only meaningful while the
    // account holder is still an active member of the gym. A removed /
    // deactivated holder shouldn't be able to keep logging for dependents.
    const [callerMembership] = await db
      .select({ id: communityMemberships.id })
      .from(communityMemberships)
      .where(
        and(
          eq(communityMemberships.communityId, s.communityId),
          eq(communityMemberships.userId, user.id),
          eq(communityMemberships.isActive, true)
        )
      )
      .limit(1);
    if (!callerMembership) {
      return NextResponse.json(
        { error: "You're no longer an active member of this gym" },
        { status: 403 }
      );
    }
    effectiveUserId = body.forUserId;
  }

  // Timed Rounds handling — load the target part so we know how to
  // aggregate the per-round array into scores.timeSeconds. Done as a single
  // tiny lookup before the transaction so the txn body stays write-only.
  let timedRoundsAggregate: number | null = null;
  let timedRoundDurations: number[] | null = null;
  // Part-level rep scheme, used to decide which sets count toward a for_load
  // top-set score (a set logged below its prescribed reps doesn't count).
  let partRepScheme: string | null = null;
  let partStructure: string | null = null;
  if (crossfitWorkoutPartId) {
    const [partRow] = await db
      .select({
        workoutType: crossfitWorkoutParts.workoutType,
        rounds: crossfitWorkoutParts.rounds,
        roundScoreAggregation: crossfitWorkoutParts.roundScoreAggregation,
        repScheme: crossfitWorkoutParts.repScheme,
        structure: crossfitWorkoutParts.structure,
      })
      .from(crossfitWorkoutParts)
      .where(eq(crossfitWorkoutParts.id, crossfitWorkoutPartId))
      .limit(1);
    partRepScheme = partRow?.repScheme ?? null;
    partStructure = partRow?.structure ?? null;
    const result = validateAndAggregateRoundDurations(partRow, body);
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }
    timedRoundsAggregate = result.aggregate;
    timedRoundDurations = result.durations;
  }

  const details = body.movementDetails ?? body.movementScalings ?? [];

  // Normalize setEntries on every detail up front so downstream code can
  // assume the canonical shape.
  const normalizedDetails = details.map((d) => ({
    ...d,
    setEntries: d.setEntries ? normalizeSetEntries(d.setEntries) : undefined,
  }));

  // Derive weightLbs from per-set entries for for_load parts when not
  // explicitly provided. The canonical per-set data lives in
  // scoreMovementDetails; scores.weightLbs is a summary for legacy queries.
  // Intentionally NOT populated from athlete-weight per-round arrays —
  // those parts are reps-scored by default, and surfacing the heaviest
  // weight as `scores.weightLbs` would make the quick-view score card
  // display "X lb" instead of the rep count. The leaderboard derives
  // heaviest weight directly from the per-round arrays at read time.
  //
  // The summary is the heaviest set that met its prescribed reps — a set
  // logged below the prescription (e.g. a failed final rep on 5-5-5-5-5)
  // shouldn't count as the top-set load. The per-movement prescribed scheme
  // comes from crossfit_workout_movements, falling back to the part scheme.
  let weightLbs = body.weightLbs;
  if (weightLbs == null) {
    const detailsWithSets = normalizedDetails.filter(
      (d) => d.setEntries && d.setEntries.length > 0
    );
    if (detailsWithSets.length > 0) {
      const schemeByMovement = new Map<string, string | null>();
      if (crossfitWorkoutPartId) {
        const movs = await db
          .select({
            id: crossfitWorkoutMovements.id,
            prescribedReps: crossfitWorkoutMovements.prescribedReps,
          })
          .from(crossfitWorkoutMovements)
          .where(
            eq(crossfitWorkoutMovements.crossfitWorkoutPartId, crossfitWorkoutPartId)
          );
        for (const m of movs) {
          schemeByMovement.set(m.id, m.prescribedReps ?? partRepScheme);
        }
      }
      const setMax = Math.max(
        0,
        ...detailsWithSets.map((d) => {
          // A complex is scored purely on completion (heaviest set with
          // reps !== 0) — its per-set reps count "complexes completed", not a
          // rep target, so we don't judge it against a prescription.
          const scheme =
            partStructure === "complex"
              ? null
              : ((d.workoutMovementId
                  ? schemeByMovement.get(d.workoutMovementId)
                  : null) ?? partRepScheme);
          return qualifyingTopSetWeight(d.setEntries!, scheme);
        })
      );
      if (setMax > 0) weightLbs = setMax;
    }
  }

  const startedAt = body.startedAt ? new Date(body.startedAt) : null;
  const endedAt = body.endedAt ? new Date(body.endedAt) : null;

  // Per-movement working weights (lb) for the load-relative calorie modifier.
  // Keyed by workout_movements.id — the score row doesn't exist yet, so this
  // comes straight off the request body.
  const movementWeights = new Map<string, number>();
  for (const d of normalizedDetails) {
    if (!d.workoutMovementId) continue;
    const w = workingWeightFromSetData(d.actualWeight ?? null, d.setEntries);
    if (w != null) movementWeights.set(d.workoutMovementId, w);
  }

  // Compute the personalized calorie estimate before opening the
  // transaction. Resolve the session's template id — the estimator reads
  // from crossfit_workout_parts keyed by templateId, not the session.
  // workoutDate is also returned here so the response can include it,
  // letting the Apple Health push decide whether the score is recent
  // enough to write to the Move ring.
  const [sessionForTemplate] = workoutSessionId
    ? await db
        .select({
          crossfitWorkoutId: workoutSessions.crossfitWorkoutId,
          workoutDate: workoutSessions.workoutDate,
        })
        .from(workoutSessions)
        .where(eq(workoutSessions.id, workoutSessionId))
        .limit(1)
    : [undefined];

  let calorieEstimate: Awaited<ReturnType<typeof computeScoreEstimate>> | null =
    null;
  if (sessionForTemplate?.crossfitWorkoutId) {
    try {
      calorieEstimate = await computeScoreEstimate({
        workoutId: sessionForTemplate.crossfitWorkoutId,
        workoutPartId: crossfitWorkoutPartId,
        userId: effectiveUserId,
        movementWeights,
        score: {
          timeSeconds: body.timeSeconds ?? null,
          hitTimeCap: body.hitTimeCap ?? false,
          woreVest: body.woreVest ?? null,
          vestWeightLb: body.vestWeightLb ?? null,
          rpe: body.rpe ?? null,
          startedAt,
          endedAt,
        },
      });
    } catch (err) {
      console.error("[calories] estimator failed for score POST", err);
    }
  }

  const durationSeconds = (() => {
    if (startedAt && endedAt) {
      const diff = (endedAt.getTime() - startedAt.getTime()) / 1000;
      if (diff > 0) return Math.round(diff);
    }
    if (body.timeSeconds && body.timeSeconds > 0) return body.timeSeconds;
    return null;
  })();

  try {
    const score = await db.transaction(async (tx) => {
      const [inserted] = await tx
        .insert(scores)
        .values({
          // Legacy columns left null on the unified-schema write path —
          // see migration 20260528180000 which dropped the NOT NULL.
          workoutSessionId: workoutSessionId!,
          crossfitWorkoutPartId,
          userId: effectiveUserId,
          division,
          // For timed_rounds parts, time_seconds is the aggregate (slowest /
          // fastest / sum / average) computed from the per-round array, so
          // the leaderboard's existing ascending-time sort just works.
          timeSeconds:
            timedRoundsAggregate ?? body.timeSeconds ?? null,
          rounds: body.rounds ?? null,
          remainderReps: body.remainderReps ?? null,
          weightLbs: weightLbs != null ? weightLbs.toString() : null,
          totalReps: body.totalReps ?? null,
          scoreText: body.scoreText ?? null,
          hitTimeCap: body.hitTimeCap ?? false,
          notes: body.notes ?? null,
          rpe: body.rpe ?? null,
          roundDurationsSeconds: timedRoundDurations ?? null,
          perAthleteResults:
            Array.isArray(body.perAthleteResults) &&
            body.perAthleteResults.length > 0
              ? body.perAthleteResults
              : null,
          woreVest: body.woreVest ?? null,
          vestWeightLb:
            body.vestWeightLb != null ? body.vestWeightLb.toString() : null,
          startedAt,
          endedAt,
          durationSeconds,
          bodyweightLbAtScore:
            calorieEstimate?.bodyweightLb != null
              ? calorieEstimate.bodyweightLb.toString()
              : null,
          estimatedKcal: calorieEstimate?.part.gross ?? null,
          estimatedKcalActive: calorieEstimate?.part.active ?? null,
          estimatedKcalWithEpoc: calorieEstimate?.part.grossWithEpoc ?? null,
          estimatedKcalActiveWithEpoc:
            calorieEstimate?.part.activeWithEpoc ?? null,
          estimatedKcalMethod: calorieEstimate?.part.method ?? null,
          estimatedKcalConfidence: calorieEstimate?.part.confidence ?? null,
        })
        .returning();

      if (normalizedDetails.length > 0) {
        await tx.insert(scoreMovementDetails).values(
          normalizedDetails
            .filter((d) => d.workoutMovementId)
            .map((d) => ({
              scoreId: inserted.id,
              // The client now sends a crossfit_workout_movements.id in the
              // `workoutMovementId` slot (the GET response field name didn't
              // change). Route it to the unified-schema column; legacy
              // column stays null on the new write path.
              crossfitWorkoutMovementId: d.workoutMovementId,
              wasRx: d.wasRx ?? true,
              actualWeight: d.actualWeight != null ? d.actualWeight.toString() : null,
              actualReps: d.actualReps ?? null,
              modification: d.modification ?? null,
              substitutionMovementId: d.substitutionMovementId ?? null,
              setEntries:
                d.setEntries && d.setEntries.length > 0 ? d.setEntries : null,
              actualDurationSeconds:
                d.actualDurationSeconds != null
                  ? Math.round(d.actualDurationSeconds)
                  : null,
              actualHeightInches:
                d.actualHeightInches != null
                  ? d.actualHeightInches.toString()
                  : null,
              actualRepsPerRound:
                Array.isArray(d.actualRepsPerRound) &&
                d.actualRepsPerRound.length > 0
                  ? d.actualRepsPerRound.map((n) => Math.max(0, Math.round(n)))
                  : null,
              actualDurationSecondsPerRound:
                Array.isArray(d.actualDurationSecondsPerRound) &&
                d.actualDurationSecondsPerRound.length > 0
                  ? d.actualDurationSecondsPerRound.map((n) =>
                      Math.max(0, Math.round(n))
                    )
                  : null,
              // Per-round captured weight (lb) for athlete-picked
              // movements. numeric (not integer) — preserves half-pound
              // values from kg→lb conversion on kettlebells / dumbbells.
              // Drizzle accepts string[] for numeric[] columns.
              actualWeightLbsPerRound:
                Array.isArray(d.actualWeightLbsPerRound) &&
                d.actualWeightLbsPerRound.length > 0
                  ? d.actualWeightLbsPerRound.map((n) =>
                      String(Math.max(0, Number.isFinite(n) ? n : 0))
                    )
                  : null,
              notes: d.notes ?? null,
              suggestedWeightLbLow:
                d.suggestedWeight?.lowLb != null
                  ? String(d.suggestedWeight.lowLb)
                  : null,
              suggestedWeightLbHigh:
                d.suggestedWeight?.highLb != null
                  ? String(d.suggestedWeight.highLb)
                  : null,
              suggestedWeightConfidence:
                d.suggestedWeight?.confidence ?? null,
              suggestedWeightMethod:
                d.suggestedWeight?.method ?? null,
            }))
        );
      }

      return inserted;
    });

    // Invalidate insights cache for whichever user the score belongs to.
    await invalidateCrossfitInsightsCache(effectiveUserId);

    // Refresh the athlete_movement_strength cache for every (user, movement)
    // touched by this score. Best-effort — a failure here must not block
    // the score response. The nightly Inngest sweep is the safety net for
    // drift; this synchronous path is just the fast path so the next WOD
    // card render sees an updated suggestion.
    try {
      const cwmIds = normalizedDetails
        .map((d) => d.workoutMovementId)
        .filter((id): id is string => !!id);
      if (cwmIds.length > 0) {
        const movementRows = await db
          .selectDistinct({ movementId: crossfitWorkoutMovements.movementId })
          .from(crossfitWorkoutMovements)
          .where(inArray(crossfitWorkoutMovements.id, cwmIds));
        // Parallelize so a WOD with 4–5 weighted movements doesn't stack
        // 4–5 sequential DB round-trips onto the score response latency.
        const results = await Promise.allSettled(
          movementRows.map((m) =>
            refreshStrengthForMovement(effectiveUserId, m.movementId)
          )
        );
        for (const r of results) {
          if (r.status === "rejected") {
            console.error("[strength] refresh failed for score POST", r.reason);
          }
        }
      }
    } catch (err) {
      console.error("[strength] refresh failed for score POST", err);
    }

    // Build the Apple Health metadata dict so the client can attach it to
    // the HKWorkout. Best-effort — failures must never block the score
    // response.
    let appleHealthMetadata: Awaited<
      ReturnType<typeof buildAppleHealthMetadata>
    > = null;
    try {
      appleHealthMetadata = await buildAppleHealthMetadata(score.id);
    } catch (err) {
      console.error("[apple-health] metadata build failed for score POST", err);
    }

    return NextResponse.json(
      {
        ...score,
        workoutDate: sessionForTemplate?.workoutDate ?? null,
        appleHealthMetadata,
      },
      { status: 201 }
    );
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "";
    if (message.includes("unique") || message.includes("duplicate")) {
      return NextResponse.json(
        { error: "Score already logged for this part" },
        { status: 409 }
      );
    }
    throw err;
  }
}
