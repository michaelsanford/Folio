"""Building blocks for data steps in Alembic revisions.

Schema operations (``op.create_table``, ``op.add_column``, ...) are resumable
as they are; see core/dsql_alembic.py. These cover the rest.
"""
from alembic import op
from sqlalchemy import text

# Well under the serverless database's 3,000-rows-per-transaction limit.
BATCH_SIZE = 1000


def execute_in_batches(sql: str, batch_size: int = BATCH_SIZE) -> int:
    """Repeat an UPDATE or DELETE until it changes no row; returns rows changed.

    The statement must limit itself with ``LIMIT :batch`` and select only rows
    that still need the change, or it never ends::

        UPDATE t SET b = a WHERE id IN (
            SELECT id FROM t WHERE b IS NULL AND a IS NOT NULL LIMIT :batch)

    On the serverless database each batch commits on its own, so a rerun
    continues where the last one stopped.
    """
    statement = text(sql)
    total = 0
    while changed := op.get_context().impl._exec(statement, params={"batch": batch_size}).rowcount:
        total += changed
    return total


def column_exists(table: str, column: str) -> bool:
    """Whether a column is still there, for data steps that read one dropped later in the revision."""
    found = op.get_context().impl._exec(
        text(
            "SELECT 1 FROM pg_attribute a "
            "JOIN pg_class c ON c.oid = a.attrelid "
            "JOIN pg_namespace n ON n.oid = c.relnamespace "
            "WHERE n.nspname = 'public' AND c.relname = :table AND a.attname = :column AND NOT a.attisdropped"
        ),
        params={"table": table, "column": column},
    )
    return found.first() is not None
