"use client";

import { useState } from "react";
import { Loader2, Star, Trophy, Waves } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type {
  BenchmarkAttempt,
  EnduranceDistanceVariant,
} from "@/types/crossfit";
import { MANUAL_BENCHMARK_SOURCE } from "@/hooks/useBenchmarks";
import { formatShortDate } from "@/lib/format-date";

interface Props {
  variants: EnduranceDistanceVariant[];
  // Called when the athlete enters a time and saves it for a distance. The
  // parent records a completed for_time attempt on the selected date.
  onSaveTime: (distanceMeters: number, timeSeconds: number) => void;
  // The distance currently being saved (disables that tab's input), or null.
  savingDistance: number | null;
}

// mm:ss (or ss) → seconds. Returns null on malformed input. Accepts "7:30",
// "07:30", "90" (seconds), "1:02:03" (h:mm:ss for long 5 k efforts).
export function parseTimeToSeconds(input: string): number | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const parts = trimmed.split(":").map((p) => p.trim());
  if (parts.some((p) => p === "" || !/^\d+$/.test(p))) return null;
  const nums = parts.map((p) => parseInt(p, 10));
  let seconds = 0;
  for (const n of nums) seconds = seconds * 60 + n;
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

export function formatSeconds(total: number): string {
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${m.toString().padStart(2, "0")}:${s
      .toString()
      .padStart(2, "0")}`;
  }
  return `${m}:${s.toString().padStart(2, "0")}`;
}

// Renders the per-distance tab strip for an endurance benchmark. Each tab
// shows the fastest-time PR card on top, a sorted history list, and an inline
// time entry so the athlete can log a new effort without leaving the screen.
export function EnduranceBenchmarkTabs({
  variants,
  onSaveTime,
  savingDistance,
}: Props) {
  // No buckets to show (e.g. a movement flagged endurance but not mapped to a
  // known kind). Render a hint instead of an empty, unusable tab strip.
  if (variants.length === 0) {
    return (
      <div className="rounded-md border border-dashed border-white/[0.06] py-6 text-center text-xs text-muted-foreground">
        No distances available for this benchmark yet.
      </div>
    );
  }

  // Default to the shortest distance the athlete has data for, else the first
  // bucket.
  const firstWithData = variants.find((v) => v.attempts.length > 0);
  const defaultDistance = (
    firstWithData?.distanceMeters ?? variants[0].distanceMeters
  ).toString();

  return (
    <Tabs defaultValue={defaultDistance} className="w-full">
      <TabsList className="w-full">
        {variants.map((v) => (
          <TabsTrigger key={v.distanceMeters} value={v.distanceMeters.toString()}>
            {v.label}
            {v.attempts.length > 0 && (
              <span className="ml-1 text-[10px] opacity-60">
                · {v.attempts.length}
              </span>
            )}
          </TabsTrigger>
        ))}
      </TabsList>

      {variants.map((v) => (
        <TabsContent
          key={v.distanceMeters}
          value={v.distanceMeters.toString()}
          className="space-y-3"
        >
          {v.pr ? (
            <div className="flex items-center justify-between rounded-md border border-cyan-500/30 bg-cyan-500/10 px-3 py-2">
              <div className="flex items-center gap-2">
                <Trophy className="size-4 text-cyan-300" />
                <div className="flex flex-col">
                  <span className="text-base font-semibold text-cyan-100">
                    {formatSeconds(v.pr.timeSeconds)}
                  </span>
                  <span className="text-[11px] text-muted-foreground">
                    Set {formatShortDate(v.pr.workoutDate)}
                  </span>
                </div>
              </div>
              <Badge className="border border-cyan-500/30 bg-cyan-500/15 text-cyan-300 hover:bg-cyan-500/15">
                {v.label} PR
              </Badge>
            </div>
          ) : (
            <div className="rounded-md border border-dashed border-white/[0.06] py-4 text-center text-xs text-muted-foreground">
              No {v.label} time logged yet — enter it below.
            </div>
          )}

          {v.attempts.length > 0 && (
            <div className="flex flex-col gap-1.5">
              {v.attempts.map((a) => (
                <EnduranceAttemptRow key={a.scoreId} attempt={a} />
              ))}
            </div>
          )}

          <EnduranceEntry
            distanceMeters={v.distanceMeters}
            label={v.label}
            onSave={onSaveTime}
            saving={savingDistance === v.distanceMeters}
          />
        </TabsContent>
      ))}
    </Tabs>
  );
}

// Inline "enter your time" row for one distance. Holds its own draft so
// switching tabs doesn't leak a half-typed time between distances.
function EnduranceEntry({
  distanceMeters,
  label,
  onSave,
  saving,
}: {
  distanceMeters: number;
  label: string;
  onSave: (distanceMeters: number, timeSeconds: number) => void;
  saving: boolean;
}) {
  const [draft, setDraft] = useState("");
  const seconds = parseTimeToSeconds(draft);
  const valid = seconds != null;

  const submit = () => {
    if (!valid || saving) return;
    onSave(distanceMeters, seconds);
    setDraft("");
  };

  return (
    <div className="flex items-end gap-2 rounded-md border border-border/40 bg-muted/20 p-2">
      <div className="flex-1 space-y-1">
        <label
          htmlFor={`endurance-${distanceMeters}`}
          className="text-[11px] font-medium text-muted-foreground"
        >
          Your {label} time
        </label>
        <Input
          id={`endurance-${distanceMeters}`}
          type="text"
          inputMode="numeric"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") submit();
          }}
          placeholder="mm:ss"
          className="w-28"
          autoComplete="off"
        />
      </div>
      <Button size="sm" onClick={submit} disabled={!valid || saving}>
        {saving ? (
          <>
            <Loader2 className="size-4 animate-spin" />
            Saving
          </>
        ) : (
          `Save ${label}`
        )}
      </Button>
    </div>
  );
}

function EnduranceAttemptRow({ attempt }: { attempt: BenchmarkAttempt }) {
  const display =
    attempt.timeSeconds != null ? formatSeconds(attempt.timeSeconds) : "—";
  const provenance = attempt.source?.startsWith("hyrox")
    ? "HYROX"
    : attempt.source === MANUAL_BENCHMARK_SOURCE
      ? "Manual"
      : "Detected";
  return (
    <div className="flex items-center justify-between gap-2 rounded-md border border-border/40 bg-muted/20 px-3 py-2">
      <div className="flex items-center gap-2">
        <span className="text-sm font-semibold">{display}</span>
        {attempt.isPR && (
          <Badge className="gap-1 border border-cyan-500/30 bg-cyan-500/15 text-cyan-300 hover:bg-cyan-500/15">
            <Star className="size-3" />
            PR
          </Badge>
        )}
        <Badge
          variant="outline"
          className="gap-1 text-[10px] text-muted-foreground"
        >
          {provenance === "HYROX" && <Waves className="size-2.5" />}
          {provenance}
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
