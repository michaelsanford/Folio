"""What was read from each receipt: its text, total, date and taxes.

Revision ID: 0016
Revises: 0015

All optional; the previous release never reads them.
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0016"
down_revision: Union[str, Sequence[str], None] = "0015"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

# Read by Alembic, not by this module.
__all__ = ["revision", "down_revision", "branch_labels", "depends_on", "upgrade", "downgrade"]

_COLUMNS = (
    ("read_status", sa.String(length=20)),
    ("read_text", sa.Text()),
    ("read_search", sa.Text()),
    ("read_total_cents", sa.Integer()),
    ("read_date", sa.Date()),
    ("read_gst_cents", sa.Integer()),
    ("read_hst_cents", sa.Integer()),
    ("read_provincial_cents", sa.Integer()),
    ("read_provincial_kind", sa.String(length=3)),
    ("read_tax_cents", sa.Integer()),
)


def upgrade() -> None:
    for name, kind in _COLUMNS:
        op.add_column("receipts", sa.Column(name, kind, nullable=True))


def downgrade() -> None:
    for name, _ in reversed(_COLUMNS):
        op.drop_column("receipts", name)
