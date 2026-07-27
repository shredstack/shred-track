-- Endurance benchmarks: track fastest time per distance for monostructural
-- movements (Run, Row, SkiErg, Bike). Mirrors the weightlifting-benchmark
-- system (one system template per movement, PRs derived at read time) but
-- keyed on distance buckets with a lower-is-better time comparator.
--
-- See src/lib/crossfit/endurance-benchmarks.ts for the bucket definitions and
-- the HYROX station bridge (Row <-> Rowing, SkiErg <-> SkiErg) that lets a
-- row/ski effort logged in either portal surface in both.

-- Flag: which movements are endurance-PR trackable. The time-PR counterpart to
-- movements.is_1rm_applicable.
ALTER TABLE movements
  ADD COLUMN is_endurance_benchmark boolean NOT NULL DEFAULT false;

-- Anchor: one system endurance benchmark per movement.
ALTER TABLE crossfit_workouts
  ADD COLUMN endurance_movement_id uuid
    REFERENCES movements(id) ON DELETE CASCADE;

-- At most one endurance benchmark per movement. Partial so non-endurance
-- benchmarks don't occupy slots in the index.
CREATE UNIQUE INDEX crossfit_workouts_endurance_movement_unique
  ON crossfit_workouts (endurance_movement_id)
  WHERE endurance_movement_id IS NOT NULL;

CREATE INDEX crossfit_workouts_endurance_movement_idx
  ON crossfit_workouts (endurance_movement_id)
  WHERE endurance_movement_id IS NOT NULL;
