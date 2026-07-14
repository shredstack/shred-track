-- Combined-score support for multi-part benchmarks.
--
-- `score_aggregation` controls how a multi-part benchmark's per-part scores
-- roll up into a single headline number:
--   NULL          -> no combination; each part is scored + PR'd independently
--                    (the historical default, unchanged for every existing row)
--   'total_reps'  -> sum every part's rep-equivalent into one "N reps" score,
--                    for Hero WODs scored "for total reps" (e.g. Jack's
--                    Triangle: three back-to-back AMRAPs summed).
--
-- Nullable with no default and no backfill: safe, instant, and every existing
-- benchmark keeps its current per-part behavior.
ALTER TABLE crossfit_workouts
  ADD COLUMN score_aggregation text;
