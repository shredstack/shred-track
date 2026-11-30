#!/usr/bin/env python3
"""
Back up / restore the raw HYROX scraped data (events, results, splits).

The raw data is ~500 MB in Postgres, so it lives only in the local dev DB, not
prod. This script moves it around as gzipped CSVs (~tens of MB on disk) that
survive `supabase db reset`.

Usage:
    cd scripts

    # Snapshot raw data from prod (do this BEFORE the truncate migration deploys)
    uv run hyrox_raw_data.py backup --env prod

    # Snapshot your local raw data
    uv run hyrox_raw_data.py backup --env local

    # Load a snapshot into the local DB (replaces local raw + derived data),
    # then recompute the derived insight tables
    uv run hyrox_raw_data.py restore data/hyrox_raw_prod_20261130_120000
"""

from __future__ import annotations

import gzip
import json
import logging
from datetime import datetime
from pathlib import Path

import click
import psycopg
from psycopg import sql

from hyrox_scraper.env import resolve_db_url

logger = logging.getLogger("hyrox_raw_data")

# Parent → child order (FKs: results → events, splits → results)
TABLES = ["hyrox_public_events", "hyrox_public_results", "hyrox_public_splits"]
DATA_DIR = Path(__file__).parent / "data"


def _connect(url: str) -> psycopg.Connection:
    return psycopg.connect(url, prepare_threshold=None)


@click.group()
def cli():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s: %(message)s",
                        datefmt="%H:%M:%S")


@cli.command()
@click.option("--env", "env", required=True, type=click.Choice(["local", "prod"]))
@click.option("--db-url", default=None, help="Explicit Postgres URL (overrides --env)")
@click.option("--out", "out_dir", default=None, type=click.Path(file_okay=False),
              help="Output directory (default: scripts/data/hyrox_raw_<env>_<timestamp>)")
def backup(env: str, db_url: str | None, out_dir: str | None):
    """Dump raw events/results/splits to gzipped CSVs."""
    url = resolve_db_url(env, db_url)
    out = Path(out_dir) if out_dir else DATA_DIR / (
        f"hyrox_raw_{env}_{datetime.now().strftime('%Y%m%d_%H%M%S')}"
    )
    if out.exists():
        raise click.UsageError(f"{out} already exists")
    # Write into <out>.partial and rename at the end, so an interrupted dump
    # never looks like a complete backup.
    partial = out.with_name(out.name + ".partial")
    if partial.exists():
        raise click.UsageError(
            f"{partial} is left over from an interrupted backup — delete it and re-run"
        )
    partial.mkdir(parents=True)

    counts: dict[str, int] = {}
    with _connect(url) as conn:
        # One snapshot across all three tables so FKs line up.
        conn.isolation_level = psycopg.IsolationLevel.REPEATABLE_READ
        with conn.cursor() as cur:
            # Supabase sets a server-wide statement_timeout (2 min in prod);
            # COPYing ~1.6M split rows over the network takes longer.
            # SET LOCAL scopes this to the backup's own transaction.
            cur.execute("SET LOCAL statement_timeout = 0")
            for table in TABLES:
                cur.execute(sql.SQL("SELECT count(*) FROM {}").format(sql.Identifier(table)))
                counts[table] = cur.fetchone()[0]
                path = partial / f"{table}.csv.gz"
                logger.info(f"Dumping {table} ({counts[table]:,} rows) → {path}")
                copy_sql = sql.SQL("COPY (SELECT * FROM {}) TO STDOUT (FORMAT csv, HEADER)").format(
                    sql.Identifier(table)
                )
                with gzip.open(path, "wb") as f, cur.copy(copy_sql) as copy:
                    for chunk in copy:
                        f.write(chunk)

    if counts["hyrox_public_results"] == 0:
        logger.warning("Source has 0 results — this snapshot is empty.")

    (partial / "manifest.json").write_text(json.dumps(
        {"source_env": env, "created_at": datetime.now().isoformat(), "row_counts": counts},
        indent=2,
    ))
    partial.rename(out)
    size_mb = sum(p.stat().st_size for p in out.iterdir()) / 1e6
    logger.info(f"Backup complete: {out} ({size_mb:.1f} MB)")


@cli.command()
@click.argument("snapshot_dir", type=click.Path(exists=True, file_okay=False))
@click.option("--db-url", default=None,
              help="Explicit Postgres URL (default: DATABASE_URL from ../.env.local)")
@click.option("--yes", is_flag=True, help="Skip the confirmation prompt")
def restore(snapshot_dir: str, db_url: str | None, yes: bool):
    """Replace the LOCAL DB's raw HYROX data with a snapshot, then refresh insights."""
    url = resolve_db_url("local", db_url)
    snap = Path(snapshot_dir)
    manifest = json.loads((snap / "manifest.json").read_text())
    expected = manifest["row_counts"]

    if not yes:
        click.confirm(
            f"Replace local HYROX public data with {snap.name} "
            f"({expected['hyrox_public_results']:,} results)?",
            abort=True,
        )

    with _connect(url) as conn, conn.cursor() as cur:
        # Clear raw + derived tables (derived ones FK → events).
        cur.execute(
            "TRUNCATE hyrox_public_splits, hyrox_public_results, user_public_race_claims, "
            "hyrox_public_division_aggregates, hyrox_public_event_cohort_aggregates, "
            "hyrox_public_finish_quantiles, hyrox_public_events"
        )
        for table in TABLES:
            path = snap / f"{table}.csv.gz"
            with gzip.open(path, "rb") as f:
                header = f.readline().decode().strip()
                cols = sql.SQL(", ").join(sql.Identifier(c) for c in header.split(","))
                copy_sql = sql.SQL("COPY {} ({}) FROM STDIN (FORMAT csv)").format(
                    sql.Identifier(table), cols
                )
                logger.info(f"Loading {table}...")
                with cur.copy(copy_sql) as copy:
                    while chunk := f.read(1 << 20):
                        copy.write(chunk)

            cur.execute(sql.SQL("SELECT count(*) FROM {}").format(sql.Identifier(table)))
            got = cur.fetchone()[0]
            if got != expected[table]:
                raise SystemExit(f"{table}: loaded {got:,} rows, manifest says {expected[table]:,}")

        if expected["hyrox_public_results"] > 0:
            logger.info("Recomputing derived insight tables...")
            cur.execute("SELECT refresh_hyrox_public_insights()")
        conn.commit()

    logger.info("Restore complete.")


if __name__ == "__main__":
    cli()
