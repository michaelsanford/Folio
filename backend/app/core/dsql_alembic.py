"""Alembic's Postgres operations for the serverless database's dialect.

Kept apart from app.core.migrations so that importing the app does not import
Alembic. Importing this module registers the implementation for the
"auroradsql" dialect name, for both migrations (env.py) and revision lookups.
"""
from alembic.ddl.base import AddColumn, DropColumn
from alembic.ddl.postgresql import PostgresqlImpl
from sqlalchemy.schema import CreateIndex, CreateTable, DropIndex, DropTable

from app.core.dsql_ddl import drop_failed_index, run_alone, wait_for_indexes


class AuroraDSQLImpl(PostgresqlImpl):
    """Makes every revision resumable where schema changes are not transactional.

    A revision that stops half way leaves its first statements applied and its
    revision number unrecorded, so the next run repeats it from the top:

    - each statement commits on its own and is retried after a conflict;
    - creating what exists, or dropping what is gone, is skipped;
    - the revision is recorded only once its indexes are built.

    Statements must go through ``op`` (or migration_steps) to get this;
    ``op.get_bind().execute()`` bypasses it. Data steps must be written so that
    repeating them changes nothing (see migrations/script.py.mako).
    """

    __dialect__ = "auroradsql"
    transactional_ddl = False

    def _exec(self, construct, *args, **kwargs):
        if isinstance(construct, (CreateTable, CreateIndex, AddColumn)):
            construct.if_not_exists = True
        elif isinstance(construct, (DropTable, DropIndex, DropColumn)):
            construct.if_exists = True

        execute = super()._exec
        if self.as_sql:
            return execute(construct, *args, **kwargs)
        if isinstance(construct, CreateIndex):
            drop_failed_index(self.connection, construct.element.name)
        elif getattr(getattr(construct, "table", None), "name", None) == "alembic_version":
            wait_for_indexes(self.connection)
        return run_alone(self.connection, lambda: execute(construct, *args, **kwargs))
