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
from dataclasses import dataclass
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
    and_,
    create_engine,
    false,
    func,
    inspect,
    or_,
    select,
    update,
)
from sqlalchemy.orm import Session

from app.core.archive_store import compress_file, decompress_file
from app.core.database import Base
from app.core.visibility import unrestricted
from app.models.contribution_room import ContributionRoom
from app.models.statement_file import StatementFile
from app.models.user_preference import UserPreference
from app.services.archive.yearly import _copy

IMPORT_BATCH = 1000
TRANSFER_COLUMN = "transfer_transaction_id"
# Auth tokens, OAuth client registrations and sign-in attempts are ephemeral per environment and
# must never be carried inside portable financial vault backups.
_EXCLUDED_EXPORT_TABLES = frozenset({"oauth_clients", "oauth_auth_codes", "mcp_tokens", "sign_in_attempts"})


def _tables() -> list[Table]:
    return [t for t in Base.metadata.sorted_tables if t.name not in _EXCLUDED_EXPORT_TABLES]


@dataclass(frozen=True)
class ExportFor:
    """The sign-in an export is made for, when it isn't the operator's."""

    user_key: str
    member_id: str | None


def _others_left_out(person: ExportFor) -> dict[str, object]:
    """Conditions keeping what is private to other people out, by table."""
    room = ContributionRoom.__table__.c
    statement = StatementFile.__table__.c
    own_room = (
        and_(room.member_id == person.member_id, room.created_by == person.user_key)
        if person.member_id
        else false()
    )
    return {
        ContributionRoom.__tablename__: own_room,
        UserPreference.__tablename__: UserPreference.__table__.c.user_key == person.user_key,
        # A file tied to no account is its uploader's alone (core/visibility.py).
        StatementFile.__tablename__: or_(statement.account_id.is_not(None), statement.created_by == person.user_key),
    }


def export_database(db: Session, dest: Path, private_to: ExportFor | None = None) -> dict[str, int]:
    """Write every table to ``dest`` (``.db.zst``); returns row counts.

    With ``private_to`` the file leaves out what is private to other people.
    Accounts aren't filtered: the caller must first make sure that person can
    see every one of them.
    """
    only = _others_left_out(private_to) if private_to else {}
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
                # What is left out is decided here alone, never by the request's filter.
                with unrestricted():
                    counts = {table.name: _copy(db, conn, table, only.get(table.name)) for table in _tables()}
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
