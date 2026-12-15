"""Alembic's Postgres operations for the serverless database's dialect.

Kept apart from app.core.migrations so that importing the app does not import
Alembic. Importing this module registers the implementation for the
"auroradsql" dialect name, for both migrations (env.py) and revision lookups.
"""
from alembic.ddl.postgresql import PostgresqlImpl


class AuroraDSQLImpl(PostgresqlImpl):
    """DDL is not transactional there: the dialect commits after every statement."""

    __dialect__ = "auroradsql"
    transactional_ddl = False
