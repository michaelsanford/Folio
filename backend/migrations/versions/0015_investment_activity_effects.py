"""What an investment activity did to the account.

Revision ID: 0015
Revises: 0014

- ``investment_activities.reduces_holding``: this sale's units are taken out of
  the lots. NULL (every earlier row): a record only.
- ``lots.activity_id``: the activity that made the lot; the lot goes with it.
  No foreign key.

Both optional; the previous release never reads them.
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0015"
down_revision: Union[str, Sequence[str], None] = "0014"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

# Read by Alembic, not by this module.
__all__ = ["revision", "down_revision", "branch_labels", "depends_on", "upgrade", "downgrade"]


def upgrade() -> None:
    op.add_column("investment_activities", sa.Column("reduces_holding", sa.Boolean(), nullable=True))
    op.add_column("lots", sa.Column("activity_id", sa.String(length=36), nullable=True))


def downgrade() -> None:
    op.drop_column("lots", "activity_id")
    op.drop_column("investment_activities", "reduces_holding")
