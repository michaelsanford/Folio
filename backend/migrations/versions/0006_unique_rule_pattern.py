"""One categorization rule per pattern.

Revision ID: 0006
Revises: 0005

- Duplicate rules (same ``pattern`` and ``pattern_type``) are removed first.
  One rule per key is kept: an active one over an inactive one, then the
  lowest ``priority`` value, then the oldest (``created_at``, then ``id``).
- ``uq_categorization_rules_pattern``: a unique index on
  (``pattern``, ``pattern_type``), so two requests learning the same payee at
  once cannot both add a rule.

On the serverless database the duplicates are deleted in batches, each its own
transaction (it refuses a transaction that changes more than 3,000 rows, and
DDL in a transaction that changed rows), and the index is built
asynchronously.

The downgrade drops the index. Deleted duplicates are not restored.
"""
from typing import Sequence, Union

from alembic import op
from sqlalchemy import text

revision: str = "0006"
down_revision: Union[str, Sequence[str], None] = "0005"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

# Read by Alembic, not by this module.
__all__ = ["revision", "down_revision", "branch_labels", "depends_on", "upgrade", "downgrade"]

INDEX = "uq_categorization_rules_pattern"

# Well under the serverless database's 3,000-rows-per-transaction limit.
BATCH = 1000

_DELETE_DUPLICATES = text(
    """
    DELETE FROM categorization_rules
    WHERE id IN (
        SELECT id FROM (
            SELECT id, row_number() OVER (
                PARTITION BY pattern, pattern_type
                ORDER BY is_active DESC, priority ASC, created_at ASC, id ASC
            ) AS rank
            FROM categorization_rules
        ) ranked
        WHERE rank > 1
        LIMIT :batch
    )
    """
)


def _commit_on_serverless() -> None:
    """The serverless database commits each batch on its own (Postgres keeps
    the whole revision in one transaction)."""
    bind = op.get_bind()
    if bind.dialect.name == "auroradsql":
        bind.connection.dbapi_connection.commit()


def upgrade() -> None:
    bind = op.get_bind()
    while True:
        deleted = bind.execute(_DELETE_DUPLICATES, {"batch": BATCH}).rowcount
        _commit_on_serverless()
        if not deleted:
            break
    op.create_index(INDEX, "categorization_rules", ["pattern", "pattern_type"], unique=True)


def downgrade() -> None:
    op.drop_index(INDEX, table_name="categorization_rules")
