"use client";

import { useState } from "react";
import { Loader2, Star, Trophy } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  REP_MAX_TARGETS,
  type BenchmarkAttempt,
  type RepMaxTarget,
  type WeightliftingRepMaxVariant,
} from "@/types/crossfit";
import { MANUAL_BENCHMARK_SOURCE } from "@/hooks/useBenchmarks";
import { formatShortDate } from "@/lib/format-date";

interface Props {
  variants: WeightliftingRepMaxVariant[];
  // Called when the athlete enters a weight and saves it for a rep target.
  // The parent records a completed attempt on the selected date.
  onSaveWeight: (repTarget: RepMaxTarget, weightLbs: number) => void;
  // The rep target currently being saved (disables that tab's input), or
  // null when idle.
  savingTarget: RepMaxTarget | null;
}

// Renders the 1RM / 2RM / 3RM / 5RM tab strip for a weightlifting benchmark.
// Each tab shows the PR card on top, a sorted history list, and an inline
// weight entry so the athlete can update their max without leaving the
// screen.
export function WeightliftingBenchmarkTabs({
  variants,
  onSaveWeight,
  savingTarget,
}: Props) {
  // Default to the lowest rep target the athlete has data for, falling back
  // to 1RM. Athletes who care about strength typically check 1RM first.
  const firstWithData = variants.find((v) => v.attempts.length > 0);
  const defaultTarget = (firstWithData?.repTarget ?? 1).toString();

  const variantsByTarget = new Map(
    variants.map((v) => [v.repTarget, v] as const)
  );

  return (
    <Tabs defaultValue={defaultTarget} className="w-full">
      <TabsList className="w-full">
        {REP_MAX_TARGETS.map((target) => {
          const v = variantsByTarget.get(target);
          return (
            <TabsTrigger key={target} value={target.toString()}>
              {target}RM
              {v && v.attempts.length > 0 && (
                <span className="ml-1 text-[10px] opacity-60">
                  · {v.attempts.length}
                </span>
              )}
            </TabsTrigger>
          );
        })}
      </TabsList>

      {REP_MAX_TARGETS.map((target) => {
        const v = variantsByTarget.get(target) ?? {
          repTarget: target,
          attempts: [],
          pr: null,
        };
        return (
          <TabsContent
            key={target}
            value={target.toString()}
            className="space-y-3"
          >
            {v.pr ? (
              <div className="flex items-center justify-between rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2">
                <div className="flex items-center gap-2">
                  <Trophy className="size-4 text-amber-400" />
                  <div className="flex flex-col">
                    <span className="text-base font-semibold text-amber-100">
                      {v.pr.weightLbs} lb
                    </span>
                    <span className="text-[11px] text-muted-foreground">
                      Set {formatShortDate(v.pr.workoutDate)}
                    </span>
                  </div>
                </div>
                <Badge className="border border-amber-500/30 bg-amber-500/15 text-amber-300 hover:bg-amber-500/15">
                  {target}RM PR
                </Badge>
              </div>
            ) : (
              <div className="rounded-md border border-dashed border-white/[0.06] py-4 text-center text-xs text-muted-foreground">
                No {target}RM logged yet — enter it below.
              </div>
            )}

            {v.attempts.length > 0 && (
              <div className="flex flex-col gap-1.5">
                {v.attempts.map((a) => (
                  <RepMaxAttemptRow key={a.scoreId} attempt={a} />
                ))}
              </div>
            )}

            <RepMaxEntry
              repTarget={target}
              onSave={onSaveWeight}
              saving={savingTarget === target}
            />
          </TabsContent>
        );
      })}
    </Tabs>
  );
}

// Inline "enter your max" row for one rep target. Holds its own draft so
// switching tabs doesn't leak a half-typed weight between targets.
function RepMaxEntry({
  repTarget,
  onSave,
  saving,
}: {
  repTarget: RepMaxTarget;
  onSave: (repTarget: RepMaxTarget, weightLbs: number) => void;
  saving: boolean;
}) {
  const [draft, setDraft] = useState("");
  const weight = Number(draft);
  const valid = Number.isFinite(weight) && weight > 0;

  const submit = () => {
    if (!valid || saving) return;
    onSave(repTarget, weight);
    setDraft("");
  };

  return (
    <div className="flex items-end gap-2 rounded-md border border-border/40 bg-muted/20 p-2">
      <div className="flex-1 space-y-1">
        <label
          htmlFor={`repmax-${repTarget}`}
          className="text-[11px] font-medium text-muted-foreground"
        >
          Your {repTarget}RM
        </label>
        <div className="flex items-center gap-1.5">
          <Input
            id={`repmax-${repTarget}`}
            type="number"
            inputMode="decimal"
            min={0}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") submit();
            }}
            placeholder="Weight"
            className="w-28"
            autoComplete="off"
          />
          <span className="text-sm text-muted-foreground">lb</span>
        </div>
      </div>
      <Button size="sm" onClick={submit} disabled={!valid || saving}>
        {saving ? (
          <>
            <Loader2 className="size-4 animate-spin" />
            Saving
          </>
        ) : (
          `Save ${repTarget}RM`
        )}
      </Button>
    </div>
  );
}

function RepMaxAttemptRow({ attempt }: { attempt: BenchmarkAttempt }) {
  const display =
    attempt.scoreText ??
    (attempt.weightLbs != null ? `${attempt.weightLbs} lb` : "—");
  const isManual = attempt.source === MANUAL_BENCHMARK_SOURCE;
  return (
    <div className="flex items-center justify-between gap-2 rounded-md border border-border/40 bg-muted/20 px-3 py-2">
      <div className="flex items-center gap-2">
        <span className="text-sm font-semibold">{display}</span>
        {attempt.isPR && (
          <Badge className="gap-1 border border-amber-500/30 bg-amber-500/15 text-amber-300 hover:bg-amber-500/15">
            <Star className="size-3" />
            PR
          </Badge>
        )}
        <Badge
          variant="outline"
          className="text-[10px] text-muted-foreground"
        >
          {isManual ? "Manual" : "Detected"}
        </Badge>
      </div>
      <div className="flex flex-col items-end gap-0.5">
        <span className="text-xs text-muted-foreground">
          {formatShortDate(attempt.workoutDate)}
        </span>
        <Badge
          variant="outline"
          className="text-[10px] uppercase text-muted-foreground"
        >
          {attempt.division.replace("_", " ")}
        </Badge>
      </div>
    </div>
  );
}
