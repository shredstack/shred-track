/**
 * Database queries for HYROX Field Insights.
 *
 * All queries read from the small derived tables (`hyrox_public_division_aggregates`,
 * `hyrox_public_event_cohort_aggregates`, `hyrox_public_finish_quantiles`) or
 * from `hyrox_public_events`. The raw results/splits tables are empty in prod.
 */

import { db } from "@/db";
import {
  hyroxPublicEvents,
  hyroxPublicEventCohortAggregates,
  hyroxPublicFinishQuantiles,
} from "@/db/schema";
import { sql, inArray, desc, asc, and, eq } from "drizzle-orm";
import type { DivisionKey } from "@/lib/hyrox-data";

export type { DivisionKey };

export interface TrainingRace {
  id: string;
  name: string;
  city: string;
  country: string;
  eventDate: string;
}

export interface SegmentAggregate {
  divisionKey: string;
  eventId: string | null;
  segmentType: string;
  segmentLabel: string;
  n: number;
  meanSeconds: number;
  medianSeconds: number;
  p10: number;
  p25: number;
  p75: number;
  p90: number;
  stddevSeconds: number;
}

/**
 * Get average times per segment for a division, optionally scoped to an event.
 */
export async function getAverages(
  division: DivisionKey,
  eventId?: string,
): Promise<SegmentAggregate[]> {
  const eventCondition = eventId
    ? sql`AND event_id = ${eventId}::uuid`
    : sql`AND event_id IS NULL`;

  const rows = await db.execute(sql`
    SELECT
      division_key AS "divisionKey",
      event_id AS "eventId",
      segment_type AS "segmentType",
      segment_label AS "segmentLabel",
      n::int AS "n",
      mean_seconds::float AS "meanSeconds",
      median_seconds::float AS "medianSeconds",
      p10::float AS "p10",
      p25::float AS "p25",
      p75::float AS "p75",
      p90::float AS "p90",
      stddev_seconds::float AS "stddevSeconds"
    FROM hyrox_public_division_aggregates
    WHERE division_key = ${division}
    ${eventCondition}
    ORDER BY segment_label
  `);
  return rows as unknown as SegmentAggregate[];
}

/**
 * Get distributions (box plot data) for a specific segment type.
 */
export async function getDistributions(
  division: DivisionKey,
  segmentType: "run" | "station" | "roxzone",
  eventId?: string,
): Promise<SegmentAggregate[]> {
  const eventCondition = eventId
    ? sql`AND event_id = ${eventId}::uuid`
    : sql`AND event_id IS NULL`;

  const rows = await db.execute(sql`
    SELECT
      division_key AS "divisionKey",
      event_id AS "eventId",
      segment_type AS "segmentType",
      segment_label AS "segmentLabel",
      n::int AS "n",
      mean_seconds::float AS "meanSeconds",
      median_seconds::float AS "medianSeconds",
      p10::float AS "p10",
      p25::float AS "p25",
      p75::float AS "p75",
      p90::float AS "p90",
      stddev_seconds::float AS "stddevSeconds"
    FROM hyrox_public_division_aggregates
    WHERE division_key = ${division}
    AND segment_type = ${segmentType}
    ${eventCondition}
    ORDER BY segment_label
  `);
  return rows as unknown as SegmentAggregate[];
}

/**
 * Get top-20 vs bottom-20 vs average comparison for an event.
 */
export async function getComparisons(
  division: DivisionKey,
  eventId: string,
): Promise<{
  top20: SegmentAggregate[];
  bottom20: SegmentAggregate[];
  average: SegmentAggregate[];
}> {
  // Top/bottom 20 are precomputed per race (raw splits aren't kept in prod).
  const [average, cohortRows] = await Promise.all([
    getAverages(division, eventId),
    db
      .select({
        cohort: hyroxPublicEventCohortAggregates.cohort,
        segmentType: hyroxPublicEventCohortAggregates.segmentType,
        segmentLabel: hyroxPublicEventCohortAggregates.segmentLabel,
        meanSeconds: hyroxPublicEventCohortAggregates.meanSeconds,
      })
      .from(hyroxPublicEventCohortAggregates)
      .where(
        and(
          eq(hyroxPublicEventCohortAggregates.divisionKey, division),
          eq(hyroxPublicEventCohortAggregates.eventId, eventId),
        ),
      )
      .orderBy(asc(hyroxPublicEventCohortAggregates.segmentLabel)),
  ]);

  const toSegment = ({ segmentType, segmentLabel, meanSeconds }: (typeof cohortRows)[number]) =>
    ({ segmentType, segmentLabel, meanSeconds }) as SegmentAggregate;

  return {
    top20: cohortRows.filter((r) => r.cohort === "top20").map(toSegment),
    bottom20: cohortRows.filter((r) => r.cohort === "bottom20").map(toSegment),
    average,
  };
}

/**
 * Finish-time quantiles (index 0..100 → seconds) for a division, ascending.
 * Empty when the division has no public results.
 */
export async function getFinishQuantiles(division: string): Promise<number[]> {
  const rows = await db
    .select({ finishTimeSeconds: hyroxPublicFinishQuantiles.finishTimeSeconds })
    .from(hyroxPublicFinishQuantiles)
    .where(eq(hyroxPublicFinishQuantiles.divisionKey, division))
    .orderBy(asc(hyroxPublicFinishQuantiles.quantile));
  return rows.map((r) => r.finishTimeSeconds);
}

/**
 * Get feature importances from the active RF model for a division, plus the
 * snapshot of races the model was trained on (when available).
 */
export async function getFeatureImportance(
  division: DivisionKey,
): Promise<{
  features: Array<{ feature: string; importance: number }>;
  trainingN: number;
  metrics: Record<string, number>;
  trainedAt: string;
  races: TrainingRace[];
} | null> {
  const rows = await db.execute(sql`
    SELECT
      feature_importances AS "featureImportances",
      training_n AS "trainingN",
      metrics,
      trained_at AS "trainedAt",
      training_event_ids AS "trainingEventIds"
    FROM hyrox_predictor_models
    WHERE division_key = ${division}
    AND model_type = 'rf_percentile'
    AND is_active = true
    LIMIT 1
  `);

  const row = (rows as unknown as Array<{
    featureImportances: Array<{ feature: string; importance: number }>;
    trainingN: number;
    metrics: Record<string, number>;
    trainedAt: Date | string;
    trainingEventIds: string[] | null;
  }>)[0];

  if (!row) return null;

  const races = row.trainingEventIds?.length
    ? await getEventsByIds(row.trainingEventIds)
    : [];

  return {
    features: row.featureImportances,
    trainingN: row.trainingN,
    metrics: row.metrics,
    trainedAt:
      typeof row.trainedAt === "string"
        ? row.trainedAt
        : row.trainedAt.toISOString(),
    races,
  };
}

/**
 * Resolve a list of event IDs into the race detail used by the insights UI.
 */
async function getEventsByIds(ids: string[]): Promise<TrainingRace[]> {
  if (ids.length === 0) return [];
  const rows = await db
    .select({
      id: hyroxPublicEvents.id,
      name: hyroxPublicEvents.name,
      city: hyroxPublicEvents.city,
      country: hyroxPublicEvents.country,
      eventDate: hyroxPublicEvents.eventDate,
    })
    .from(hyroxPublicEvents)
    .where(inArray(hyroxPublicEvents.id, ids))
    .orderBy(desc(hyroxPublicEvents.eventDate));
  return rows;
}

/**
 * Get list of available events.
 */
export async function getEvents(): Promise<
  Array<{ id: string; name: string; city: string; country: string; eventDate: string }>
> {
  const rows = await db
    .select({
      id: hyroxPublicEvents.id,
      name: hyroxPublicEvents.name,
      city: hyroxPublicEvents.city,
      country: hyroxPublicEvents.country,
      eventDate: hyroxPublicEvents.eventDate,
    })
    .from(hyroxPublicEvents)
    .orderBy(desc(hyroxPublicEvents.eventDate));
  return rows;
}
