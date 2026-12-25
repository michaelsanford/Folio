"""Whole-vault export to a portable SQLite file, and import back.

An export holds every table with the app's own definitions, so it opens in any
SQLite tool. It is the backup format for teardown and for moving a household
between installs (Docker <-> AWS): the serverless database has no full
``pg_dump``. Exports are zstd-compressed (``.db.zst``).

Import loads an export into an empty database in bounded transactions, so it
works on the serverless database's 3,000-row transaction limit.
"""
from __future__ import annotations

import importlib
import tempfile
from datetime import datetime, timezone
from pathlib import Path

from alembic.runtime.migration import MigrationContext

# Reading the schema revision needs Alembic's implementation for the
# serverless database's dialect ("auroradsql"); app.core.migrations no longer
# loads it at import time, so register it here.
importlib.import_module("app.core.dsql_alembic")
from sqlalchemy import (
    Column,
    Integer,
    MetaData,
    String,
    Table,
    create_engine,
    func,
    inspect,
    select,
    update,
)
from sqlalchemy.orm import Session

from app.core.archive_store import compress_file, decompress_file
from app.core.database import Base
from app.services.archive.yearly import _copy

IMPORT_BATCH = 1000
TRANSFER_COLUMN = "transfer_transaction_id"
# Auth tokens, OAuth client registrations and sign-in attempts are ephemeral per environment and
# must never be carried inside portable financial vault backups.
_EXCLUDED_EXPORT_TABLES = frozenset({"oauth_clients", "oauth_auth_codes", "mcp_tokens", "sign_in_attempts"})


def _tables() -> list[Table]:
    return [t for t in Base.metadata.sorted_tables if t.name not in _EXCLUDED_EXPORT_TABLES]


def export_database(db: Session, dest: Path) -> dict[str, int]:
    """Write every table to ``dest`` (``.db.zst``); returns row counts."""
    info = Table(
        "export_info",
        MetaData(),
        Column("id", Integer, primary_key=True),
        Column("created_at", String(40)),
        Column("schema_revision", String(40)),
    )
    revision = MigrationContext.configure(db.connection()).get_current_revision()
    with tempfile.TemporaryDirectory(prefix="folio-export-") as tmp:
        plain = Path(tmp) / "folio.db"
        engine = create_engine(f"sqlite:///{plain}")
        try:
            with engine.connect() as conn:
                conn.exec_driver_sql("PRAGMA foreign_keys=OFF")
                conn.exec_driver_sql("PRAGMA journal_mode=DELETE")
                for table in _tables():
                    table.create(conn)
                info.create(conn)
                counts = {table.name: _copy(db, conn, table) for table in _tables()}
                conn.execute(
                    info.insert(),
                    {"id": 1, "created_at": datetime.now(timezone.utc).isoformat(), "schema_revision": revision},
                )
                conn.commit()
        finally:
            engine.dispose()
        compress_file(plain, Path(dest))
    return counts


def _drop_dead_links(source, table: Table, rows: list[dict]) -> None:
    """Clear optional references to rows the export doesn't have.

    The serverless database doesn't enforce foreign keys, so a closed year can
    still name a member or statement file that has since been deleted; a
    database that does enforce them would refuse the whole import.
    """
    for column in table.c:
        if column.name == TRANSFER_COLUMN or not column.nullable:
            continue
        for key in column.foreign_keys:
            known = set(source.execute(select(key.column)).scalars())
            for row in rows:
                if row.get(column.name) is not None and row[column.name] not in known:
                    row[column.name] = None


def import_database(db: Session, src: Path) -> dict[str, int]:
    """Load an export into an empty database; returns row counts."""
    for table in _tables():
        if db.execute(select(func.count()).select_from(table)).scalar():
            raise RuntimeError(
                f"Table {table.name} already has rows. Import only into an empty database "
                "(categories and rules seeded by a fresh install count too)."
            )
    counts: dict[str, int] = {}
    with tempfile.TemporaryDirectory(prefix="folio-import-") as tmp:
        plain = Path(tmp) / "folio.db"
        decompress_file(Path(src), plain)
        engine = create_engine(f"sqlite:///{plain}")
        try:
            with engine.connect() as source:
                links: list[tuple[str, str]] = []
                present = set(inspect(source).get_table_names())
                for table in _tables():
                    # An export from an earlier release lacks the tables and columns added since.
                    if table.name not in present:
                        counts[table.name] = 0
                        continue
                    exported = {c["name"] for c in inspect(source).get_columns(table.name)}
                    columns = [c for c in table.c if c.name in exported]
                    rows = [dict(r) for r in source.execute(select(*columns)).mappings()]
                    _drop_dead_links(source, table, rows)
                    if TRANSFER_COLUMN in table.c:
                        # Self-references go in after every row exists.
                        links = [(r["id"], r[TRANSFER_COLUMN]) for r in rows if r.get(TRANSFER_COLUMN)]
                        rows = [{**r, TRANSFER_COLUMN: None} for r in rows]
                    for i in range(0, len(rows), IMPORT_BATCH):
                        db.execute(table.insert(), rows[i : i + IMPORT_BATCH])
                        db.commit()
                    counts[table.name] = len(rows)
                    if links:
                        for i in range(0, len(links), IMPORT_BATCH):
                            for row_id, other in links[i : i + IMPORT_BATCH]:
                                db.execute(
                                    update(table).where(table.c.id == row_id).values({TRANSFER_COLUMN: other})
                                )
                            db.commit()
                        links = []
        finally:
            engine.dispose()
    return counts
