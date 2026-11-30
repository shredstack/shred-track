-- ============================================
-- HYROX public data: drop raw rows from this database
-- ============================================
-- Runs right after 20261130115947_hyrox_public_insights_derived_tables.sql,
-- which has already captured everything the app reads into small derived
-- tables. The raw rows (~500 MB in prod) are only needed by the offline
-- scraper / model-training scripts, which now run against the local DB.
--
-- BEFORE THIS DEPLOYS TO PROD: back up the raw data with
--   cd scripts && uv run hyrox_raw_data.py backup --env prod
-- (see scripts/README.md). Restore locally with `hyrox_raw_data.py restore`.
--
-- NOTE: this truncates in WHICHEVER database applies it, including a local
-- dev DB. If a local DB already holds scraped raw data and hasn't applied
-- this migration yet, back it up first (`hyrox_raw_data.py backup --env
-- local`) and restore it after `supabase migration up`. It runs once per DB,
-- so once applied (and after `supabase db reset`, which starts empty) later
-- scrapes/restores are unaffected.
--
-- The tables themselves stay in the schema so the local scraper keeps working.
-- user_public_race_claims (FK → hyrox_public_results) has 0 rows and no app
-- code; it is listed explicitly because TRUNCATE requires it.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM hyrox_public_results)
     AND (NOT EXISTS (SELECT 1 FROM hyrox_public_division_aggregates)
          OR NOT EXISTS (SELECT 1 FROM hyrox_public_finish_quantiles)) THEN
    RAISE EXCEPTION
      'Refusing to truncate raw HYROX data: derived insight tables are empty. '
      'Run refresh_hyrox_public_insights() first.';
  END IF;
END $$;

TRUNCATE hyrox_public_splits, hyrox_public_results, user_public_race_claims;
