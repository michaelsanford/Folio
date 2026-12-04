"""Flat categories, each with a colour and an icon from the design system.

Revision ID: 0003
Revises: 0002

- ``categories.parent_id`` is dropped: categories are flat. Former parents stay
  as ordinary categories; nothing is deleted.
- Every existing category is reset to the default style, ``slate`` and
  ``receipt-text``; the household picks a colour and icon per category.
  ``color`` now holds a colour name (core/category_style.py), not a hex value.

The downgrade restores an empty ``parent_id`` column. It cannot bring back the
old hierarchy or hex colours.
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0003"
down_revision: Union[str, Sequence[str], None] = "0002"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

# Read by Alembic, not by this module.
__all__ = ["revision", "down_revision", "branch_labels", "depends_on", "upgrade", "downgrade"]


def _commit_data_on_serverless() -> None:
    """The serverless database refuses DDL in a transaction that changed rows:
    commit the data step before the next schema change (Postgres keeps the
    whole revision in one transaction)."""
    bind = op.get_bind()
    if bind.dialect.name == "auroradsql":
        bind.connection.dbapi_connection.commit()


def upgrade() -> None:
    op.execute("UPDATE categories SET color = 'slate', icon = 'receipt-text'")
    _commit_data_on_serverless()
    op.drop_column("categories", "parent_id")


def downgrade() -> None:
    op.add_column("categories", sa.Column("parent_id", sa.String(length=36), nullable=True))
    op.create_foreign_key(
        "categories_parent_id_fkey", "categories", "categories", ["parent_id"], ["id"], ondelete="SET NULL"
    )
