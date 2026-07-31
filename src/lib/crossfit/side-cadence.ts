// ============================================
// Side Cadence
// ============================================
//
// A "side cadence" is a movement performed on a recurring interval *alongside*
// the part's main task rather than as part of it. Two shapes:
//
//   Kalsu-style  — "100 thrusters for time, EMOM 5 burpees". The main task is
//                  the score; the cadence is the tax. Usually open-ended (the
//                  clock stops when the main task is done).
//   AMRAP-style  — "AMRAP 12: 24 double-unders + 12 T2B, every 2:00 do 12 box
//                  jumps". The AMRAP round is *only* the main movements; the
//                  cadence interrupts them on a fixed clock, so a score of
//                  "4 + 25" means 4 rounds of the main task — and, separately,
//                  6 sets of box jumps (12:00 ÷ 2:00, starting at 0:00).
//
// The cadence movements must never be folded into the round list or the
// reps-per-round multiplier — doing so double-counts them and makes "rounds"
// mean two different things at once.

type CadenceFlagged = { isSideCadence?: boolean | null };

type CadencePart = {
  workoutType?: string | null;
  amrapDurationSeconds?: number | null;
  timeCapSeconds?: number | null;
  sideCadenceIntervalSeconds?: number | null;
  sideCadenceOpenEnded?: boolean | null;
};

/**
 * Partition a part's movements into the main task and the side cadence.
 * Order within each group is preserved.
 */
export function splitSideCadence<T extends CadenceFlagged>(
  movements: readonly T[]
): { main: T[]; cadence: T[] } {
  const main: T[] = [];
  const cadence: T[] = [];
  for (const m of movements) {
    if (m.isSideCadence) cadence.push(m);
    else main.push(m);
  }
  return { main, cadence };
}

/**
 * True when this part actually renders as a side-cadence workout — it needs
 * both a cadence interval AND at least one movement flagged onto it. An
 * interval with nothing assigned is a half-finished authoring state, not a
 * cadence; treating it as one would mysteriously empty the movement list.
 */
export function hasSideCadence(
  part: CadencePart & { movements: readonly CadenceFlagged[] }
): boolean {
  if (!part.sideCadenceIntervalSeconds) return false;
  return part.movements.some((m) => m.isSideCadence);
}

/**
 * The clock the cadence runs against, in seconds. An AMRAP's clock is its
 * duration; everything else falls back to the time cap. Returns null when the
 * cadence is open-ended (runs until the main task is done, so the set count
 * depends on the athlete's result, not the prescription).
 */
export function sideCadenceClockSeconds(part: CadencePart): number | null {
  if (part.sideCadenceOpenEnded) return null;
  if (part.workoutType === "amrap" && part.amrapDurationSeconds) {
    return part.amrapDurationSeconds;
  }
  return part.timeCapSeconds ?? null;
}

/**
 * How many times the cadence movement is performed over the part's clock.
 *
 * The first set fires at 0:00 (standard EMOM convention), so a 12:00 clock on
 * a 2:00 cadence gives sets at 0/2/4/6/8/10 = 6, not 5 — hence `ceil`, which
 * also handles a clock that isn't an exact multiple (13:00 ÷ 2:00 → sets at
 * 0/2/4/6/8/10/12 = 7).
 *
 * Returns null when it can't be derived (open-ended cadence, no clock, or no
 * interval) — callers should omit the figure rather than guess.
 */
export function sideCadenceSetCount(part: CadencePart): number | null {
  const interval = part.sideCadenceIntervalSeconds;
  if (!interval || interval <= 0) return null;
  const clock = sideCadenceClockSeconds(part);
  if (!clock || clock <= 0) return null;
  return Math.ceil(clock / interval);
}
