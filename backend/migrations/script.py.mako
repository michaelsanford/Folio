"""${message}

Revision ID: ${up_revision}
Revises: ${down_revision | comma,n}
Create Date: ${create_date}


Write it so that the release now running keeps working on the new schema: add
nullable columns, tables and indexes here, and drop what became unused in a
later release. On the serverless database every statement commits on its own
and an interrupted revision is run again from the top. Schema operations
through ``op`` handle that themselves. Write data steps so that repeating them
changes nothing, with ``op.execute`` or, for tables that can hold thousands of
rows, ``app.core.migration_steps.execute_in_batches``; never
``op.get_bind().execute``.
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
${imports if imports else ""}

# revision identifiers, used by Alembic.
revision: str = ${repr(up_revision)}
down_revision: Union[str, Sequence[str], None] = ${repr(down_revision)}
branch_labels: Union[str, Sequence[str], None] = ${repr(branch_labels)}
depends_on: Union[str, Sequence[str], None] = ${repr(depends_on)}


def upgrade() -> None:
    """Upgrade schema."""
    ${upgrades if upgrades else "pass"}


def downgrade() -> None:
    """Downgrade schema."""
    ${downgrades if downgrades else "pass"}
