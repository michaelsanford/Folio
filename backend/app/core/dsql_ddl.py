"""Running schema changes on the serverless database.

Two things differ from Postgres there. Every schema change is its own
transaction and may lose a race with any other catalog change (SQLSTATE 40001,
OC001), so each statement is committed and retried on its own. And indexes are
built in the background: CREATE INDEX returns at once, the index stays invalid
until its job finishes, and a job that fails leaves an invalid index behind.
"""
from __future__ import annotations

import logging
import random
import re
import time
from collections.abc import Callable
from typing import Any

from sqlalchemy import Index, text
from sqlalchemy.engine import Connection
from sqlalchemy.schema import DropIndex

from app.core.db_retry import is_write_conflict

logger = logging.getLogger("folio.migrations")

MAX_ATTEMPTS = 8
RETRY_BASE_SECONDS = 0.2
RETRY_MAX_SECONDS = 5.0

INDEX_TIMEOUT_SECONDS = 15 * 60
INDEX_POLL_SECONDS = 2.0
# How long an index may be invalid with no job listed before it counts as
# failed (finished jobs are only listed for about 30 minutes).
MISSING_JOB_GRACE_SECONDS = 30.0


class IndexBuildError(RuntimeError):
    """An index is not usable: its build failed, or did not finish in time."""


def run_alone(connection: Connection, execute: Callable[[], Any]) -> Any:
    """Run ``execute()`` as a transaction of its own, retrying a lost race.

    Commits on the DBAPI connection because Alembic holds SQLAlchemy's
    transaction open around a whole revision.
    """
    dbapi_connection = connection.connection.dbapi_connection
    attempt = 1
    while True:
        try:
            result = execute()
            dbapi_connection.commit()
            return result
        except Exception as exc:
            if not is_write_conflict(exc):
                raise
            dbapi_connection.rollback()
            if attempt >= MAX_ATTEMPTS:
                raise
            delay = min(RETRY_BASE_SECONDS * 2 ** (attempt - 1), RETRY_MAX_SECONDS)
            attempt += 1
            logger.info("Schema step conflicted with another change; retrying (attempt %d)", attempt)
            time.sleep(delay * (0.5 + random.random()))  # noqa: S311 - jitter


_INVALID_INDEXES = text(
    """
    SELECT CAST(c.oid AS bigint) AS oid, c.relname AS name, pg_get_indexdef(c.oid) AS definition
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND NOT i.indisvalid
    ORDER BY c.relname
    """
)
_INDEX_JOBS = text(
    """
    SELECT CAST(object_id AS bigint) AS oid, status, details
    FROM sys.jobs WHERE job_type = 'INDEX_BUILD' ORDER BY start_time
    """
)


def _invalid_indexes(connection: Connection) -> list[tuple[Any, Any]]:
    """Every invalid index with its latest build job (None when not listed)."""
    invalid = run_alone(connection, lambda: connection.execute(_INVALID_INDEXES).all())
    if not invalid:
        return []
    jobs = {job.oid: job for job in run_alone(connection, lambda: connection.execute(_INDEX_JOBS).all())}
    return [(index, jobs.get(index.oid)) for index in invalid]


def drop_failed_index(connection: Connection, name: str) -> None:
    """Drop what a failed build left under ``name``, so it can be built again.

    CREATE INDEX IF NOT EXISTS would keep the broken one. An index whose build
    is still running is left to finish.
    """
    drop = DropIndex(Index(name), if_exists=True)
    for index, job in _invalid_indexes(connection):
        if index.name == name and (job is None or job.status == "failed"):
            logger.info("Index %s was left invalid by an earlier run; building it again", name)
            run_alone(connection, lambda: connection.execute(drop))


def wait_for_indexes(connection: Connection, timeout: float | None = None) -> None:
    """Wait until every index is built; raise IndexBuildError if one is not usable.

    Polls the catalog rather than calling sys.wait_for_job: it needs no job
    ids, so it also covers builds started by an interrupted run.
    """
    timeout = INDEX_TIMEOUT_SECONDS if timeout is None else timeout
    started = time.monotonic()
    announced = False
    while invalid := _invalid_indexes(connection):
        elapsed = time.monotonic() - started
        failed = [
            (index, job)
            for index, job in invalid
            if (job.status == "failed" if job else elapsed >= MISSING_JOB_GRACE_SECONDS)
        ]
        if failed:
            raise IndexBuildError(_failure_message(failed))
        if elapsed >= timeout:
            names = ", ".join(index.name for index, _ in invalid)
            raise IndexBuildError(
                f"Still building after {timeout / 60:.0f} minutes: {names}. "
                "The build continues in the database; run the same command again to pick up from here."
            )
        if not announced:
            logger.info("Waiting for %d index build(s) to finish...", len(invalid))
            announced = True
        time.sleep(INDEX_POLL_SECONDS)


def _failure_message(failed: list[tuple[Any, Any]]) -> str:
    lines = ["These database indexes could not be built:"]
    for index, job in failed:
        create = re.sub(r"\bINDEX ", "INDEX ASYNC ", index.definition, count=1)
        create = re.sub(r" USING \w+", "", create, count=1)
        lines.append(f"  {index.name}: {(job.details if job else None) or 'no reason recorded'}")
        lines.append(f"    DROP INDEX public.{index.name};")
        lines.append(f"    {create};")
    lines.append(
        "If the reason is a duplicate key, remove the duplicate rows first. Then run the same command again: "
        "an index that belongs to an unfinished migration is dropped and rebuilt for you. If the index is "
        "still listed, run the statements above one at a time as the database's admin role."
    )
    return "\n".join(lines)
