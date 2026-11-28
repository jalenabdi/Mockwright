"""add presence reports

Revision ID: 4dba61fc027e
Revises: 652fb29aa50f
Create Date: 2026-11-28

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


# revision identifiers, used by Alembic.
revision: str = '4dba61fc027e'
down_revision: Union[str, Sequence[str], None] = '652fb29aa50f'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    portable_json = sa.JSON().with_variant(postgresql.JSONB(), 'postgresql')
    op.create_table(
        'presence_reports',
        sa.Column('id', sa.Integer(), nullable=False),
        sa.Column('interview_question_id', sa.Integer(), nullable=False),
        sa.Column('delivery', portable_json, nullable=True),
        sa.Column('vision', portable_json, nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.ForeignKeyConstraint(['interview_question_id'], ['interview_questions.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('interview_question_id', name='uq_presence_reports_interview_question_id'),
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_table('presence_reports')
