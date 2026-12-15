"""Ledger indexes.

Revision ID: 0009
Revises: 0008

- ``ix_transactions_assigned_member_id``: member filters and the
  ``ON DELETE SET NULL`` foreign key both look transactions up by member.
- ``ix_transactions_account_import_hash`` is dropped: the unique index
  ``uq_transactions_account_import_hash`` has the same columns and serves every
  lookup it did.
- ``ix_account_balance_snapshots_as_of_date`` is dropped: the composite
  ``ix_snapshots_date_account`` leads with ``as_of_date``.

One DDL statement each (the serverless database allows one per transaction and
builds indexes asynchronously). The downgrade restores the dropped indexes and
drops the new one.
"""
from typing import Sequence, Union

from alembic import op

revision: str = "0009"
down_revision: Union[str, Sequence[str], None] = "0008"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

# Read by Alembic, not by this module.
__all__ = ["revision", "down_revision", "branch_labels", "depends_on", "upgrade", "downgrade"]


def upgrade() -> None:
    op.create_index(
        op.f("ix_transactions_assigned_member_id"), "transactions", ["assigned_member_id"], unique=False
    )
    op.drop_index("ix_transactions_account_import_hash", table_name="transactions")
    op.drop_index(op.f("ix_account_balance_snapshots_as_of_date"), table_name="account_balance_snapshots")


def downgrade() -> None:
    op.create_index(
        op.f("ix_account_balance_snapshots_as_of_date"), "account_balance_snapshots", ["as_of_date"], unique=False
    )
    op.create_index(
        "ix_transactions_account_import_hash", "transactions", ["account_id", "import_hash"], unique=False
    )
    op.drop_index(op.f("ix_transactions_assigned_member_id"), table_name="transactions")
