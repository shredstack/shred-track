"use client";

import { useCallback, useState } from "react";
import { SmartBuilder } from "@/components/crossfit/smart-builder";
import { builderPartToPayload } from "@/lib/crossfit/builder-payload";
import type {
  WorkoutBuilderForm,
  ScoreAggregation,
  VestRequirement,
} from "@/types/crossfit";
import type { CreatePartInput } from "@/hooks/useWorkouts";

// Multi-part payload shape sent to the benchmark API. Mirrors
// CreateWorkoutInput's `parts` shape so the two callers (workout / benchmark)
// can't drift apart on which part fields the server accepts.
export interface BenchmarkFormData {
  name: string;
  description: string;
  isPartner?: boolean;
  partnerCount?: number;
  // "total_reps" → all sections sum into one combined score. Null/omitted →
  // each section is scored + PR'd on its own (the default).
  scoreAggregation?: ScoreAggregation | null;
  // Vest requirement carried onto the benchmark template (e.g. Murph).
  vestRequirement?: VestRequirement;
  vestWeightMaleLb?: number;
  vestWeightFemaleLb?: number;
  parts: CreatePartInput[];
}

interface BenchmarkFormProps {
  onSave: (data: BenchmarkFormData) => void;
  onCancel: () => void;
  isLoading?: boolean;
}

// The benchmark builder is the Smart Builder with two differences: the name is
// required (it's the benchmark's identity), there's no date, and an extra
// "combine score" toggle. Everything else — parts, vest, partner, notes/story —
// is the exact same SmartBuilder experience an athlete gets logging a personal
// WOD, so the two flows share one component instead of drifting apart.
export function BenchmarkForm({
  onSave,
  onCancel,
  isLoading,
}: BenchmarkFormProps) {
  const [combineScore, setCombineScore] = useState(false);

  const handleFormSave = useCallback(
    (form: WorkoutBuilderForm) => {
      const partsPayload = form.parts
        .map(builderPartToPayload)
        .filter((p): p is CreatePartInput => p !== null);
      if (partsPayload.length === 0) return;
      onSave({
        name: form.title.trim(),
        // SmartBuilder's "Notes" field carries the benchmark's story/description.
        description: form.description ?? "",
        isPartner: !!form.isPartner,
        partnerCount:
          form.isPartner && form.partnerCount
            ? parseInt(form.partnerCount, 10)
            : undefined,
        // Combined scoring only means something across multiple sections; coerce
        // to null on a single-part benchmark so the server never rejects it.
        scoreAggregation:
          combineScore && partsPayload.length >= 2 ? "total_reps" : null,
        vestRequirement: form.vestRequirement ?? "none",
        vestWeightMaleLb: form.vestWeightMaleLb
          ? parseFloat(form.vestWeightMaleLb)
          : undefined,
        vestWeightFemaleLb: form.vestWeightFemaleLb
          ? parseFloat(form.vestWeightFemaleLb)
          : undefined,
        parts: partsPayload,
      });
    },
    [combineScore, onSave]
  );

  return (
    <SmartBuilder
      onSave={handleFormSave}
      onCancel={onCancel}
      saveLabel={isLoading ? "Saving..." : "Save Benchmark"}
      requireTitle
      hideDateInput
      extraFields={
        <label className="flex cursor-pointer items-start gap-2 rounded-md border border-border/50 bg-muted/20 p-3">
          <input
            type="checkbox"
            className="mt-0.5 size-4 shrink-0 accent-primary"
            checked={combineScore}
            onChange={(e) => setCombineScore(e.target.checked)}
          />
          <span className="space-y-0.5">
            <span className="block text-sm font-medium">
              Score as one combined total
            </span>
            <span className="block text-xs text-muted-foreground">
              Sum every section into a single &ldquo;total reps&rdquo; score
              (e.g. Hero WODs scored for total reps). Only applies when the
              benchmark has multiple sections. Athletes still log each section;
              the benchmark PR is the combined total.
            </span>
          </span>
        </label>
      }
    />
  );
}
