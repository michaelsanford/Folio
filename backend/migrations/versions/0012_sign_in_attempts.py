"""Failed passphrase sign-ins, counted across instances.

Revision ID: 0012
Revises: 0011

- ``sign_in_attempts``: one short-lived row per failed attempt. Nothing reads
  it in the previous release, which keeps counting in memory only.
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0012"
down_revision: Union[str, Sequence[str], None] = "0011"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

# Read by Alembic, not by this module.
__all__ = ["revision", "down_revision", "branch_labels", "depends_on", "upgrade", "downgrade"]


def upgrade() -> None:
    op.create_table(
        "sign_in_attempts",
        sa.Column("client_key", sa.String(length=64), nullable=False),
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("attempted_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint("client_key", "id"),
    )


def downgrade() -> None:
    op.drop_table("sign_in_attempts")
