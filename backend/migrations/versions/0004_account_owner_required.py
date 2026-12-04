"""Every account has an owner.

Revision ID: 0004
Revises: 0003

An account with no owner was shown as "Shared": everyone's. It now belongs to
every current household member instead, so joint accounts list their people
by name. From here on the API keeps at least one owner on every account
(api/accounts.py), imports default to the importer, and a member cannot be
removed while they are an account's only owner. A household with no members
yet has nobody to assign, so its accounts are left alone.

The downgrade does nothing: the owners added here cannot be told apart from
ones chosen by hand.
"""
from typing import Sequence, Union

from alembic import op

revision: str = "0004"
down_revision: Union[str, Sequence[str], None] = "0003"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

# Read by Alembic, not by this module.
__all__ = ["revision", "down_revision", "branch_labels", "depends_on", "upgrade", "downgrade"]


def upgrade() -> None:
    op.execute(
        "INSERT INTO account_owners (account_id, member_id) "
        "SELECT a.id, m.id FROM accounts a CROSS JOIN household_members m "
        "WHERE NOT EXISTS (SELECT 1 FROM account_owners o WHERE o.account_id = a.id)"
    )


def downgrade() -> None:
    pass
