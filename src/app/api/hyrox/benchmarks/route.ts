import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { hyroxStationBenchmarks, movements } from "@/db/schema";
import { and, eq, desc, inArray } from "drizzle-orm";
import { getSessionUser } from "@/lib/session";
import {
  deriveEnduranceEfforts,
  enduranceKindForMovement,
  KIND_TO_HYROX_STATION,
} from "@/lib/crossfit/endurance-benchmarks";

// Bridge CrossFit endurance efforts (row / ski erg logged in the CrossFit
// portal) into synthetic HYROX station benchmark rows so the HYROX best-times
// view picks them up. Only the canonical 1 km station distance is bridged —
// that's the actual HYROX station distance, so a 2 k/5 k row doesn't muddy the
// "Rowing" best time. These rows are read-only in the UI (no sourceRaceId, a
// "crossfit" source label) and never persisted.
async function crossfitDerivedStationRows(userId: string) {
  const enduranceMovements = await db
    .select({
      id: movements.id,
      canonicalName: movements.canonicalName,
    })
    .from(movements)
    .where(
      and(
        eq(movements.isEnduranceBenchmark, true),
        inArray(movements.canonicalName, ["Row", "SkiErg"])
      )
    );

  const rows: Array<typeof hyroxStationBenchmarks.$inferSelect> = [];
  for (const mv of enduranceMovements) {
    const kind = enduranceKindForMovement(mv.canonicalName);
    if (!kind) continue;
    const station = KIND_TO_HYROX_STATION[kind];
    if (!station) continue;
    const efforts = await deriveEnduranceEfforts(db, userId, mv.id, kind);
    for (const e of efforts) {
      if (e.distanceMeters !== 1000) continue; // canonical HYROX station distance
      rows.push({
        id: `cf:${e.scoreId}`,
        userId,
        station,
        timeSeconds: e.timeSeconds,
        distanceMeters: e.distanceMeters,
        reps: null,
        weightKg: null,
        weightLabel: null,
        loggedAt: new Date(e.createdAt),
        source: "crossfit",
        notes: e.notes,
        sourceRaceId: null,
      });
    }
  }
  return rows;
}

// GET /api/hyrox/benchmarks — get user's station benchmarks
export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const station = req.nextUrl.searchParams.get("station");

  const [stored, derived] = await Promise.all([
    db
      .select()
      .from(hyroxStationBenchmarks)
      .where(eq(hyroxStationBenchmarks.userId, user.id))
      .orderBy(desc(hyroxStationBenchmarks.loggedAt))
      .limit(100),
    crossfitDerivedStationRows(user.id),
  ]);

  const merged = [...stored, ...derived].sort(
    (a, b) => b.loggedAt.getTime() - a.loggedAt.getTime()
  );

  // If station filter, apply in-memory (simpler than building dynamic and())
  const filtered = station
    ? merged.filter((r) => r.station === station)
    : merged;

  return NextResponse.json(filtered);
}

// POST /api/hyrox/benchmarks — log a station benchmark
export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await req.json();
  const { station, timeSeconds } = body;

  if (!station || !timeSeconds) {
    return NextResponse.json({ error: "station and timeSeconds are required" }, { status: 400 });
  }

  const [benchmark] = await db
    .insert(hyroxStationBenchmarks)
    .values({
      userId: user.id,
      station,
      timeSeconds,
      source: body.source || "manual",
      notes: body.notes || null,
    })
    .returning();

  return NextResponse.json(benchmark, { status: 201 });
}
