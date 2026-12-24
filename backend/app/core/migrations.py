import logging
import sys
from pathlib import Path

from sqlalchemy import text
from sqlalchemy.exc import ProgrammingError

from app.core.config import settings

# Alembic is only imported when the database is not already at head: importing
# it costs a noticeable part of a cold start. The head revision is recorded here
# so the common case needs a single query; tests/test_a_migrations.py fails when
# a new migration is added without bumping it.
HEAD_REVISION = "0010"

logger = logging.getLogger("folio.migrations")

# env.py imports this module to get the serverless dialect registered; Alembic
# is necessarily loaded then. Elsewhere the registration happens on demand.
if "alembic" in sys.modules:
    from app.core import dsql_alembic  # noqa: F401


ALEMBIC_INI = Path(__file__).resolve().parent.parent.parent / "alembic.ini"


class SchemaOutOfDateError(RuntimeError):
    """The database is behind this build and this process may not migrate it."""


def alembic_config(url: str | None = None):
    from alembic.config import Config

    from app.core import dsql_alembic  # noqa: F401 - registers the serverless dialect

    cfg = Config(str(ALEMBIC_INI))
    cfg.set_main_option("script_location", str(ALEMBIC_INI.parent / "migrations"))
    if url:
        cfg.attributes["url"] = url
    # env.py must not run fileConfig() here: it would replace the application's
    # JSON log handler and (by default) disable every existing logger.
    cfg.attributes["configure_logger"] = False
    return cfg


def current_revision(engine=None) -> str | None:
    """The revision recorded in alembic_version, or None for an empty database."""
    if engine is None:
        from app.core.database import engine
    with engine.connect() as connection:
        try:
            return connection.execute(text("SELECT version_num FROM alembic_version")).scalar()
        except ProgrammingError:
            return None  # no alembic_version table yet: an empty database


def run_migrations(engine=None, url: str | None = None) -> bool:
    """Bring the database to head where allowed. Returns True when an upgrade ran."""
    current = current_revision(engine)
    if current == HEAD_REVISION:
        logger.info(f"Database schema already at head ({HEAD_REVISION}).")
        return False

    from alembic import command
    from alembic.script import ScriptDirectory

    cfg = alembic_config(url)
    script = ScriptDirectory.from_config(cfg)
    head = script.get_current_head()
    if current == head:
        logger.info(f"Database schema already at head ({head}).")
        return False

    if current is not None:
        try:
            known = script.get_revision(current) is not None
        except Exception:
            known = False
        if not known:
            # A newer deployment migrated the database past this code.
            # Downgrading is never safe; serve it and let the old code retire.
            logger.warning(
                f"Database revision {current} is unknown to this build (head {head}); "
                "skipping migrations."
            )
            return False

    if settings.is_dsql:
        raise SchemaOutOfDateError(
            f"Database schema is at {current or 'empty'}, this build needs {head}. "
            "Run the deploy step (python -m app.cli migrate) before serving traffic."
        )

    command.upgrade(cfg, "head")
    logger.info(f"Database schema migrated from {current or 'empty'} to {head}.")
    return True
