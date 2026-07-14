-- Reclassify existing personal workout sessions from 'custom' -> 'wod'.
--
-- Personal logs never had a section-kind picker: POST /api/workouts hardcoded
-- every personal session to kind = 'custom', so the card always read "CUSTOM"
-- regardless of what the athlete actually did. Now that the personal builder
-- lets athletes choose a type (defaulting to 'wod'), backfill the historical
-- rows to the same sensible default so old workouts stop reading "CUSTOM".
--
-- Scope is strictly personal sessions (user_id set, community_id null). Gym
-- programming is untouched. Only 'custom' rows are converted — if a future
-- personal session is deliberately saved as another kind, it is left alone.
-- kind lives on the session, not the template, so this does not affect
-- content fingerprints, template dedup, or the unique indexes.
--
-- Safe to drop this migration if you'd rather leave historical rows as-is;
-- it only relabels display and has no structural effect.
UPDATE workout_sessions
SET kind = 'wod'
WHERE user_id IS NOT NULL
  AND community_id IS NULL
  AND kind = 'custom';
