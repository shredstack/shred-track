"""Resolve a Postgres URL from the repo's .env.local / .env.prod files."""

from __future__ import annotations

import logging
from pathlib import Path

from dotenv import dotenv_values

logger = logging.getLogger(__name__)

REPO_ROOT = Path(__file__).resolve().parent.parent.parent


def resolve_db_url(env: str, explicit: str | None = None) -> str:
    """
    Return the DATABASE_URL for `env` ("local" → ../.env.local, "prod" → ../.env.prod),
    or `explicit` if given. Raises SystemExit with a helpful message if missing.
    """
    if explicit:
        return explicit

    env_path = REPO_ROOT / (".env.local" if env == "local" else ".env.prod")
    if not env_path.exists():
        raise SystemExit(f"{env_path.name} not found at {env_path}")

    url = dotenv_values(env_path).get("DATABASE_URL")
    if not url:
        raise SystemExit(f"No DATABASE_URL found in {env_path.name}")

    logger.info(f"Using DATABASE_URL from {env_path.name}")
    return url
