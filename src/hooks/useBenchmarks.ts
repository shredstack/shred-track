import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import type {
  BenchmarkWorkout,
  BenchmarkCategory,
  BenchmarkCategoryName,
  BenchmarkHistoryResponse,
  RepMaxTarget,
  ScoreAggregation,
  VestRequirement,
} from "@/types/crossfit";
import type { CreatePartInput } from "@/hooks/useWorkouts";

// Sessions the athlete creates by entering a benchmark result directly on
// the benchmark screen are stamped with this source so history can tell
// them apart from PRs detected off a logged daily workout. Both are kept.
export const MANUAL_BENCHMARK_SOURCE = "manual_benchmark";

async function fetchBenchmarks(params?: {
  search?: string;
  category?: BenchmarkCategory;
  benchmarkCategory?: BenchmarkCategoryName;
  communityId?: string;
  includeStats?: boolean;
}): Promise<BenchmarkWorkout[]> {
  const searchParams = new URLSearchParams();
  if (params?.search) searchParams.set("search", params.search);
  if (params?.category) searchParams.set("category", params.category);
  if (params?.benchmarkCategory)
    searchParams.set("benchmarkCategory", params.benchmarkCategory);
  if (params?.communityId) searchParams.set("communityId", params.communityId);
  if (params?.includeStats) searchParams.set("includeStats", "true");

  const url = `/api/benchmarks${searchParams.toString() ? `?${searchParams}` : ""}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error("Failed to fetch benchmarks");
  return response.json();
}

export function useBenchmarks(params?: {
  search?: string;
  category?: BenchmarkCategory;
  benchmarkCategory?: BenchmarkCategoryName;
  communityId?: string;
  includeStats?: boolean;
}) {
  return useQuery({
    queryKey: ["benchmarks", params],
    queryFn: () => fetchBenchmarks(params),
  });
}

// Returns BenchmarkHistory for non-weightlifting benchmarks, and
// WeightliftingBenchmarkHistory for weightlifting ones (discriminated by
// presence of `repMaxHistory`).
export function useBenchmarkHistory(benchmarkId: string | null) {
  return useQuery({
    queryKey: ["benchmark-history", benchmarkId],
    queryFn: async (): Promise<BenchmarkHistoryResponse> => {
      const response = await fetch(`/api/benchmarks/${benchmarkId}/history`);
      if (!response.ok) throw new Error("Failed to fetch benchmark history");
      return response.json();
    },
    enabled: !!benchmarkId,
  });
}

export interface CreateBenchmarkInput {
  name: string;
  description?: string;
  category?: BenchmarkCategoryName | null;
  communityId?: string;
  isPartner?: boolean;
  partnerCount?: number;
  // "total_reps" → sections sum into one combined score. Omit for per-part.
  scoreAggregation?: ScoreAggregation | null;
  // Vest requirement carried onto the benchmark template (e.g. Murph).
  vestRequirement?: VestRequirement;
  vestWeightMaleLb?: number;
  vestWeightFemaleLb?: number;
  parts: CreatePartInput[];
}

export function useCreateBenchmark() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (data: CreateBenchmarkInput) => {
      const response = await fetch("/api/benchmarks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      if (!response.ok) {
        const err = await response.json();
        throw new Error(err.error || "Failed to create benchmark");
      }
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["benchmarks"] });
    },
  });
}

export function useDeleteBenchmark() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (id: string) => {
      const response = await fetch(`/api/benchmarks/${id}`, {
        method: "DELETE",
      });
      if (!response.ok) {
        const err = await response.json();
        throw new Error(err.error || "Failed to delete benchmark");
      }
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["benchmarks"] });
    },
  });
}

export function useCreateWorkoutFromBenchmark() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (data: {
      benchmarkWorkoutId: string;
      workoutDate: string;
      communityId?: string;
      isPartner?: boolean;
      partnerCount?: number;
      // Pass MANUAL_BENCHMARK_SOURCE when the athlete is logging their own
      // result inline (benchmarks screen). Omit when merely programming the
      // benchmark onto a day to log later — that's a normal WOD, not a
      // manual benchmark entry.
      source?: string;
    }) => {
      const response = await fetch("/api/workouts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      if (!response.ok) {
        const err = await response.json();
        throw new Error(err.error || "Failed to create workout");
      }
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["workouts"] });
      queryClient.invalidateQueries({ queryKey: ["benchmarks"] });
    },
  });
}

// Log a weightlifting rep-max directly from the benchmark screen: the
// athlete enters a weight for a chosen rep target and we record a
// completed attempt in one shot — no bouncing to the WODs screen.
//
// Two writes:
//   1. POST /api/workouts — a single-movement for_load session on the
//      chosen date. The server's auto-link inference ties it to the
//      canonical weightlifting benchmark template for this movement.
//   2. POST /api/scores — the weight as one completed set at `repTarget`
//      reps. The rep-max views classify purely from each set's `reps`
//      (the canonical template has no rep scheme), so the set entry MUST
//      carry reps = repTarget or the attempt won't land in the right
//      1/2/3/5RM bucket.
//
// `workoutPartId` / `workoutMovementId` are the canonical benchmark
// template's for_load part + movement rows (from `benchmark.parts[0]`);
// the auto-linked session points at that same template, so the score
// attaches there.
export function useLogRepMaxBenchmark() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (data: {
      movementId: string;
      movementName: string;
      repTarget: RepMaxTarget;
      weightLbs: number;
      workoutDate: string;
      workoutPartId: string;
      workoutMovementId: string;
    }) => {
      const workoutRes = await fetch("/api/workouts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: `${data.movementName} ${data.repTarget}RM`,
          workoutDate: data.workoutDate,
          source: MANUAL_BENCHMARK_SOURCE,
          parts: [
            {
              workoutType: "for_load",
              repScheme: String(data.repTarget),
              movements: [
                {
                  movementId: data.movementId,
                  prescribedReps: String(data.repTarget),
                },
              ],
            },
          ],
        }),
      });
      if (!workoutRes.ok) {
        const err = await workoutRes.json().catch(() => null);
        throw new Error(err?.error || "Failed to log benchmark");
      }
      const session = await workoutRes.json();
      const sessionId: string | undefined = session?.id;
      if (!sessionId) throw new Error("Failed to log benchmark");

      const scoreRes = await fetch("/api/scores", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workoutId: sessionId,
          workoutPartId: data.workoutPartId,
          division: "rx",
          weightLbs: data.weightLbs,
          movementDetails: [
            {
              workoutMovementId: data.workoutMovementId,
              wasRx: true,
              setEntries: [{ weight: data.weightLbs, reps: data.repTarget }],
            },
          ],
        }),
      });
      if (!scoreRes.ok) {
        const err = await scoreRes.json().catch(() => null);
        // The session was created but the score failed. Best-effort
        // cleanup so a retry doesn't strand an empty attempt.
        void fetch(`/api/workouts/${sessionId}`, { method: "DELETE" });
        throw new Error(err?.error || "Failed to log benchmark");
      }
      return scoreRes.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["workouts"] });
      queryClient.invalidateQueries({ queryKey: ["benchmarks"] });
      queryClient.invalidateQueries({ queryKey: ["benchmark-history"] });
    },
  });
}
