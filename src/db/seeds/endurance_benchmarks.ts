// ---------------------------------------------------------------------------
// Auto-generated endurance benchmarks.
//
// One benchmark per endurance-applicable monostructural movement (Run, Row,
// SkiErg, Bike). The per-distance "fastest time" tabs are derived at query
// time from the athlete's for_time / timed_rounds history plus bridged HYROX
// station benchmarks — no per-distance rows.
//
// Idempotent: flags the movements (is_endurance_benchmark = true), then upserts
// one template per movement keyed on movements.id via the partial unique index
// `crossfit_workouts_endurance_movement_unique`. Safe to re-run.
//
// See src/lib/crossfit/endurance-benchmarks.ts.
// ---------------------------------------------------------------------------

import { config } from "dotenv";
config({ path: ".env.local" });

import { fileURLToPath } from "url";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { inArray } from "drizzle-orm";
import * as schema from "../schema";
import {
  ENDURANCE_MOVEMENT_KINDS,
  ensureEnduranceBenchmark,
} from "@/lib/crossfit/endurance-benchmarks";

// The canonicalNames the endurance system recognizes. Keep in sync with
// ENDURANCE_MOVEMENT_KINDS.
const ENDURANCE_MOVEMENT_NAMES = Object.keys(ENDURANCE_MOVEMENT_KINDS);

export async function run() {
  const client = postgres(process.env.DATABASE_URL!);
  const db = drizzle(client, { schema });

  try {
    console.log("Seeding endurance benchmarks...");

    // Flag the endurance movements (idempotent).
    await db
      .update(schema.movements)
      .set({ isEnduranceBenchmark: true })
      .where(inArray(schema.movements.canonicalName, ENDURANCE_MOVEMENT_NAMES));

    const enduranceMovements = await db
      .select({
        id: schema.movements.id,
        canonicalName: schema.movements.canonicalName,
      })
      .from(schema.movements)
      .where(inArray(schema.movements.canonicalName, ENDURANCE_MOVEMENT_NAMES));

    if (enduranceMovements.length === 0) {
      console.log("  No endurance movements found — nothing to seed.");
      return;
    }
    console.log(`  Found ${enduranceMovements.length} endurance movement(s).`);

    let upserted = 0;
    for (const m of enduranceMovements) {
      // One transaction per movement so readers never see a half-built
      // benchmark (part inserted but movement row not yet attached).
      await db.transaction(async (tx) => {
        await ensureEnduranceBenchmark(tx, m);
      });
      console.log(`  OK: ${m.canonicalName}`);
      upserted += 1;
    }

    console.log(`Done! Upserted ${upserted} endurance benchmark(s).`);
  } finally {
    await client.end();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  run().catch((err) => {
    console.error("Seed failed:", err);
    process.exit(1);
  });
}
