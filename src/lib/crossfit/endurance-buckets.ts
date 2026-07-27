// ---------------------------------------------------------------------------
// Endurance benchmarks: pure constants & helpers (no DB imports)
// ---------------------------------------------------------------------------
//
// Split out from endurance-benchmarks.ts so client components (the benchmarks
// page, tabs) can import bucket definitions and parsing without pulling the
// server-only Drizzle client into the browser bundle. The server module
// re-exports everything here.

// An endurance "kind" groups movements that share a distance-bucket set and a
// HYROX station bridge.
export type EnduranceKind = "run" | "row" | "ski" | "bike";

export interface DistanceBucket {
  meters: number;
  label: string;
}

// Canonical distance buckets per kind — the endurance analogue of the
// [1, 2, 3, 5] rep-max targets. A logged effort snaps to the nearest bucket
// within tolerance; an off-bucket distance (e.g. a 300 m run) is ignored, the
// same way a mixed rep ladder matches no rep-max target.
export const ENDURANCE_BUCKETS: Record<EnduranceKind, DistanceBucket[]> = {
  run: [
    { meters: 200, label: "200 m" },
    { meters: 400, label: "400 m" },
    { meters: 800, label: "800 m" },
    { meters: 1000, label: "1 km" },
    { meters: 1600, label: "Mile" },
    { meters: 5000, label: "5 km" },
  ],
  row: [
    { meters: 500, label: "500 m" },
    { meters: 1000, label: "1 km" },
    { meters: 2000, label: "2 km" },
    { meters: 5000, label: "5 km" },
  ],
  ski: [
    { meters: 500, label: "500 m" },
    { meters: 1000, label: "1 km" },
    { meters: 2000, label: "2 km" },
    { meters: 5000, label: "5 km" },
  ],
  bike: [
    { meters: 1000, label: "1 km" },
    { meters: 2000, label: "2 km" },
    { meters: 5000, label: "5 km" },
    { meters: 10000, label: "10 km" },
  ],
};

// Movement canonicalName → endurance kind. The seed flags exactly these
// movements with is_endurance_benchmark = true. Keep in sync with the seed.
export const ENDURANCE_MOVEMENT_KINDS: Record<string, EnduranceKind> = {
  Run: "run",
  Row: "row",
  SkiErg: "ski",
  "Bike (Echo)": "bike",
  "Bike (Assault)": "bike",
};

// Endurance kind → HYROX station string (see STATION_ORDER in hyrox-data.ts).
// Only row & ski have HYROX station analogues (both 1 km). Run & bike have no
// HYROX station, so they never bridge.
export const KIND_TO_HYROX_STATION: Partial<Record<EnduranceKind, string>> = {
  row: "Rowing",
  ski: "SkiErg",
};

export function enduranceKindForMovement(
  canonicalName: string | null | undefined
): EnduranceKind | null {
  if (!canonicalName) return null;
  return ENDURANCE_MOVEMENT_KINDS[canonicalName] ?? null;
}

// Parse a prescribed-distance string into meters. Handles "1600m",
// "1,600 m", "1000 m", "1k", "1 km", "1 mile", "5k", "400m", bare "400".
// Returns null when nothing numeric is present.
export function parseDistanceMeters(
  text: string | null | undefined
): number | null {
  if (!text) return null;
  const s = text.trim().toLowerCase().replace(/,/g, "");
  const m = s.match(/([\d.]+)\s*(miles|mile|mi|km|k|m)?/);
  if (!m) return null;
  const value = parseFloat(m[1]);
  if (!Number.isFinite(value) || value <= 0) return null;
  const unit = m[2] ?? "m";
  switch (unit) {
    case "mi":
    case "mile":
    case "miles":
      return Math.round(value * 1609.34);
    case "km":
    case "k":
      return Math.round(value * 1000);
    default:
      return Math.round(value);
  }
}

const BUCKET_TOLERANCE = 0.03; // ±3%, floored to a 15 m absolute window

// Snap a distance in meters to the nearest bucket for a kind, or null when it
// falls outside every bucket's tolerance. The absolute 15 m floor keeps short
// buckets (200 m) from being too strict while the 3 % ratio lets a logged
// 1609 m "mile" match the 1600 m bucket.
export function snapToBucket(
  kind: EnduranceKind,
  meters: number
): DistanceBucket | null {
  let best: DistanceBucket | null = null;
  let bestDiff = Infinity;
  for (const b of ENDURANCE_BUCKETS[kind]) {
    const diff = Math.abs(b.meters - meters);
    const tol = Math.max(b.meters * BUCKET_TOLERANCE, 15);
    if (diff <= tol && diff < bestDiff) {
      best = b;
      bestDiff = diff;
    }
  }
  return best;
}
