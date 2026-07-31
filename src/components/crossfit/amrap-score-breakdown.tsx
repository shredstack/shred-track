"use client";

import { useMemo, useState } from "react";
import { ChevronRight, Check, X } from "lucide-react";
import { decomposeAmrapScore } from "@/lib/crossfit/score-decomposition";
import { formatSecondsAsClock as formatClock } from "@/lib/crossfit/duration-parser";
import type { WorkoutPartDisplay, ScoreDisplay } from "@/types/crossfit";
import { useUserProfile } from "@/hooks/useProfile";
import { normalizeAccountGender, toScoreGender } from "@/lib/gender";

interface AmrapScoreBreakdownProps {
  part: WorkoutPartDisplay;
  score: ScoreDisplay;
}

/**
 * Round-by-round disclosure for an AMRAP score. Renders nothing when
 * decomposition isn't possible (no parsed shapes / non-AMRAP / no rounds).
 *
 * Defaults collapsed; tap the summary to expand. Works on the client only —
 * uses the user-profile query (users.gender, the single source of truth) for
 * gender resolution.
 */
export function AmrapScoreBreakdown({ part, score }: AmrapScoreBreakdownProps) {
  const [open, setOpen] = useState(false);
  const { data: profile } = useUserProfile();

  // Canonical account gender → gendered-Rx side. "male"/"female" resolve
  // directly; "other" is a *set* value with no binary Rx side, so we let the
  // athlete pick which side to score against; a null profile is truly unset.
  const accountGender = normalizeAccountGender(profile?.gender);
  const baseSide = toScoreGender(profile?.gender); // "M" | "F" | null
  const isOther = accountGender === "other";
  const [pickedSide, setPickedSide] = useState<"M" | "F">("M");
  const side = baseSide ?? (isOther ? pickedSide : null);

  const decomposed = useMemo(
    () => decomposeAmrapScore(part, score, side),
    [part, score, side]
  );

  // Does the Rx actually differ by gender for this workout? Only then does the
  // chosen/guessed side change the numbers — otherwise a picker or "set your
  // gender" nudge would be pure noise. Compare the two sides' movement totals.
  const genderMatters = useMemo(() => {
    const m = decomposeAmrapScore(part, score, "M");
    const f = decomposeAmrapScore(part, score, "F");
    return (
      JSON.stringify(m?.perMovementTotals) !==
      JSON.stringify(f?.perMovementTotals)
    );
  }, [part, score]);

  if (!decomposed) return null;
  if (decomposed.rounds.length === 0) return null;

  // Truly unset (no profile gender) and the numbers depend on it → nudge.
  // Gate on the profile having loaded so we don't flash the nudge mid-fetch.
  const showUnsetNudge = !!profile && side == null && genderMatters;
  // Non-binary gender and the numbers depend on the side → let them pick.
  const showSidePicker = isOther && genderMatters;

  return (
    <div className="rounded-md border border-white/[0.04] bg-white/[0.01]">
      <div className="flex w-full items-center gap-1 px-2.5 py-1.5 text-[11px] text-muted-foreground">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="flex flex-1 items-center gap-1 text-left hover:text-foreground"
        >
          <ChevronRight
            className={`size-3 transition-transform ${open ? "rotate-90" : ""}`}
          />
          Round breakdown
          {showUnsetNudge && (
            <span className="ml-1 text-[10px] text-amber-400/80">
              (set your gender for an accurate breakdown — using men&rsquo;s Rx)
            </span>
          )}
        </button>
        {showSidePicker && (
          <span className="flex shrink-0 items-center gap-1 text-[10px]">
            <span className="text-muted-foreground/70">Rx side</span>
            {(["F", "M"] as const).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setPickedSide(s)}
                className={`rounded px-1.5 py-0.5 font-mono transition-colors ${
                  pickedSide === s
                    ? "bg-white/10 text-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {s}
              </button>
            ))}
          </span>
        )}
      </div>
      {open && (
        <div className="space-y-1 border-t border-white/[0.04] px-2.5 py-2 text-[11px]">
          {decomposed.rounds.map((r) => (
            <div
              key={r.roundIndex}
              className="flex items-center gap-2 font-mono"
            >
              <span className="w-12 text-muted-foreground">
                Round {r.roundIndex + 1}
              </span>
              {r.full ? (
                <Check className="size-3 text-emerald-400" />
              ) : (
                <X className="size-3 text-amber-400" />
              )}
              <span className="flex-1 text-foreground/85">
                {r.movements
                  .map((m) =>
                    m.completed === m.prescribed
                      ? formatQuantity(m.completed, m.unit, m.movementName)
                      : `${m.completed}${m.prescribed ? `/${m.prescribed}` : ""} ${unitSuffix(m.unit, m.movementName)}`
                  )
                  .join(" + ")}
                {!r.full && (
                  <span className="ml-1.5 text-amber-400/80">(stopped)</span>
                )}
              </span>
            </div>
          ))}
          {decomposed.perMovementTotals.length > 0 && (
            <div className="mt-1.5 flex items-center gap-2 border-t border-white/[0.04] pt-1.5 font-mono">
              <span className="w-12 text-muted-foreground">Totals</span>
              <span className="text-foreground/85">
                {decomposed.perMovementTotals
                  .map((t) =>
                    formatQuantity(t.total, t.unit, t.movementName, true)
                  )
                  .join(" · ")}
              </span>
            </div>
          )}
          {/* Side cadence runs off the clock, not the rounds — so it gets its
              own line rather than joining the per-round walk above. */}
          {decomposed.sideCadence && (
            <div className="mt-1.5 flex items-start gap-2 border-t border-white/[0.04] pt-1.5 font-mono">
              <span className="w-12 shrink-0 text-cyan-300/80">
                Every {formatClock(decomposed.sideCadence.intervalSeconds)}
              </span>
              <span className="text-foreground/85">
                {decomposed.sideCadence.movements
                  .map((m) =>
                    m.total != null
                      ? `${m.total} ${unitSuffix(m.unit, m.movementName)}`
                      : `${m.perSet} ${unitSuffix(m.unit, m.movementName)} per set`
                  )
                  .join(" · ")}
                {decomposed.sideCadence.sets != null && (
                  <span className="ml-1.5 text-muted-foreground">
                    ({decomposed.sideCadence.sets}{" "}
                    {decomposed.sideCadence.sets === 1 ? "set" : "sets"}
                    {decomposed.sideCadence.movements.some(
                      (m) => m.total != null
                    )
                      ? ` × ${decomposed.sideCadence.movements
                          .map((m) => m.perSet)
                          .join(" + ")}`
                      : ""}
                    )
                  </span>
                )}
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// "12 cal Row" / "36 C2B" style. When `withName` is true, includes the
// movement name (used in totals row); otherwise drops it (already implied
// by the per-round listing).
function formatQuantity(
  value: number,
  unit: "reps" | "cal" | "m",
  movementName: string,
  withName = false
): string {
  const suffix = unitSuffix(unit, movementName);
  if (withName) return `${value} ${suffix}`.trim();
  return suffix.endsWith(movementName) ? `${value} ${suffix}` : `${value} ${suffix}`;
}

function unitSuffix(
  unit: "reps" | "cal" | "m",
  movementName: string
): string {
  if (unit === "cal") return `cal ${movementName}`;
  if (unit === "m") return `m ${movementName}`;
  return movementName;
}
