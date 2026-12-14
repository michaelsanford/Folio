"""Term-loan payment frequency, loan terms, and prepayments.

Revision ID: 0005
Revises: 0004

- ``accounts.payment_frequency``: nullable enum; NULL means MONTHLY.
- ``loan_terms``: rate, cadence, term length, and arbitrary balance checkpoint.
- ``loan_prepayments``: lump-sum, annual lump-sum, and recurring extra payments.
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0005"
down_revision: Union[str, Sequence[str], None] = "0004"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

# Read by Alembic, not by this module.
__all__ = ["revision", "down_revision", "branch_labels", "depends_on", "upgrade", "downgrade"]


def upgrade() -> None:
    op.add_column(
        "accounts",
        sa.Column(
            "payment_frequency",
            sa.Enum(
                "MONTHLY",
                "SEMI_MONTHLY",
                "BIWEEKLY",
                "ACCELERATED_BIWEEKLY",
                "WEEKLY",
                "ACCELERATED_WEEKLY",
                name="paymentfrequency",
                native_enum=False,
            ),
            nullable=True,
        ),
    )

    op.create_table(
        "loan_terms",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("account_id", sa.String(length=36), nullable=False),
        sa.Column("start_date", sa.Date(), nullable=False),
        sa.Column("balance_as_of_date", sa.Date(), nullable=False),
        sa.Column("balance_as_of_cents", sa.Integer(), nullable=False),
        sa.Column("next_payment_date", sa.Date(), nullable=True),
        sa.Column("interest_rate", sa.Float(), nullable=False),
        sa.Column(
            "compounding",
            sa.Enum("MONTHLY", "SEMI_ANNUAL", name="loancompounding", native_enum=False),
            nullable=True,
        ),
        sa.Column(
            "payment_frequency",
            sa.Enum(
                "MONTHLY",
                "SEMI_MONTHLY",
                "BIWEEKLY",
                "ACCELERATED_BIWEEKLY",
                "WEEKLY",
                "ACCELERATED_WEEKLY",
                name="paymentfrequency",
                native_enum=False,
            ),
            nullable=True,
        ),
        sa.Column("payment_cents", sa.Integer(), nullable=True),
        sa.Column("escrow_cents", sa.Integer(), nullable=True),
        sa.Column("term_months", sa.Integer(), nullable=False),
        sa.Column("amortization_months", sa.Integer(), nullable=True),
        sa.Column("created_by", sa.String(length=128), nullable=True),
        sa.Column("updated_by", sa.String(length=128), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["account_id"], ["accounts.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_loan_terms_account_id", "loan_terms", ["account_id"], unique=False)

    op.create_table(
        "loan_prepayments",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("account_id", sa.String(length=36), nullable=False),
        sa.Column(
            "type",
            sa.Enum("LUMP_SUM", "ANNUAL_LUMP_SUM", "RECURRING_EXTRA", name="prepaymenttype", native_enum=False),
            nullable=False,
        ),
        sa.Column("amount_cents", sa.Integer(), nullable=False),
        sa.Column("effective_date", sa.Date(), nullable=False),
        sa.Column("end_date", sa.Date(), nullable=True),
        sa.Column("note", sa.String(length=200), nullable=True),
        sa.Column("created_by", sa.String(length=128), nullable=True),
        sa.Column("updated_by", sa.String(length=128), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["account_id"], ["accounts.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_loan_prepayments_account_id", "loan_prepayments", ["account_id"], unique=False)


def downgrade() -> None:
    op.drop_index("ix_loan_prepayments_account_id", table_name="loan_prepayments")
    op.drop_table("loan_prepayments")
    op.drop_index("ix_loan_terms_account_id", table_name="loan_terms")
    op.drop_table("loan_terms")
    op.drop_column("accounts", "payment_frequency")
