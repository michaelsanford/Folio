"""An account balance the person enters survives imports.

Revision ID: 0007
Revises: 0006

- ``accounts.balance_anchor_cents`` and ``accounts.balance_anchor_date``: the
  balance entered for the end of a day, in ledger sign (liabilities negated).
  The balance is the anchor plus every transaction dated after that day.
  Both are nullable; NULL means no anchor (the balance is the sum of all
  transactions, as before).

Backfill, so balances already entered keep working:
- a term loan takes its latest term's balance checkpoint, and its balance is
  recomputed from it (imported payments had been overwriting it);
- any other account with a balance and no transactions is anchored at that
  balance as of today, so the first import adds to it instead of replacing it.

Households have a handful of accounts, far under the serverless database's
3,000-rows-per-transaction limit. Each DDL statement is its own transaction
there, and the data step commits before the next one.

The downgrade drops both columns.
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy import text

revision: str = "0007"
down_revision: Union[str, Sequence[str], None] = "0006"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

# Read by Alembic, not by this module.
__all__ = ["revision", "down_revision", "branch_labels", "depends_on", "upgrade", "downgrade"]

# Mirrors app.models.account.LIABILITY_TYPES at this revision.
_LIABILITIES = (
    "'CREDIT_CARD', 'LINE_OF_CREDIT', 'MORTGAGE', 'VEHICLE_LOAN', "
    "'STUDENT_LOAN', 'PERSONAL_LOAN', 'OTHER_LIABILITY'"
)
_TERM_LOANS = "'MORTGAGE', 'VEHICLE_LOAN', 'STUDENT_LOAN', 'PERSONAL_LOAN'"

# The latest term of each term loan (terms are ordered by start date).
_LATEST_TERM = """
    SELECT lt.{col} FROM loan_terms lt
    WHERE lt.account_id = accounts.id
    ORDER BY lt.start_date DESC, lt.created_at DESC
    LIMIT 1
"""

_ANCHOR_TERM_LOANS = text(
    f"""
    UPDATE accounts
    SET balance_anchor_cents = -({_LATEST_TERM.format(col="balance_as_of_cents")}),
        balance_anchor_date = ({_LATEST_TERM.format(col="balance_as_of_date")})
    WHERE type IN ({_TERM_LOANS})
      AND EXISTS (SELECT 1 FROM loan_terms lt WHERE lt.account_id = accounts.id)
    """
)

# Owed = -(anchor + transactions after the anchor day).
_REBALANCE_TERM_LOANS = text(
    f"""
    UPDATE accounts
    SET current_balance_cents = -(balance_anchor_cents + COALESCE((
        SELECT SUM(t.amount_cents) FROM transactions t
        WHERE t.account_id = accounts.id
          AND t.transaction_date >= balance_anchor_date + 1
    ), 0))
    WHERE type IN ({_TERM_LOANS}) AND balance_anchor_date IS NOT NULL
    """
)

_ANCHOR_UNTOUCHED = text(
    f"""
    UPDATE accounts
    SET balance_anchor_cents = CASE WHEN type IN ({_LIABILITIES})
                                    THEN -current_balance_cents
                                    ELSE current_balance_cents END,
        balance_anchor_date = CURRENT_DATE
    WHERE balance_anchor_date IS NULL
      AND current_balance_cents <> 0
      AND NOT EXISTS (SELECT 1 FROM transactions t WHERE t.account_id = accounts.id)
    """
)


def upgrade() -> None:
    op.add_column("accounts", sa.Column("balance_anchor_cents", sa.Integer(), nullable=True))
    op.add_column("accounts", sa.Column("balance_anchor_date", sa.Date(), nullable=True))
    bind = op.get_bind()
    bind.execute(_ANCHOR_TERM_LOANS)
    bind.execute(_REBALANCE_TERM_LOANS)
    bind.execute(_ANCHOR_UNTOUCHED)
    if bind.dialect.name == "auroradsql":
        bind.connection.dbapi_connection.commit()


def downgrade() -> None:
    op.drop_column("accounts", "balance_anchor_date")
    op.drop_column("accounts", "balance_anchor_cents")
