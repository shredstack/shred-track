// ============================================
// Gender — single source of truth
// ============================================
//
// `users.gender` is the canonical, account-level gender for an athlete.
// It stores one of "male" | "female" | "other" (or null when unset).
//
// Two other representations exist for feature-specific reasons and must
// always be *derived* from the canonical value — never stored independently:
//   - HYROX ("women" | "men") — division/plan selection has no "other" side.
//   - Score decomposition ("M" | "F") — gendered Rx has no "other" side.
//
// Every mapping between representations lives in this file so the app has
// exactly one place that knows how the concepts relate.

export type AccountGender = "male" | "female" | "other";
export type HyroxGender = "women" | "men";
export type ScoreGender = "M" | "F";

/**
 * Coerce an arbitrary stored/incoming value to the canonical account gender.
 * Tolerates the HYROX spelling ("women"/"men") so a legacy or mis-routed
 * value still resolves instead of silently reading as "unset".
 */
export function normalizeAccountGender(
  raw: string | null | undefined
): AccountGender | null {
  if (raw === "male" || raw === "female" || raw === "other") return raw;
  if (raw === "men") return "male";
  if (raw === "women") return "female";
  return null;
}

/**
 * Canonical account gender → HYROX division side. "other" and unset have no
 * canonical side, so callers should let the athlete pick a division explicitly.
 */
export function toHyroxGender(
  raw: string | null | undefined
): HyroxGender | null {
  const g = normalizeAccountGender(raw);
  if (g === "male") return "men";
  if (g === "female") return "women";
  return null;
}

/** HYROX division side → canonical account gender. */
export function fromHyroxGender(
  raw: string | null | undefined
): AccountGender | null {
  if (raw === "men") return "male";
  if (raw === "women") return "female";
  return normalizeAccountGender(raw);
}

/**
 * Canonical account gender → gendered-Rx side. "other" and unset return null;
 * callers decide the fallback (unset → nudge to set gender; "other" → let the
 * athlete pick which side to score against).
 */
export function toScoreGender(
  raw: string | null | undefined
): ScoreGender | null {
  const g = normalizeAccountGender(raw);
  if (g === "male") return "M";
  if (g === "female") return "F";
  return null;
}
