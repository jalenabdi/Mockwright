"""add answer timelines

Revision ID: 36e617cb370c
Revises: 4dba61fc027e
Create Date: 2026-12-02

"""
from typing import Sequence

from alembic import op
import sqlalchemy as sa


revision: str = "36e617cb370c"
down_revision: str | Sequence[str] | None = "4dba61fc027e"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("answers", sa.Column("timeline", sa.JSON(), nullable=True))
    op.add_column("follow_ups", sa.Column("timeline", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("follow_ups", "timeline")
    op.drop_column("answers", "timeline")
