-- ============================================
-- HYROX public data: derived insight tables
-- ============================================
-- The raw scraped race data (hyrox_public_results + hyrox_public_splits,
-- ~1.6M split rows / ~500 MB) is far bigger than anything the app shows. The
-- app only ever reads *aggregates* of it:
--
--   1. Per-division / per-event segment stats   → hyrox_public_division_aggregates
--   2. Top-20 vs bottom-20 segment means per race → hyrox_public_event_cohort_aggregates
--   3. "What percentile is this finish time?"     → hyrox_public_finish_quantiles
--
-- This migration materializes all three as plain tables (a few hundred KB) so
-- production no longer needs the raw rows. The raw rows live in the local dev
-- database; scripts/publish_insights.py pushes the derived tables to prod.
--
-- refresh_hyrox_public_insights() recomputes all three from the raw tables in
-- whichever database it is called in. It refuses to run when the raw tables
-- are empty so it can never wipe prod's derived data by accident.

-- Prod has a server-wide statement_timeout of 2 min, and the initial refresh
-- at the end of this file aggregates ~1.6M split rows. Lift the limit for
-- this migration's session so the deploy can't be cancelled mid-way.
SET statement_timeout = 0;

-- 1. Convert the aggregates materialized view into a regular table -----------
-- (A materialized view depends on its source tables; a table can be
-- populated from elsewhere.) Same name + columns, so existing readers are
-- unaffected.
DROP MATERIALIZED VIEW IF EXISTS hyrox_public_division_aggregates;

CREATE TABLE hyrox_public_division_aggregates (
  division_key text NOT NULL,
  -- NULL = all events combined for the division
  event_id uuid REFERENCES hyrox_public_events(id) ON DELETE CASCADE,
  segment_type text NOT NULL,
  segment_label text NOT NULL,
  n integer NOT NULL,
  mean_seconds numeric(10,2) NOT NULL,
  median_seconds numeric(10,2) NOT NULL,
  p10 numeric(10,2) NOT NULL,
  p25 numeric(10,2) NOT NULL,
  p75 numeric(10,2) NOT NULL,
  p90 numeric(10,2) NOT NULL,
  stddev_seconds numeric(10,2),
  CONSTRAINT hyrox_public_division_aggregates_unique
    UNIQUE NULLS NOT DISTINCT (division_key, event_id, segment_type, segment_label)
);

-- 2. Top-20 / bottom-20 segment means per race -------------------------------
CREATE TABLE hyrox_public_event_cohort_aggregates (
  division_key text NOT NULL,
  event_id uuid NOT NULL REFERENCES hyrox_public_events(id) ON DELETE CASCADE,
  cohort text NOT NULL CHECK (cohort IN ('top20', 'bottom20')),
  segment_type text NOT NULL,
  segment_label text NOT NULL,
  n integer NOT NULL,
  mean_seconds numeric(10,2) NOT NULL,
  PRIMARY KEY (division_key, event_id, cohort, segment_type, segment_label)
);

-- 3. Finish-time distribution per division (quantile 0..100) -----------------
-- 101 rows per division. The app interpolates between adjacent quantiles to
-- turn a predicted finish time into a percentile.
CREATE TABLE hyrox_public_finish_quantiles (
  division_key text NOT NULL,
  quantile smallint NOT NULL CHECK (quantile BETWEEN 0 AND 100),
  finish_time_seconds numeric(10,2) NOT NULL,
  -- number of non-DNF results the distribution was computed from
  n integer NOT NULL,
  PRIMARY KEY (division_key, quantile)
);

-- 4. RLS — same "public data readable by all" stance as hyrox_public_events --
ALTER TABLE hyrox_public_division_aggregates ENABLE ROW LEVEL SECURITY;
ALTER TABLE hyrox_public_event_cohort_aggregates ENABLE ROW LEVEL SECURITY;
ALTER TABLE hyrox_public_finish_quantiles ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Division aggregates readable by all"
  ON hyrox_public_division_aggregates FOR SELECT USING (true);
CREATE POLICY "Event cohort aggregates readable by all"
  ON hyrox_public_event_cohort_aggregates FOR SELECT USING (true);
CREATE POLICY "Finish quantiles readable by all"
  ON hyrox_public_finish_quantiles FOR SELECT USING (true);

-- 5. Recompute function ------------------------------------------------------
CREATE OR REPLACE FUNCTION refresh_hyrox_public_insights()
RETURNS void
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_fractions float8[];
BEGIN
  IF NOT EXISTS (SELECT 1 FROM hyrox_public_results) THEN
    RAISE EXCEPTION
      'hyrox_public_results is empty; refusing to wipe derived insight tables. '
      'Run this where the raw scraped data lives (local) and publish with '
      'scripts/publish_insights.py.';
  END IF;

  -- 5a. Segment aggregates (per event + all events) — same math as the old MV
  DELETE FROM hyrox_public_division_aggregates;
  INSERT INTO hyrox_public_division_aggregates
    (division_key, event_id, segment_type, segment_label, n, mean_seconds,
     median_seconds, p10, p25, p75, p90, stddev_seconds)
  SELECT
    r.division_key, r.event_id, s.segment_type, s.segment_label,
    count(*)::int,
    avg(s.time_seconds)::numeric(10,2),
    percentile_cont(0.5) WITHIN GROUP (ORDER BY s.time_seconds)::numeric(10,2),
    percentile_cont(0.1) WITHIN GROUP (ORDER BY s.time_seconds)::numeric(10,2),
    percentile_cont(0.25) WITHIN GROUP (ORDER BY s.time_seconds)::numeric(10,2),
    percentile_cont(0.75) WITHIN GROUP (ORDER BY s.time_seconds)::numeric(10,2),
    percentile_cont(0.9) WITHIN GROUP (ORDER BY s.time_seconds)::numeric(10,2),
    stddev(s.time_seconds)::numeric(10,2)
  FROM hyrox_public_splits s
  JOIN hyrox_public_results r ON r.id = s.result_id
  WHERE r.is_dnf = false
  GROUP BY GROUPING SETS (
    (r.division_key, r.event_id, s.segment_type, s.segment_label),
    (r.division_key, s.segment_type, s.segment_label)
  );

  -- 5b. Top-20 / bottom-20 per race
  DELETE FROM hyrox_public_event_cohort_aggregates;
  INSERT INTO hyrox_public_event_cohort_aggregates
    (division_key, event_id, cohort, segment_type, segment_label, n, mean_seconds)
  SELECT
    r.division_key, r.event_id, c.cohort, s.segment_type, s.segment_label,
    count(*)::int,
    avg(s.time_seconds)::numeric(10,2)
  FROM hyrox_public_splits s
  JOIN hyrox_public_results r ON r.id = s.result_id
  CROSS JOIN LATERAL (
    SELECT 'top20'::text AS cohort WHERE r.division_rank <= 20
    UNION ALL
    SELECT 'bottom20' WHERE r.division_rank > r.field_size_division - 20
  ) c
  WHERE r.is_dnf = false
  GROUP BY r.division_key, r.event_id, c.cohort, s.segment_type, s.segment_label;

  -- 5c. Finish-time quantiles per division
  SELECT array_agg(g / 100.0 ORDER BY g) INTO v_fractions
  FROM generate_series(0, 100) g;

  DELETE FROM hyrox_public_finish_quantiles;
  INSERT INTO hyrox_public_finish_quantiles
    (division_key, quantile, finish_time_seconds, n)
  SELECT agg.division_key, (q.ord - 1)::smallint, q.val::numeric(10,2), agg.n
  FROM (
    SELECT
      division_key,
      count(*)::int AS n,
      percentile_cont(v_fractions) WITHIN GROUP (ORDER BY finish_time_seconds) AS qs
    FROM hyrox_public_results
    WHERE is_dnf = false
    GROUP BY division_key
  ) agg
  CROSS JOIN LATERAL unnest(agg.qs) WITH ORDINALITY AS q(val, ord);
END;
$$;

-- Not callable through the PostgREST API — scripts call it with a direct
-- Postgres connection.
REVOKE EXECUTE ON FUNCTION refresh_hyrox_public_insights() FROM PUBLIC, anon, authenticated;

-- 6. Populate from whatever raw data this database currently holds -----------
-- In production this captures the full scraped dataset before the follow-up
-- migration truncates the raw tables. On an empty local DB it is a no-op.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM hyrox_public_results) THEN
    PERFORM refresh_hyrox_public_insights();
  END IF;
END $$;
