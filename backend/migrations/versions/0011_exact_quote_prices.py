"""Exact prices and their currency, and which lots are only a snapshot.

Revision ID: 0011
Revises: 0010

- ``price_quotes.price`` and ``previous_close``: the unit price to eight decimal
  places. ``price_cents`` and ``previous_close_cents`` are still written, so the
  previous release keeps working.
- ``price_quotes.currency``: the currency both are in.
- ``lots.is_snapshot``: the lot records what was held on a day, not a purchase.

Nothing is backfilled: an existing row has no more than its cents, and readers
fall back to them, as they must for rows the previous release adds later.
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0011"
down_revision: Union[str, Sequence[str], None] = "0010"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

# Read by Alembic, not by this module.
__all__ = ["revision", "down_revision", "branch_labels", "depends_on", "upgrade", "downgrade"]


def upgrade() -> None:
    op.add_column("price_quotes", sa.Column("price", sa.Numeric(20, 8), nullable=True))
    op.add_column("price_quotes", sa.Column("previous_close", sa.Numeric(20, 8), nullable=True))
    op.add_column("price_quotes", sa.Column("currency", sa.String(length=3), nullable=True))
    op.add_column("lots", sa.Column("is_snapshot", sa.Boolean(), nullable=True))


def downgrade() -> None:
    op.drop_column("lots", "is_snapshot")
    op.drop_column("price_quotes", "currency")
    op.drop_column("price_quotes", "previous_close")
    op.drop_column("price_quotes", "price")
