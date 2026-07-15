-- Consolidate gender onto a single source of truth: users.gender.
--
-- Historically HYROX onboarding stored its own gender ("women"/"men") on
-- hyrox_profiles.gender, independent of users.gender ("male"/"female"/"other").
-- We are making users.gender canonical and deriving the HYROX side from it.
--
-- This migration backfills users.gender ONLY for accounts that have a HYROX
-- gender but no account gender yet, so an athlete who set gender during HYROX
-- onboarding stops seeing "gender unset" in the CrossFit score UI. It never
-- overwrites an existing users.gender, and it does not drop hyrox_profiles.gender
-- (kept for reversibility; the app simply stops reading/writing it).

UPDATE users u
SET gender = CASE hp.gender
  WHEN 'men' THEN 'male'
  WHEN 'women' THEN 'female'
END
FROM hyrox_profiles hp
WHERE hp.user_id = u.id
  AND u.gender IS NULL
  AND hp.gender IN ('men', 'women');
