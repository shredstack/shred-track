-- De-duplicate system benchmark templates, then enforce name-uniqueness on
-- the shared system library.
--
-- Why only the system scope? The user- and community-scoped benchmarks
-- already have partial UNIQUE indexes on content_fingerprint
-- (crossfit_workouts_user_fp_unique / _community_fp_unique), so identical
-- copies can't accumulate there. System rows have created_by AND community_id
-- both NULL, so NEITHER partial index applies to them — the one scope with no
-- uniqueness guard. A double-seed (the unified-migration seed + the
-- benchmarks seed both creating the curated library) can therefore leave two
-- byte-identical rows, e.g. "Cindy" twice. This migration collapses those and
-- installs a hard name-unique index so it can't recur.
--
-- User/community name collisions (same name, DIFFERENT content) are left
-- untouched here — merging non-identical rows by repointing would risk
-- attaching a score to the wrong movement, and those are legitimately
-- distinct workouts. New same-name creates are already blocked in the API
-- (POST /api/benchmarks) across every scope.

-- ---------------------------------------------------------------------------
-- 1. Merge system benchmarks that share a content_fingerprint.
--
-- Identical fingerprint == byte-identical prescription (same title, scope,
-- parts, and movements), so the winner and every loser have the same
-- structure and we can repoint references by matching order_index. For each
-- fingerprint group we keep the oldest row and fold the rest into it:
--   * workout_sessions      -> point at the winner template
--   * scores                -> point at the winner's part with the same order
--   * score_movement_details-> point at the winner's movement with the same
--                              (part order, movement order)
-- score_movement_details.crossfit_workout_movement_id cascades on movement
-- delete, so it MUST be repointed before the loser is removed or the detail
-- rows would be silently deleted. Deleting the loser template then cascades
-- its parts/blocks/movements away.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  grp record;
  loser_id uuid;
  winner_id uuid;
BEGIN
  FOR grp IN
    SELECT content_fingerprint
    FROM crossfit_workouts
    WHERE is_system AND is_benchmark
    GROUP BY content_fingerprint
    HAVING COUNT(*) > 1
  LOOP
    SELECT id INTO winner_id
    FROM crossfit_workouts
    WHERE is_system AND is_benchmark
      AND content_fingerprint = grp.content_fingerprint
    ORDER BY created_at ASC, id ASC
    LIMIT 1;

    FOR loser_id IN
      SELECT id
      FROM crossfit_workouts
      WHERE is_system AND is_benchmark
        AND content_fingerprint = grp.content_fingerprint
        AND id <> winner_id
    LOOP
      -- Move sessions onto the winner template.
      UPDATE workout_sessions
      SET crossfit_workout_id = winner_id
      WHERE crossfit_workout_id = loser_id;

      -- Repoint per-part scores by order_index.
      UPDATE scores s
      SET crossfit_workout_part_id = wp.id
      FROM crossfit_workout_parts lp
      JOIN crossfit_workout_parts wp
        ON wp.crossfit_workout_id = winner_id
       AND wp.order_index = lp.order_index
      WHERE lp.crossfit_workout_id = loser_id
        AND s.crossfit_workout_part_id = lp.id;

      -- Repoint per-movement score details by (part order, movement order).
      UPDATE score_movement_details smd
      SET crossfit_workout_movement_id = wm.id
      FROM crossfit_workout_movements lm
      JOIN crossfit_workout_parts lp
        ON lp.id = lm.crossfit_workout_part_id
       AND lp.crossfit_workout_id = loser_id
      JOIN crossfit_workout_parts wp
        ON wp.crossfit_workout_id = winner_id
       AND wp.order_index = lp.order_index
      JOIN crossfit_workout_movements wm
        ON wm.crossfit_workout_part_id = wp.id
       AND wm.order_index = lm.order_index
      WHERE smd.crossfit_workout_movement_id = lm.id;

      -- Remove the loser; parts/blocks/movements cascade.
      DELETE FROM crossfit_workouts WHERE id = loser_id;
    END LOOP;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 2. Safety net: if any same-name system benchmarks still remain with
-- DIFFERENT content (distinct fingerprints — not expected in the curated
-- library, but we won't fail the index build or drop data), keep the oldest
-- and suffix the rest so the unique index below can build.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  dup record;
BEGIN
  FOR dup IN
    SELECT id, title, rn
    FROM (
      SELECT id, title,
        row_number() OVER (
          PARTITION BY lower(title) ORDER BY created_at ASC, id ASC
        ) AS rn
      FROM crossfit_workouts
      WHERE is_system AND is_benchmark
    ) ranked
    WHERE rn > 1
  LOOP
    UPDATE crossfit_workouts
    SET title = dup.title || ' (' || dup.rn || ')'
    WHERE id = dup.id;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 3. Enforce it: one system benchmark per name (case-insensitive). Backstops
-- the application-level check in POST /api/benchmarks.
-- ---------------------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS crossfit_workouts_system_name_unique
  ON crossfit_workouts (lower(title))
  WHERE is_system AND is_benchmark;
