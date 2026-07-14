-- De-duplicate programmed workout_sessions, then install the durable unique
-- index the create path has been asking for.
--
-- Background: a personal/gym WOD is a `workout_sessions` row pointing at a
-- shared `crossfit_workouts` template. `POST /api/workouts` had no
-- session-level idempotency, so a double-tap on Save or a network retry could
-- insert TWO sessions on the same date pointing at the SAME template — two
-- identical cards. A soft guard (`findExistingSession`, 2026-06-04) reuses an
-- existing session before inserting, but (a) it is not race-proof and (b)
-- every session created BEFORE that fix is still duplicated (e.g. 2026-05-18).
--
-- Because the duplicate sessions already share ONE template, this is far
-- simpler than the benchmark dedup: the parts/movements are the same rows, so
-- we only repoint session-child references (scores, notifications, track days,
-- class instances, gym posts) from loser -> winner. No order-index remapping.
--
-- The natural key mirrors `findExistingSession` exactly —
-- (user_id, community_id, workout_date, crossfit_workout_id) — so the unique
-- index at the end can build against the deduped data and enforces the same
-- rule the app already tries to honor. Body-only sessions
-- (crossfit_workout_id IS NULL) are left untouched; they have no template to
-- key on and are not the source of the reported duplicates.

-- ---------------------------------------------------------------------------
-- 1. Collapse duplicate sessions into the winner.
--
-- Winner selection: a session that HAS a logged score beats one that doesn't
-- (matches the observed "delete one, the other sticks" behavior and preserves
-- the athlete's data), then oldest created_at, then id.
--
-- FK note: scores.workout_session_id and notifications.workout_session_id
-- cascade on delete, so scores MUST be repointed before the loser is removed
-- or they would be silently deleted. programming_track_days / class_instances
-- / gym_posts SET NULL on delete; we repoint them too so a community-scoped
-- duplicate doesn't lose its link. score_movement_details cascade off scores.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  grp record;
  winner_id uuid;
  loser_id uuid;
BEGIN
  FOR grp IN
    SELECT user_id, community_id, workout_date, crossfit_workout_id
    FROM workout_sessions
    WHERE crossfit_workout_id IS NOT NULL
    GROUP BY user_id, community_id, workout_date, crossfit_workout_id
    HAVING COUNT(*) > 1
  LOOP
    SELECT ws.id INTO winner_id
    FROM workout_sessions ws
    WHERE ws.crossfit_workout_id = grp.crossfit_workout_id
      AND ws.workout_date = grp.workout_date
      AND ws.user_id IS NOT DISTINCT FROM grp.user_id
      AND ws.community_id IS NOT DISTINCT FROM grp.community_id
    ORDER BY
      (EXISTS (SELECT 1 FROM scores s WHERE s.workout_session_id = ws.id)) DESC,
      ws.created_at ASC,
      ws.id ASC
    LIMIT 1;

    FOR loser_id IN
      SELECT ws.id
      FROM workout_sessions ws
      WHERE ws.crossfit_workout_id = grp.crossfit_workout_id
        AND ws.workout_date = grp.workout_date
        AND ws.user_id IS NOT DISTINCT FROM grp.user_id
        AND ws.community_id IS NOT DISTINCT FROM grp.community_id
        AND ws.id <> winner_id
    LOOP
      -- Drop loser scores that would collide with a winner score on the same
      -- (part, user): scores_session_part_user_unique forbids the repoint, and
      -- the winner's score is authoritative (same template, same part).
      -- score_movement_details cascade off these deletes.
      DELETE FROM scores loser_s
      WHERE loser_s.workout_session_id = loser_id
        AND EXISTS (
          SELECT 1 FROM scores win_s
          WHERE win_s.workout_session_id = winner_id
            AND win_s.crossfit_workout_part_id
                IS NOT DISTINCT FROM loser_s.crossfit_workout_part_id
            AND win_s.user_id = loser_s.user_id
        );

      -- Move the surviving loser references onto the winner.
      UPDATE scores
        SET workout_session_id = winner_id WHERE workout_session_id = loser_id;
      UPDATE notifications
        SET workout_session_id = winner_id WHERE workout_session_id = loser_id;
      UPDATE programming_track_days
        SET workout_session_id = winner_id WHERE workout_session_id = loser_id;
      UPDATE class_instances
        SET workout_session_id = winner_id WHERE workout_session_id = loser_id;
      UPDATE gym_posts
        SET workout_session_id = winner_id WHERE workout_session_id = loser_id;

      DELETE FROM workout_sessions WHERE id = loser_id;
    END LOOP;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 2. Enforce it going forward. One session per
-- (owner scope, date, template). Two partial indexes because the scope column
-- differs (personal keys on user_id, gym keys on community_id) and only one is
-- ever set. This is the "durable fix" the findExistingSession comment asks
-- for — it backstops the app-level guard against the double-submit race.
-- ---------------------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS workout_sessions_user_template_date_unique
  ON workout_sessions (user_id, workout_date, crossfit_workout_id)
  WHERE user_id IS NOT NULL AND crossfit_workout_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS workout_sessions_community_template_date_unique
  ON workout_sessions (community_id, workout_date, crossfit_workout_id)
  WHERE community_id IS NOT NULL AND crossfit_workout_id IS NOT NULL;
