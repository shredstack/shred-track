#!/usr/bin/env python3
"""
Publish HYROX Field Insights from the local DB to another DB (normally prod).

The raw scraped data (hyrox_public_results / hyrox_public_splits) only lives in
the local database. Production only gets the small derived tables the app
reads:

    hyrox_public_events                     (upserted by external_id)
    hyrox_public_division_aggregates        (replaced)
    hyrox_public_event_cohort_aggregates    (replaced)
    hyrox_public_finish_quantiles           (replaced)

Event UUIDs can differ between local and prod, so rows are matched by
hyrox_public_events.external_id and re-keyed to the target's event ids.
All target writes happen in one transaction.

Usage:
    cd scripts
    uv run publish_insights.py --env prod
    uv run publish_insights.py --env prod --dry-run
    uv run publish_insights.py --env prod --no-refresh   # skip local recompute
"""

from __future__ import annotations

import logging

import click
import psycopg
from psycopg.rows import dict_row

from hyrox_scraper.env import resolve_db_url

logger = logging.getLogger("publish_insights")

EVENT_COLS = [
    "external_id", "name", "city", "country", "region",
    "event_date", "season", "source_url", "scraped_at",
]
AGG_COLS = [
    "division_key", "event_id", "segment_type", "segment_label", "n",
    "mean_seconds", "median_seconds", "p10", "p25", "p75", "p90", "stddev_seconds",
]
COHORT_COLS = [
    "division_key", "event_id", "cohort", "segment_type", "segment_label",
    "n", "mean_seconds",
]
QUANTILE_COLS = ["division_key", "quantile", "finish_time_seconds", "n"]


def _connect(url: str) -> psycopg.Connection:
    # prepare_threshold=None: safe through Supabase's transaction pooler.
    return psycopg.connect(url, row_factory=dict_row, prepare_threshold=None)


def read_source(source_url: str, refresh: bool) -> dict[str, list[dict]]:
    with _connect(source_url) as conn, conn.cursor() as cur:
        if refresh:
            logger.info("Recomputing derived tables in source DB...")
            cur.execute("SELECT refresh_hyrox_public_insights()")
            conn.commit()

        cur.execute(f"SELECT {', '.join(EVENT_COLS)} FROM hyrox_public_events")
        events = cur.fetchall()

        # Replace event_id with the event's external_id so it can be re-keyed.
        agg_select = ", ".join(
            "e.external_id AS event_id" if c == "event_id" else f"a.{c}" for c in AGG_COLS
        )
        cur.execute(
            f"SELECT {agg_select} FROM hyrox_public_division_aggregates a "
            "LEFT JOIN hyrox_public_events e ON e.id = a.event_id"
        )
        aggregates = cur.fetchall()

        cohort_select = ", ".join(
            "e.external_id AS event_id" if c == "event_id" else f"c.{c}" for c in COHORT_COLS
        )
        cur.execute(
            f"SELECT {cohort_select} FROM hyrox_public_event_cohort_aggregates c "
            "JOIN hyrox_public_events e ON e.id = c.event_id"
        )
        cohorts = cur.fetchall()

        cur.execute(f"SELECT {', '.join(QUANTILE_COLS)} FROM hyrox_public_finish_quantiles")
        quantiles = cur.fetchall()

    return {
        "events": events,
        "aggregates": aggregates,
        "cohorts": cohorts,
        "quantiles": quantiles,
    }


def _insert_many(cur: psycopg.Cursor, table: str, cols: list[str], rows: list[dict]) -> None:
    if not rows:
        return
    placeholders = ", ".join(f"%({c})s" for c in cols)
    cur.executemany(
        f"INSERT INTO {table} ({', '.join(cols)}) VALUES ({placeholders})",
        rows,
    )


def write_target(target_url: str, data: dict[str, list[dict]]) -> None:
    with _connect(target_url) as conn, conn.cursor() as cur:
        # 1. Upsert events, then map external_id → target event uuid
        update_cols = [c for c in EVENT_COLS if c != "external_id"]
        cur.executemany(
            f"""
            INSERT INTO hyrox_public_events (id, {', '.join(EVENT_COLS)})
            VALUES (gen_random_uuid(), {', '.join(f'%({c})s' for c in EVENT_COLS)})
            ON CONFLICT (external_id) DO UPDATE SET
              {', '.join(f'{c} = EXCLUDED.{c}' for c in update_cols)},
              updated_at = NOW()
            """,
            data["events"],
        )
        cur.execute("SELECT id, external_id FROM hyrox_public_events")
        id_by_ext = {r["external_id"]: r["id"] for r in cur.fetchall()}

        def rekey(rows: list[dict]) -> list[dict]:
            out = []
            for r in rows:
                ext = r["event_id"]
                out.append({**r, "event_id": id_by_ext[ext] if ext is not None else None})
            return out

        # 2. Replace derived tables
        cur.execute("DELETE FROM hyrox_public_division_aggregates")
        cur.execute("DELETE FROM hyrox_public_event_cohort_aggregates")
        cur.execute("DELETE FROM hyrox_public_finish_quantiles")
        _insert_many(cur, "hyrox_public_division_aggregates", AGG_COLS, rekey(data["aggregates"]))
        _insert_many(cur, "hyrox_public_event_cohort_aggregates", COHORT_COLS, rekey(data["cohorts"]))
        _insert_many(cur, "hyrox_public_finish_quantiles", QUANTILE_COLS, data["quantiles"])

        conn.commit()


@click.command()
@click.option("--env", "target_env", required=True, type=click.Choice(["local", "prod"]),
              help="Target environment to publish to (reads ../.env.<env>)")
@click.option("--target-db-url", default=None, help="Explicit target Postgres URL (overrides --env)")
@click.option("--source-db-url", default=None,
              help="Explicit source Postgres URL (default: DATABASE_URL from ../.env.local)")
@click.option("--refresh/--no-refresh", default=True,
              help="Recompute derived tables in the source DB before publishing")
@click.option("--dry-run", is_flag=True, help="Read + summarize, don't write to the target")
def main(target_env: str, target_db_url: str | None, source_db_url: str | None,
         refresh: bool, dry_run: bool):
    """Publish derived HYROX insight tables from the local DB to the target DB."""
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s: %(message)s",
                        datefmt="%H:%M:%S")

    source_url = resolve_db_url("local", source_db_url)
    target_url = resolve_db_url(target_env, target_db_url)
    if source_url == target_url:
        raise click.UsageError("Source and target are the same database — nothing to publish.")

    data = read_source(source_url, refresh)
    for name, rows in data.items():
        logger.info(f"  {name}: {len(rows)} rows")

    if not data["aggregates"] or not data["quantiles"]:
        raise SystemExit(
            "Source has no derived insight data. Restore or scrape raw data locally first "
            "(see scripts/README.md)."
        )

    if dry_run:
        logger.info("[DRY RUN] Not writing to target.")
        return

    write_target(target_url, data)
    logger.info(f"Published insights to {'--target-db-url' if target_db_url else target_env}.")


if __name__ == "__main__":
    main()
