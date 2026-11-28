from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from ..models import PresenceReport
from .delivery import DeliveryTurn


def report_for_update(db: Session, question_id: int) -> PresenceReport:
    """Create the row if needed and serialize writers until their transaction ends."""
    insert = sqlite_insert if db.get_bind().dialect.name == "sqlite" else pg_insert
    db.execute(
        insert(PresenceReport)
        .values(interview_question_id=question_id)
        .on_conflict_do_nothing(index_elements=[PresenceReport.interview_question_id])
    )
    # The insert takes SQLite's write lock. PostgreSQL locks the individual row.
    return db.execute(
        select(PresenceReport)
        .where(PresenceReport.interview_question_id == question_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).scalar_one()


def record_delivery(db: Session, question_id: int, turn: DeliveryTurn) -> None:
    report = report_for_update(db, question_id)
    turns = report.delivery["turns"] if report.delivery else []
    report.delivery = {
        "turns": [previous for previous in turns if previous["follow_up_id"] != turn["follow_up_id"]] + [turn]
    }
