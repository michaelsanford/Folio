"""Households, tags, receipts, contribution room, bills and reconciliations.

Revision ID: 0014
Revises: 0013

- ``households``: the household an install belongs to. Every table added here
  carries its id; older tables don't yet. The row itself is created by seeding
  (``app.core.household``), so nothing here writes data.
- ``tags``, ``transaction_tags``, ``receipts``: labels and files on transactions.
- ``contribution_rooms``: a person's own figure from their CRA notice.
- ``recurring_items``: what people said about bills found in the history.
- ``reconciliations``: statements the ledger was checked against.
- ``accounts.closed_on``, ``accounts.payment_due_day``: both optional.

The previous release never reads any of it.
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0014"
down_revision: Union[str, Sequence[str], None] = "0013"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

# Read by Alembic, not by this module.
__all__ = ["revision", "down_revision", "branch_labels", "depends_on", "upgrade", "downgrade"]


def upgrade() -> None:
    op.create_table(
        "households",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("name", sa.String(length=100), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint("id")
    )
    op.create_table(
        "contribution_rooms",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("member_id", sa.String(length=36), nullable=False),
        sa.Column("plan", sa.String(length=10), nullable=False),
        sa.Column("year", sa.Integer(), nullable=False),
        sa.Column("room_cents", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.Column("household_id", sa.String(length=36), nullable=False),
        sa.Column("created_by", sa.String(length=128), nullable=True),
        sa.Column("updated_by", sa.String(length=128), nullable=True),
        sa.ForeignKeyConstraint(["household_id"], ["households.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["member_id"], ["household_members.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("member_id", "plan", "year", name="uq_room_member_plan_year")
    )
    op.create_index(op.f("ix_contribution_rooms_household_id"), "contribution_rooms", ["household_id"], unique=False)
    op.create_table(
        "reconciliations",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("account_id", sa.String(length=36), nullable=False),
        sa.Column("statement_date", sa.Date(), nullable=False),
        sa.Column("statement_balance_cents", sa.Integer(), nullable=False),
        sa.Column("transaction_count", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("household_id", sa.String(length=36), nullable=False),
        sa.Column("created_by", sa.String(length=128), nullable=True),
        sa.Column("updated_by", sa.String(length=128), nullable=True),
        sa.ForeignKeyConstraint(["account_id"], ["accounts.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["household_id"], ["households.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id")
    )
    op.create_index("ix_reconciliations_account_date", "reconciliations", ["account_id", "statement_date"], unique=False)
    op.create_index(op.f("ix_reconciliations_household_id"), "reconciliations", ["household_id"], unique=False)
    op.create_table(
        "recurring_items",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("account_id", sa.String(length=36), nullable=False),
        sa.Column("item_key", sa.String(length=255), nullable=False),
        sa.Column("name", sa.String(length=255), nullable=False),
        sa.Column("category_id", sa.String(length=36), nullable=True),
        sa.Column("amount_cents", sa.Integer(), nullable=False),
        sa.Column("cadence", sa.String(length=16), nullable=False),
        sa.Column("anchor_date", sa.Date(), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.Column("household_id", sa.String(length=36), nullable=False),
        sa.Column("created_by", sa.String(length=128), nullable=True),
        sa.Column("updated_by", sa.String(length=128), nullable=True),
        sa.ForeignKeyConstraint(["account_id"], ["accounts.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["category_id"], ["categories.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["household_id"], ["households.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("account_id", "item_key", name="uq_recurring_account_key")
    )
    op.create_index(op.f("ix_recurring_items_category_id"), "recurring_items", ["category_id"], unique=False)
    op.create_index(op.f("ix_recurring_items_household_id"), "recurring_items", ["household_id"], unique=False)
    op.create_table(
        "tags",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("name", sa.String(length=50), nullable=False),
        sa.Column("name_key", sa.String(length=100), nullable=False),
        sa.Column("color", sa.String(length=20), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("household_id", sa.String(length=36), nullable=False),
        sa.Column("created_by", sa.String(length=128), nullable=True),
        sa.Column("updated_by", sa.String(length=128), nullable=True),
        sa.ForeignKeyConstraint(["household_id"], ["households.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("household_id", "name_key", name="uq_tag_household_name")
    )
    op.create_index(op.f("ix_tags_household_id"), "tags", ["household_id"], unique=False)
    op.create_table(
        "receipts",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("transaction_id", sa.String(length=36), nullable=False),
        sa.Column("storage_key", sa.String(length=255), nullable=False),
        sa.Column("filename", sa.String(length=255), nullable=False),
        sa.Column("content_type", sa.String(length=50), nullable=False),
        sa.Column("size_bytes", sa.Integer(), nullable=False),
        sa.Column("sha256", sa.String(length=64), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("household_id", sa.String(length=36), nullable=False),
        sa.Column("created_by", sa.String(length=128), nullable=True),
        sa.Column("updated_by", sa.String(length=128), nullable=True),
        sa.ForeignKeyConstraint(["household_id"], ["households.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["transaction_id"], ["transactions.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id")
    )
    op.create_index(op.f("ix_receipts_household_id"), "receipts", ["household_id"], unique=False)
    op.create_index(op.f("ix_receipts_transaction_id"), "receipts", ["transaction_id"], unique=False)
    op.create_table(
        "transaction_tags",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("transaction_id", sa.String(length=36), nullable=False),
        sa.Column("tag_id", sa.String(length=36), nullable=False),
        sa.Column("household_id", sa.String(length=36), nullable=False),
        sa.ForeignKeyConstraint(["household_id"], ["households.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["tag_id"], ["tags.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["transaction_id"], ["transactions.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("transaction_id", "tag_id", name="uq_transaction_tag")
    )
    op.create_index(op.f("ix_transaction_tags_household_id"), "transaction_tags", ["household_id"], unique=False)
    op.create_index(op.f("ix_transaction_tags_tag_id"), "transaction_tags", ["tag_id"], unique=False)
    op.add_column("accounts", sa.Column("closed_on", sa.Date(), nullable=True))
    op.add_column("accounts", sa.Column("payment_due_day", sa.Integer(), nullable=True))


def downgrade() -> None:
    op.drop_column("accounts", "payment_due_day")
    op.drop_column("accounts", "closed_on")
    op.drop_index(op.f("ix_transaction_tags_tag_id"), table_name="transaction_tags")
    op.drop_index(op.f("ix_transaction_tags_household_id"), table_name="transaction_tags")
    op.drop_table("transaction_tags")
    op.drop_index(op.f("ix_receipts_transaction_id"), table_name="receipts")
    op.drop_index(op.f("ix_receipts_household_id"), table_name="receipts")
    op.drop_table("receipts")
    op.drop_index(op.f("ix_tags_household_id"), table_name="tags")
    op.drop_table("tags")
    op.drop_index(op.f("ix_recurring_items_household_id"), table_name="recurring_items")
    op.drop_index(op.f("ix_recurring_items_category_id"), table_name="recurring_items")
    op.drop_table("recurring_items")
    op.drop_index(op.f("ix_reconciliations_household_id"), table_name="reconciliations")
    op.drop_index("ix_reconciliations_account_date", table_name="reconciliations")
    op.drop_table("reconciliations")
    op.drop_index(op.f("ix_contribution_rooms_household_id"), table_name="contribution_rooms")
    op.drop_table("contribution_rooms")
    op.drop_table("households")
